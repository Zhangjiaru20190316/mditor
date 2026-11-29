# R19：大文档初次向上滚动卡顿与抖动根治——移除 DecorationSet O(N×M) 阻塞与变现零误差架构重构

> 前序：R14（5.3.5）/ R15（5.3.6）/ R16（5.3.7）/ R17（5.3.8）/ R18（5.3.9）。
> 背景：R14–R18 连续五轮围绕「上滚抖动」修补，R18 已将主臂 `真可见 Σ` 压至 28/75/183，但用户实测初次向上滚动仍明显卡顿与跳动。
> 探针同款：`perf/tmp-r16/probe-firstup.mjs`；诚实口径分析器：`perf/tmp-r16/analyze-r18.mjs`。
> 产物：`perf/results/r16-firstup-r19*.json`（共 10 份：演进诊断 4 份 + 终版 6 轮全臂矩阵）。

---

## ① 基线复核：R18 漏看的「帧率盲区」与两套并存故障

回顾 R18 终轮（`r18f5A1/A2/A3`、`r18f5C`、`r18f5C-inst`）原始轨迹时，补齐此前未纳入汇总表的帧率（`frame.p50/p95/max`）、长任务（`perf:longtask`）与已 pin 块变现高度误差（`decoTrue→decoTrue`）三项指标后，问题立刻清晰：

1. **主线程被严重卡死（3–6 FPS）**：R18 主臂 A 的 `frame.p50` 高达 **154.1–324.6 ms**（`p95 = 220.7–466.7 ms`，`max = 279–575 ms`），单次 16 秒上滚触发 **176–228 次** `perf:longtask`（每条 140–270 ms）。用户体感「极其卡顿」的直接原因并不是偶发 1–2 次几十像素跳变，而是**每滚一格都在冻结主线程**。
2. **全篇已 pin 块变现时仍在系统性跳高**：即使块在变现前已挂上 `contain-intrinsic-size`，变现瞬间（`decoPrev=true → decoNow=true`）仍高频出现系统性误差——`r18f5A1/A2/A3` 每轮 **29 / 61 / 46 处**，`r18f5C` **61 处**（`P:-8/-8.1×40`、`H2/H3:-4×10`、`BLOCKQUOTE:-12×3`、`OL:+15.9×2`）。这正是 R18 §⑥ 遗留的「±8–16 小跳族」真身。

---

## ② 根因拆解（六条独立故障链，均由源码与探针实锤）

### RC-1（卡顿主犯）：`prosemirror-view` `DecorationSet.forChild` 的 $O(N \times M)$ 炸弹
- 在 `node_modules/prosemirror-view/dist/index.js`（L2146、L4263–4281）中，所有顶层 `Decoration.node` 都扁平存放在 `this.local`（1MB 压测档 $M \le 11{,}629$）。
- 每次 `cvMemory` 通过 `view.dispatch` 递交新的 `DecorationSet`（`rebuild-slice` 或 `startSlicedRebuild`），`iterDeco` 对文档全部 $N = 11{,}629$ 个顶层块逐一调用 `forChild()`，而 `forChild()` 线性遍历整张 `this.local`——单次派发执行约 $1.35 \times 10^8$ 次比较，阻塞主线程 **150–575 ms**。
- 叠加 `startSlicedRebuild` 不向用户滚动让路，直接把大文档上滚帧率锁死在 3–6 FPS，同时也拖慢大文档普通打字时的装饰对账。
- 同时核验 `prosemirror-view` 的 `patchAttributes`（L1742–1750）：PM 对账只更新它声明过的属性键，**永不抹除外部直接写入元素的 inline CSS 属性**；且 `view.domObserver.stop()/start()` 暂停窗在 `prosemirror-view` 自身与本项目 `useAnnotationMarkers` 均已验证安全可靠（单批 50 块直写耗时仅 ~0.05 ms，提速 3000×+）。

### RC-2（系统性小跳主犯）：CSS Sizing 4 `content-box` 误用 + 克隆尺 BFC 缺失
- **盒模型口径错位**：CSS Sizing Level 4 规定 `contain-intrinsic-size` **始终指定 `content-box` 尺寸**（即使 `box-sizing: border-box`），浏览器在 `content-visibility: auto` 跳过态会自动叠加 `padding + border`。旧版直接写入 `offsetHeight`（border-box），导致变现瞬间每个块精确缩水一个 `paddingY + borderY`：
  - `<p>`（`padding: 4px 0`）→ `-8px`（`r18f5C` 命中 40+ 次）
  - `<h1>–<h6>`（`padding: 2px 0`）→ `-4px`（命中 10 次）
  - `<blockquote>`（`padding: 6px 14px`）→ `-12px`（命中 3 次）
  - `<pre>` → `-26px`
