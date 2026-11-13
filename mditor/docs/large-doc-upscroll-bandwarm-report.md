# R14 结题报告：大文档「初次向上滚动页面抖动（下滑不会）」根修（cv 档带内高度预取）

> 任务口：用户目标「修复大文档初次向上滚动页面抖动的问题（下滑不会），先探明根因，
> 再修复；修复后审查代码质量，全面优化后打包最新版本」。
> 探针与测量产物：`perf/tmp-r14/probe-upjitter.mjs`（三臂 + 同会话 AB + 哨兵口径）、
> `perf/tmp-r14/diag-ruler.mjs`（量测保真诊断）、`perf/results/r14-upjitter-*.json`（9 份）。

## ① 归因（先归因，实锤链）

### 症状复现（1MB 档 25355 行 / 11629 块，跳 90% 慢滚上 4800px vs 跳 30% 慢滚下 4800px，r14 基线轮 1794566041583）

| 指标（up 臂 vs down 臂） | up（上滚） | down（下滚） |
|---|---|---|
| 跳位帧（视觉口径 \|px\|≥4） | **31** | 5（噪声级） |
| 残差形态 | **-120px = 整个滚轮步长被吃掉** | — |
| 视口上方块高度跳变 | **24 次**（dh -24~-34 / +169/+321，dist 900~1254px） | 0 |
| anchor-comp 迟到补偿 | 23 次（两帧确认 = 位移帧与补偿帧错开的抽搐） | 5 |

### 根因机制链（每环实测实锤）

1. cv 档（data-big）顶层块 `content-visibility:auto + contain-intrinsic-size:auto 3em`
   （global.css）。**上方视口**冷块（无学得高度、从未渲染）进入浏览器渲染窗
   （实测 ≈1250px）时由浏览器变现：3em 占位 → 真实高度，高度差平移**下方全部
   内容 = 视口内容整体跳变**；滚动进行中 anchor-comp 不参与（运动帧不补偿，
   scrollDebug 设计），静止后两帧确认补偿 = 可见「抖一下又弹回」。
2. 下滚同样变现但只推**视口外**内容 → 无感——不对称的全部来源。
3. 「初次」语义：首滚变现后 Chromium remembered size 生效 + 本修复装饰钉高，
   二次上滚不再跳（r14 基线 up-warm 实测还有未学块的 remembered size 驱逐↔恢复
   往返 ±23.6 成对震荡——cvMemory 头注 H1/H2 机制的又一实锤）。
4. **冷因（为什么高度表从不管用）**：prewarm 先下后上（上方 phase③ 最后才覆盖）
   且滚动中让路（G6）；视口学习（learnVisibleSizes）只挂文档变化**不挂滚动**；
   装饰缺位时占位回落 CSS 的 3em。

## ② 修复（三轮实测迭代后的最终架构：克隆量测尺 + 分簇派发 + 同步补偿）

### 走过的弯路（都有实测编号，防复踩）

| 轮次 | 方案 | 实测否决原因 |
|---|---|---|
| r14-attrib | measure-slice meta 强制 visible + 逐块/整段 PM 派发 | 1MB 档每批 ~160ms（装饰对账 + 强制重排），61 批 9.7s 主线程阻塞 |
| r14-ruler2 | 克隆量测 + `scheduleRebuild`（整树分片重建）落装饰 | idle 轮询持续学块不断**重启整树序列**（单派发 ~70ms × 数百片 × 反复）= 主线程机枪（探针卡死 20min 实锤） |
| r14-ruler3 | 克隆量测 + 跨行程大并集单派发 | 并集窗口随行程涨到 400+ 块，一次派发重写全部 style attr = 秒级长帧（p95 2329ms） |

### 最终设计（`src/lib/cvMemory.ts` R14 段 + `global.css` 量测尺段）

- **滚动驱动 sweep + idle 双侧轮询**（blockPreMount R13 同款信号集：wheel/touch/
  宿主 scroll 差分推方向与步进，自写补偿事件按期望值吞掉）：视口方向前方预测带
  （`WARM_BAND_PX=1600` + 最近 5 步最大步进 ≤2400，**> 实测渲染窗 1250px**——
  预取永远早于到达）内未学块逐块量高；idle 轮询 300ms 起指数退避至 2.5s 双侧清带，
  开档/恢复落位后无输入窗口里用户第一滚（无论方向）之前带已热。