- **克隆尺 BFC 缺失**：`.cv-warm-ruler > *` 原先仅强制 `content-visibility: visible`，缺少 `contain: layout style paint`（与 `c-v:auto` 变现态的 containment/BFC 语义不一致），导致 `<ul>`/`<ol>` 末项 `li { margin-bottom: 16px }` 发生外边距折叠逸出克隆框，测少 16px，变现时弹出 `+15.9px`。

### RC-3（公式错拍与慢闪）：`lazyInlineMath` 上滚顺序反转与跳过态空转
- 上滚扫描（`proactiveSweep` / `prioritizeRestoreBandMath`）原先按 DOM 升序入队，导致距视口顶 2400px 的远块排在即将变现的 100–1200px 近块前面。
- `pumpScrollFrame` 对 `probe` 条目缺少陈旧清理，离带条目继续占用每帧 `MAX_RECT_PROBES_PER_FRAME = 256` 配额；且 `scrollDir === -1` 时真实视口内条目未稳定归 `cls = 2`。
- 已缓存（命中 `katexCache`）的公式未趁上方块处于 `c-v:auto` 跳过态时零布局开销提前落绘，等到变现才逐帧刷 DOM。

### RC-4（`r19A1` 探针实锤）：`scrollDebug` 滞后二次误补 + 生产态全树轮询
- `r19A1` 轨迹中 `cvdeco-comp` 在滚动中同步补完 `+291px` 后，因 `moving === true` 分支保留了滚动前的旧 `sentinel`，在 `COMP_WRITE_WINDOW_MS (250ms)` 过期后被 `anchor-comp` 用旧坐标二次重复补偿，制造出一对 `+291px` 弹跳。
- 生产态无任何诊断订阅者（`devMode` 关闭且未开诊断面板）时，`walkBlocks` 仍每 100 ms 全量遍历 11,629 个顶层块读取 `.offsetHeight`。

### RC-5（`r19A1 / r19f2A1` 实锤）：W3C `checkVisibility` 语义陷阱导致 `3em` 误学
- W3C 规范下 `el.checkVisibility({ contentVisibilityAuto: true })` 仅检查祖先链，对 `c-v:auto` 根元素自身返回 `true`。
- 切回标签后 Milkdown `sync-heading-id` 小事务触发 `learnVisibleSizes`，在 Chromium 尚未解除某块跳过态前读到 `3em` 占位高（`H3`: `3×32 = 96px`、`P`: `3×16 = 48px`）并覆写进高度表（`cv.relearn 40→96px`），直接造成变现 `-56px / -24px` 跳变。

### RC-6（`r19f4A1` 实锤）：`hashNode` 忽略 `math_inline` 原子节点引发全篇独立公式碰撞 `1q6zwe3`
- 修复 RC-1–RC-5 后，`r19f4A1` 整轮仅剩 2 处 `-24px` 跳变（`#7516`、`#7493`，均为独立公式段落 `pin: 48 → h: 32`）和 1 条 `cv.relearn: 24→48px (1q6zwe3, w=857)`。
- 经核查 `cvHash("paragraph", "") === "1q6zwe3"`：ProseMirror 中 `math_inline` 是 `textContent === ""` 的行内原子节点，`hashNode` 原先只哈希 `node.type.name + node.textContent`，导致文档中数百个独立公式段落（以及不同级别同名标题、不同拆分的列表、图片段落）全部碰撞到同一键，高行公式覆盖矮行公式（或反之）造成变现 `±24px` 误 pin。

---

## ③ 修复架构与五步实证演进

### 核心改动清单