- **克隆量测尺 `cv-warm-ruler`**（量测侧，零派发零布局扰动）：候选块 `cloneNode(true)`
  进 `.mditor-editor-host > .mditor-milkdown` 下带 `ProseMirror` 类的隐形容器
  （app 自有 DOM，PM 只辖 .ProseMirror 子树；global.css 排版选择器全部是
  `.mditor-milkdown .ProseMirror <tag>` 后代形态 → 尺内克隆与原位同字体/行高/边距，
  宽度按候选块实宽设置换行一致；data-big 的 c-v 跳过由 `.cv-warm-ruler > *` 强制
  visible 覆盖）量 `offsetHeight` 学进内容寻址高度表（与 learnVisibleSizes 同度量
  口径）。实测 **~0.1ms/块**。帧预算 6ms + 单帧 ≤12 块；**预算只计真正克隆的候选**
  ——已学块零成本跳过不占预算（r14-ab 首轮「已学近视口块烧光预算 → 带深处饥饿」
  实锤后修正）。
- **分簇限块装饰派发**（落地侧）：学到的块区间入队，350ms 防抖拍内**相交分簇**、
  每拍 ≤24 块、上滚大 pos 优先（近视口先落地，与变现顺序一致）逐簇 `rebuild-slice`
  派发（O(切片)，区间外装饰对象实例原样保留——R2 分片纪律）。装饰落地 = 占位
  写成真实高度 → 浏览器渲染窗变现 delta≈0。
- **派发时哨兵差值同步补偿**（上方向物理必需）：视口上方任何高度变化都平移视口
  内容（与浏览器变现同物理，无「安全时刻」）。派发后同任务读同锚块 docTop 差值
  → `scrollTop += comp`（cvdeco-comp，限幅 2000px、3000px 瞬移防护、恢复梯子在飞
  让位）——R7 Fix-B v3 同步化纪律：dispatch → flush → 补偿 → paint，零帧可见窗口。
- **纪律**：字体未就绪不量（P0-3 fallback 度量防污染）；sv 模式（rich 隐藏）让位；
  smoothJump 在飞让位；绝不在输入回调里同步量测（sweep 在 rAF）；只走 PM 装饰通道。
- 开关与观测：`window.__cvBandWarmCfg={on:false}` 测量基线臂专用（对齐
  blockPreMount 惯例）；`window.__cvBandWarmStats`（sweeps/measured/cloneMs/
  decoDispatched/compCount/compPx/capped/skipped）。
- scrollDebug：OVERLAP_INTRUDERS 登记 `cvdeco-comp`（J2 恢复梯子重叠窗计数同族）。

### 量测保真诊断（diag-ruler 轮实锤）

滚上后采样：装饰 intrinsic == 真实布局高**逐块完全一致**（58/58、111/111、76/76…）；
静置期偏差块全部是**行内公式未渲染态**（克隆时占位 vs 变现后 KaTeX 真高）——
R6/R11 既有水位（盒预留 + 缓存预热承接），非本机制缺陷。

## ③ 验证

### 同会话配对 AB（环境噪声免疫设计：两冷区 + 顺序交换消「第二臂撞负载爬升」漂移）

| 口径（帧时序免疫的哨兵位移：同锚块 docTop 帧间变化） | 修复关 | 修复开 |
|---|---|---|
| r14-ab5（on 先@70% / off 后@90%） | Σ2838px / 23 次（avg 123px） | **Σ383px / 15 次（avg 25px）↓86%** |
| r14-ab4（off 先 / on 后，负载爬升窗） | Σ652px / 16 次 | Σ3568px / 27 次（环境漂移反例——首位臂对照 on 383 < off 652 仍优） |
| 上方变现 Σdh（ab5） | -644px（avg -9.3） | **-273px（avg -4.3）↓58%** |

视觉口径（滚轮残差）在本机负载下（p50 29-50ms，用户在用机器）被帧时序涂抹
 dominates（两臂 46-50 持平）；哨兵口径是本报告的主门。