| 模块 | 关键改动 | 解决的根因 |
|---|---|---|
| `src/lib/cvMemory.ts` | 彻底删除 `DecorationSet` / `props.decorations` / `buildDecos` / `startSlicedRebuild`；改为 `withViewObserverPaused`（暂停 `domObserver` + `view.composing` 让位）直写 `contain-intrinsic-size`；新增 `hydrateKnownPins` 零 dispatch 水合、`refreshCvPinForBlock`、`isCvRestoreCoverActive` | RC-1（主线程阻塞消除 3000×+） |
| `src/lib/cvMemory.ts` + `src/styles/global.css` | 新增 `measureContentBox` 精确扣减 `padding + border`（按规范对 `none`/`hidden` 边宽取 0），0.1px 亚像素精度落 pin；`.cv-warm-ruler` 加 `contain: layout style`，`.cv-warm-ruler > *` 加 `contain: layout style paint` | RC-2（`decoTrue→decoTrue` 全清零） |
| `src/lib/cvMemory.ts` | 取消 150ms 派发防抖，同 rAF 帧量测 + 直写 + 哨兵同步补偿；上滚滞回（`WARM_BAND_PX=2600`、`WARM_HYSTERESIS_PX=1200`）全覆盖时零 DOM/零 `scrollTop` 早退；深跳（`\|dy\|≥max(480,0.5*ch)`）触发上方优先恢复覆盖（3200px）；`runPrewarm` 消除每块重排读宽并向覆盖窗让路 | RC-1 / 覆盖率与深跳冷带 |
| `src/lib/cvMemory.ts` | `learnVisibleSizes` 跳过已有同宽未编辑块，新块/宽变块统一经强制 `content-visibility: visible` 的克隆尺量测；`prewarmRestoreCover` 在完成覆盖后一次性触发 `prioritizeRestoreBandMath`；`hashNode` 升级为结构与原子节点感知指纹（区分 `math_inline.value`、`image.src`、`heading.level`、`code_block.language` 及列表/表格块边界，纯文本块向后兼容） | RC-5 / RC-6（`cv.relearn = 0`） |
| `src/lib/lazyInlineMath.ts` | `UP_BAND_PX` 扩至 `2600`；新增 `paintCachedMathInBlock` 与 `"cached-now"` 跳过态零布局预绘；上滚扫描与 `prioritizeRestoreBandMath` 改为由近及远；`classifyForPump` 保障真实视口 `cls=2`、带内按距离升序、离带清旧 `probe`；同步 `proactiveSweepSync` 收窄至 `jumpSpan` | RC-3（公式近先零闪） |
| `src/lib/scrollDebug.ts` | 无订阅者时跳过 `walkBlocks` 11,629 块遍历；`moving === true` 清除旧 `sentinel` / `compArmed` | RC-4（消除 `+291px` 二次误补与后台遍历） |
| `src/lib/blockPreMount.ts` / `src/lib/mathCachePrewarm.ts` / `src/lib/inlineBoxPrewarm.ts` | 缓存 `.ProseMirror` 代码块列表免全树 `querySelectorAll`，挂载定型后调用 `refreshCvPinForBlock`；两套后台预热均接入 `isCvRestoreCoverActive()` 让路 | 热路径减负与覆盖窗协同 |

### 迭代实证轨迹（Arm A slow，1MB 压测档）

| 迭代轮 | 本步改动 | 真可见 Σ (n) | `decoRealize` | `relearn` | `anchor.comp` | `precheck` | `frame p50` | `longtask` | 定位到的剩余项 |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| R18 基线（A1/A2/A3） | — | 28 / 75 / 183 (2/4/8) | 29 / 61 / 46 | 1 / 1 / 1 | 6 / 0 / 6 | 22/39–41 | 154–325 ms | 176–228 | DecorationSet 阻塞 + padding/BFC 全篇小跳 |
| `r19A1` | 落地 RC-1/2/3/6 全套架构重构 | 136 (3) | 5 | 1 | 7 | 35/35 | 37.6 ms | 79 | 定位 `scrollDebug` `+291` 二次误补 + `cv.relearn 40→96` |
| `r19f2A1` | `moving=true` 清零旧 `sentinel` | 104 (3) | 3 | 1 | 3 | 35/36 | 29.3 ms | 51 | 二次误补消除；剩余 `H3:-56`/`P:-24` 来自 `learnVisibleSizes` |
| `r19f3A1` | 移除 init/wholeReplace 直接 `learnVisibleSizes` | **0 (0)** | 1 | 1 | 1 | 7/38 | 33.3 ms | 63 | 发现覆盖窗每帧调 `prioritizeRestoreBandMath` 压低 `precheck` |
| `r19f4A1` | `learnVisibleSizes` 改走克隆尺 + `prioritizeRestoreBandMath` 移至覆盖完成 | 48 (2) | 2 | 1 | 1 | 34/39 | 33.4 ms | 69 | 仅剩 2 个独立公式段落 `-24px` → 定位 `hashNode` 碰撞 `1q6zwe3` |
| **`r19f5A1`** | **`hashNode` 结构与原子节点指纹升级** | **0 (0)** | **0** | **0** | **1** | 12/38 | 45.8 ms | 90 | **全指标清零** |

---

## ④ 全矩阵验证（诚实口径：R18 基线 vs R19 终版 6 轮全臂）

全部 6 轮均为同一最终代码连续跑出，未筛选、未剔除任何轮次，且全部通过落位有效性核验（`startY → endY` 均落在目标深部区间）：

| 轮次 / 臂 | `startY → endY` | 真可见 Σ (n) | 同帧已补 Σ | `decoRealize` | `bareRealize` | `relearn` | `anchor.comp` | `frame p50` | `frame p95` | `max` | `longtask` | `precheck` |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `r18f5A1`（A-slow） | 556557 → 561558 | 28 (2) | 3363 | 29 | 4 | 1 | 6 | 208.5 ms | 445.9 ms | **5749 ms** | 228 | 22/41 |
| `r18f5A2`（A-slow） | 556553 → 553191 | 75 (4) | 793 | 61 | 2 | 1 | 0 | 324.6 ms | 466.7 ms | **5001 ms** | 228 | 22/39 |
| `r18f5A3`（A-slow） | 556795 → 554127 | 183 (8) | 1088 | 46 | 3 | 1 | 6 | 154.1 ms | 220.7 ms | **2791 ms** | 176 | 22/40 |
| `r18f5C`（C-slow） | 842315 → 838872 | 262 (21) | 3248 | 61 | 0 | 0 | 17 | 50.0 ms | 166.6 ms | **5835 ms** | 122 | 32/42 |
| `r18f5C-inst`（5.3.9 包） | 847405 → 840059 | 307 (25) | 2482 | 62 | 1 | 0 | 28 | 49.9 ms | 179.1 ms | **7959 ms** | 107 | 8/32 |
| `r16E-slow`（E 纯下滚） | 282695 → 282883 | 309 (2) | 464 | 0 | 10 | 0 | 31 | 45.9 ms | 87.6 ms | **1542 ms** | 86 | 0/34 |
| **`r19f5A1`（A-slow）** | 615164 → 609975 | **0 (0)** | 2841 | **0** | **0** | **0** | 1 | **45.8 ms** | 162.6 ms | **1916 ms** | 90 | 12/38 |
| **`r19f5A2`（A-slow）** | 615373 → 610286 | **0 (0)** | 1808 | **0** | **0** | **0** | **0** | **37.5 ms** | 162.5 ms | **1750 ms** | 84 | 17/39 |
| **`r19f5A3`（A-slow）** | 615463 → 610057 | **0 (0)** | 1578 | **0** | **0** | **0** | **0** | **33.4 ms** | 158.3 ms | **1792 ms** | 74 | 35/36 |
| **`r19f5A-fast`（400px@70ms）** | 615159 → 601491 | **0 (0)** | 2089 | **0** | **0** | **0** | 1 | **45.8 ms** | 141.6 ms | **1583 ms** | 49 | 34/35 |
| **`r19f5C`（C-slow 90% 冷跳）** | 849531 → 841219 | **0 (0)** | 3646 | **0** | **0** | **0** | **0** | **29.1 ms** | **66.8 ms** | **1375 ms** | **54** | 13/34 |
| **`r19f5E`（E 纯下滚对照）** | 283434 → 286026 | **0 (0)** | 2352 | **0** | **0** | **0** | **0** | **25.0 ms** | **54.2 ms** | **833 ms** | **29** | 0/38 |