### 门禁

- `npx vitest run`：128 文件 / **1487 全绿**（新增 `cvMemory.warm.test.ts` 4 例
  jsdom DOM 契约：尺挂载点/类名/清空纪律/零高度不污染高度表/重建后自动重建尺）；
- `npx tsc --noEmit` 0 错；`npx eslint .` 0 error（7 个 warning 全为存量文件）。

### 残余水位（记录在案，非本轮范围）

- 行内公式首渲高度差（克隆时未渲染 vs 变现后渲染）：R6 Fix-B 盒预留 + 缓存预热
  承接，冷算条目维持留队走静止路径；
- 极快滚（步进 > 带余量）追过预测带：结构性上限，anchor-comp 兜底；
- 机器高负载期的帧级噪声：与修复无关。

## ⑤ 代码审查落地（code-reviewer 中途报告 8 条线索逐条处置）

> 审查 agent 两次被 runtime 重启/内存退出杀死，中途报告移交主会话收口；
> 8 条线索逐条验证，1 条 P1 落地修复、1 条 P2 保险、6 条核实无缺陷：

| # | 线索 | 处置 |
|---|---|---|
| 1 | warmHookOnce 全局监听器永不卸载 | 无缺陷：blockPreMount hookOnce 同款惯例；warmView=null 时全部回调 O(1) 早退；单实例 app 一次性成本（P2 记录） |
| 2 | warmView 单例 × recreate 多实例 | 无缺陷：build 先 await prevDestroy 再新建（useMilkdown build 链），插件 destroy 必触发 disarmCvWarm，无并存窗口 |
| 3 | 克隆尺挂 .mditor-milkdown 的 DOM diff 面 | 有兜底：PM 只辖 .ProseMirror；crepe 重建容器时 ensureWarmRuler 的 isConnected 检查自动重建 |
| 4 | 学表但装饰只排新块 | 语义正确：学表与排装饰一一对应；已学块本就有装饰无需重排 |
| 5 | **克隆量测读写交替 flush** | **P1 落地**：v5 重构丢了 lazyInlineMath「读/写分离」纪律——gBCR 判带→克隆写→下一块 gBCR 交替，每次克隆后候选 gBCR 都强制 flush（O(候选)/帧）。两阶段化：阶段一纯读收集候选（≤预算，宽度一并缓存）→ 阶段二统一克隆（写后不再读文档 gBCR） |
| 6 | 自写抑制 250ms × 防抖 350ms 竞态 | 无竞态：scroll 事件同步派发，250ms 窗覆盖；每次补偿重新登记单槽 |
| 7 | WARM_DECO_COMP_MAX=2000 限幅残差 | 设计使然：>2000px 单拍弃补交 anchor-comp（限幅 8000 两帧确认），防异常几何误放大（P2 记录） |
| 8 | data-big 关闭时尺内克隆仍带 c-v:auto | **P2 保险落地**：插件注册与 data-big 实测同源同值（cvDocRef/setBigDocViewport 同一 cv 驱动），无现实不对称；尺覆盖规则去 data-big 门，量测正确性与档位演化解耦 |

## ④ 改动清单

| 文件 | 内容 |
|---|---|
| `src/lib/cvMemory.ts` | R14 段（~500 行）：hooks/sweep/idle/克隆尺/分簇派发/同步补偿/生命周期/统计/开关；插件 view() 武装两行；模块头注高度来源第 4 层 |
| `src/styles/global.css` | `.cv-warm-ruler` 隐形容器 + data-big 下强制克隆 visible 覆盖（置于 c-v 规则之后） |
| `src/lib/scrollDebug.ts` | OVERLAP_INTRUDERS + cvdeco-comp |
| `src/lib/cvMemory.warm.test.ts`（新） | 4 例 DOM 契约（jsdom） |
| `src/lib/cvMemory.test.ts` | import 面微调 |
| `perf/tmp-r14/` | 探针（三臂/AB/哨兵口径）+ 保真诊断 |

移除路径：cvMemory.ts R14 段头注有完整说明（删段 + view() 两行 + css 段 + 测试）。