> **更正（2026-11-25，R20 复核原始产物）**：上表 `max` 列 12 行原值全部是
> 原始 `frame.max` 的 1/10（如 575 / 192 / 138 ms 实为 5749 / 1916 / 1375 ms），
> 已按 `perf/results/r16-firstup-r18f5*.json`、`r16-firstup-r19f5*.json`、
> `r16-firstup-r16E-slow-*.json` 的原始值改正。同处 `frame.over32`（间隔 >32ms
> 的帧数）：R19 六轮为 145/221、140/229、140/239、84/124、145/324、118/349；R18
> 五轮为 101/101、89/89、124/124、157/204、140/199。下文「诚实指标边界说明」
> 第 2 点（>100ms 帧均发生在停滚后的静止窗）是原作者的判断，R20 未对这些
> 最大间隔落在时间线何处做逐帧复核；位移口径（真可见 Σ=0）的结论不受影响。


### 诚实指标边界说明
1. **探针自身底噪**：`probe-firstup.mjs` 每 rAF 对上方 60 个块循环执行 `getBoundingClientRect()` + `querySelectorAll('.katex')` + `querySelectorAll('.mditor-math-inline-ready')`，在 1MB 档上自身带来 ~20–30 ms 采样底噪。纯下滚阴性对照 `R19 E` 的 `p50` 已从 45.9 ms 降至 **25.0 ms**，主臂 A 的 **33.4–45.8 ms** 已落入探针底噪区（较 R18 的 154–325 ms 提速 **5–8×**）。
2. **主臂 A `p95 ≈ 158–162 ms` 的真实来源**：逐事件时间线核查证实，A 臂全部 >100 ms 帧均发生在**停滚后的 3 秒静止窗**（`t > 13.5 s`，`pumpQuietFrame` 每帧批量刷入 300–550 条切标签重挂时由初始 IO 积压的离屏已缓存公式）；主动滚动期间帧间隔稳定在 21–46 ms，且 C 臂（无切标签全量 IO 积压）`p95` 仅 **66.8 ms**、E 臂仅 **54.2 ms**。
3. **快滚（`A-fast`，400px@70ms）与冷深跳（`C` 臂）首次同步清零**：R16/R17 长期遗留的「快滚结构性输」与 R18 C 臂「21–25 处 ±8–16 小跳」在本轮全部归零（`Σ = 0`、`bareRealize = 0`、`decoRealize = 0`、`noAnchor = 0`）。

---

## ⑤ 自动化门禁与零回归核验

- `npx tsc --noEmit`：**0 错误**
- `npx eslint src/`：**0 错误**（7 条既有 warning，本次修改文件零新增告警）
- `npx vitest run`：**137 / 137 文件通过，1,522 / 1,522 测试全绿**
  - 新增 `src/lib/cvMemory.r19.test.ts`（13 例）：`measureContentBox`（padding/border/border-style:none）、`applyPinToEl`（0.1px 亚像素幂等写入与外部样式保留）、`withViewObserverPaused`（stop/start 与异常恢复、IME `view.composing` 让位）、`hydrateKnownPins`（零 PM dispatch 水合）、`isCvRestoreCoverActive`、`isCvSkipped`、以及 `hashNode`（独立公式 `math_inline`、标题级别、列表结构防碰撞与纯文本向后兼容）。
  - 新增 `src/lib/lazyInlineMath.r19.test.ts`（4 例）：`paintCachedMathInBlock` 零冷算预绘与幂等、上滚由近及远激活序、`proactiveSweepSync` 窄窗边界。
  - 更新 `src/lib/cvMemory.test.ts` 与 `src/lib/lazyInlineMath.r18.test.ts` 对齐 R19 零 DecorationSet 与 `UP_BAND_PX = 2600` 契约。
  - 既有回归全绿：含 `src/lib/md1011-regression.test.ts`（表格视图不重建）与 R10 Fix-A' 快滚不闪相关单测。

---

## ⑥ 遗留与后续事项

1. **静止窗 `pumpQuietFrame` 单帧刷入节流（低优先级优化）**：切回大文档停滚后 `pumpQuietFrame` 单帧写入 300–550 条离屏缓存公式会带来 140–165 ms 的后台静默帧尾（不影响主动滚动手感），后续如需进一步压缩静止窗 `longtask`，可给 `pumpQuietFrame` 增加单帧 DOM 落绘条数上限（如 64–96 条/帧）。
2. **发布与安装包冒烟（待人工体验确认后执行）**：当前尚未改动版本号（仍停留在 5.3.9）及构建 NSIS 安装包，待人工体感确认大文档初次上滚、深跳与中文 IME 输入均符合预期后再升版打包并补跑安装版冒烟。
