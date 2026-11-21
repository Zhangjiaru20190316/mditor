# 提示词：大文档「初次向上滚动抖动」第三轮根修（R16）——首滚窗口 × 页面/公式首次刷新专项

> 用法：将本文件全文作为任务提示词投喂给编码 agent（如 ZCode / Claude Code），在 `mditor/` 项目根目录下执行。
> 前置阅读（动手前必读，防重走）：
>
> - `docs/large-doc-upscroll-r15-report.md`（R15：五个残留机制 RC-A~E 定罪与修复、残余水位声明、门禁口径）
> - `docs/large-doc-upscroll-bandwarm-report.md`（R14：带内高度预取、克隆量测尺、cvdeco-comp 由来）
> - `docs/large-doc-upscroll-jank-report.md`（R8：负结果清单——方向不对称证伪、位置混杂伪象，禁用「头部 down 对照 vs 中部 up」口径）
> - `docs/large-doc-first-scroll-formula-flash-report.md`（R13：块级公式全输入类型预挂载、开篇首滚窗 H4）
> - `src/lib/cvMemory.ts` / `src/lib/lazyInlineMath.ts` / `src/lib/scrollDebug.ts` / `src/lib/blockPreMount.ts` 各头注（R11-R15 机制与红线全录）
> - 探针模板：`perf/tmp-r15/probe-attrib.mjs`（双口径逐帧归因 + 克隆对照实验），历史产物 `perf/results/r15-attrib-*.json`

---

## 一、角色与任务

你是 **mditor**（Tauri 2 + React 18 + Milkdown 7 + Vite 5，Windows/WebView2 优先）大文档滚动性能专项的负责人。R14（5.3.5）/ R15（5.3.6）两轮均自称「根治」，复验口径下真实视觉跳变 Σ~1400-1500px → 201px（↓86%）、停滚大跳绝迹——但**用户终检仍在复现**，并给出关键澄清：

> **症状原话（2026-11-15）**："修复大文档初次向上滚动页面抖动的问题（下滑不会），已经修了一轮但是没修好"；"**注意初次向上滚动不是先下滑再上滑动出现的，是直接上滑出现，及页面和公式首次刷新时**"。

任务纪律：**先探明根因，再修复，仔细认真**。目标是让「直接首滚上」场景下页面（cv 块变现/装饰）与公式（行内 KaTeX 首渲、块级公式首挂换装）的**首次刷新对用户无感**——不许再出现「探针口径达标、用户口径仍抖」的错位。

## 二、复现口径澄清（本轮第一优先，归因前必须对齐）

R14/R15 的验收场景是：**跳 90% → settle（含可选预热等待）→ 慢滚上 40×120px@160ms**（`perf/tmp-r15/probe-attrib.mjs:17,384`）。用户澄清的复现是：

1. **直接上滑**：打开大文档（恢复上次位置/落位于文档深部）后，**第一个滚动动作就是向上**——中间没有先下滑，没有 settle 等待，很可能也没等预热跑完。R15 场景里的「settle 期末带内覆盖 precheck」在真实首滚窗口根本不成立。
2. **页面和公式首次刷新时**：抖动与 cv 块首次变现/首次装饰派发、公式首次渲染/首次换装在时间上对齐——即上方冷带「第一次被触到」的那几帧。
3. 下滑不会抖：下滑方向的既有治理（下行带预取、下行渲染路径）有效，可作阴性对照。

**推论（待证）**：两轮修复把「settle 后慢滚上」的水位打到了 201px，但「开档 → 落位 → 首个 wheel」这个窗口内的冷带变现波（恢复落位注释明言"此后上方块逐批变现"，`src/hooks/useMilkdown.ts:2682`）从未被单独归因过；R15 自认的残余水位（表格纠错波、KaTeX 行盒微差族）也可能正是用户感知的主体。**本轮探针必须先在用户口径复现，不许沿用 R15 场景结论直接开修。**

## 三、已知格局与嫌疑清单（阶段 0 逐一定罪/排除，勿跳过归因）

R15 已修且不许翻案重查的：RC-A 行内公式占位↔渲染态高度差（尺终态化 + mathpump-comp + UP_BAND_PX=1800）、RC-B prewarm 停滚恢复成串大跳（迁移克隆尺 + 大跳转重排序）、RC-C 装饰派发无限顺延（warmDecoTick 距离排序分段重写）、RC-D 双重补偿回路（期望值登记 seq + anchor-comp 吸收防线）、RC-E 尺克隆被 c-v:auto 跳过（CSS 特异性 (0,4,0)）。

嫌疑按优先级（全部待阶段 0/1 实证，排序仅是搜索优先序）：

- **H0 版本差（必查项，防假阳性）**：5.3.6 安装包打于 2026-11-14。先核实用户复测的实例版本——`%LOCALAPPDATA%/Mditor/mditor.exe` FileVersion、行为特征码探针（如 `__cvBandWarmStats` 出口、R15 修复特征行为）。若用户跑的是旧包，先换 5.3.6 复测；若 5.3.6 仍抖，H0 排除、继续往下。
- **H1 首滚窗口（最大嫌疑）**：开档 → 恢复落位（`useMilkdown.ts:2600-2740` 锚块落位 + 双 rAF 写 scrollTop + 落位校正）→ 用户直接上滑。此时：prewarm 刚按开档视口起序（或未及覆盖上方带）、落位后上方冷带逐批变现波正与首滚叠加、R15 的「大跳转 400ms 去抖重排序」是否覆盖「开档即滚」、G6 让路窗口是否把首滚暴露给冷带——这条链从未在「不 settle」口径下归因。
- **H2 表格纠错波**：R15 自认残余「首轮滚动的表格纠错波（48→真值自纠，一次性）」——只留了推断，没有归因探针维度（r15 探针无表格块跟踪），也没有修复。若用户文档表格多，首滚上「页面首次刷新」的抖动主体可能就是它：尺终态化（finalizeCloneMath）只覆盖公式，表格量测保真与盒锁未验证。
- **H3 KaTeX 行盒亚行级微差族（2.5-8px）**：R15 自认残余。单帧小、但首滚窗口成族连发是否可感？inlineBoxPrewarm 默认开启后盒表覆盖率在首滚时刻的时序（空闲分批是否来得及填完上方带）未验证。
- **H4 落位链交互**：恢复落位的校正写入（:2714-2735）与首滚补偿族（cvdeco-comp / mathpump-comp / premount-comp / anchor-comp）的期望值登记是否在开档窗口正确挂钩；落位写入被 scroll 监听误读为用户滚动的旧病（RC-D 半宗）在首滚窗口是否复发。
- **H5 快滚臂**：用户"上滑"大概率是触控板/滚轮快滚。R15 门禁只有慢滚 40×120px@160ms；快滚（大步长/惯性）下预测带（1600px+步进）与 UP_BAND_PX=1800 是否追得上、补偿是否成段超限，未实测。

## 四、文件地图（HEAD = 5.3.6 状态，直接引用）

- `src/lib/cvMemory.ts`——cv 档预热与量测主体：克隆尺（finalizeCloneMath 终态化、真实 clientWidth 尺宽）、warmDecoTick（距离排序分段 + 段级同步补偿 decoAnchorComp + 8ms 自适应）、prewarm/reseq（大跳转 400ms 去抖重排序）、learned 兜底重排、idle 吞吐 64 块/拍；开关 `window.__cvBandWarmCfg`、统计 `__cvBandWarmStats`。
- `src/lib/lazyInlineMath.ts`——行内公式：mathpump-comp 渲染批同步补偿、上滚带渲染放开、激活带 UP_BAND_PX=1800、自写抑制 seq。
- `src/lib/blockPreMount.ts`——块级公式全输入类型预挂载（R13）：wheel/touch/scroll 驱动 sweep + idle 兜底、premount-comp、防护三重门。
- `src/lib/inlineBoxPrewarm.ts`——行内盒预热（默认开启，空闲分批填 inlineBoxes）。
- `src/lib/scrollDebug.ts`——期望值登记 noteExpectedScrollWrite/matchExpectedScrollWrite（seq 非消费匹配）、anchor-comp 两帧确认 + 补偿族吸收防线、`window.__scrollDebug`。
- `src/styles/global.css`——`.cv-warm-ruler` 尺克隆强制 visible 特异性 (0,4,0) 段。
- `src/hooks/useMilkdown.ts:2600-2740`——打开文档恢复落位（锚块落位与上方占位解耦、双 rAF 首布局后写 scrollTop、落位校正循环）。
- `src/lib/memory.ts`（isBigDocCv 档位判据）+ `src/hooks/useMemoryGuard.ts`（内存守卫，预挂/预热预算必须 consult）。
- 探针：`perf/tmp-r15/probe-attrib.mjs`（用法 `node perf/tmp-r15/probe-attrib.mjs --doc 1MB压测 --steps 40 --step-px 120`，CDP 9223 dev / 9224 打包）；压测档 fixture：`一元微分学习题集_1MB压测副本.md`（1.57MB/11629 块）、`无穷级数_密度档压测副本.md`（156KB/2355 行内公式）；用户真实库此前用 `E:\笔记\cmc` 冒烟。

## 五、执行阶段（每阶段产物落盘后再进下一阶段）

### 阶段 0：版本核实 + 用户口径复现（不写任何修复代码）

1. H0 核实（安装包版本 + 特征行为）；若非 5.3.6，先让用户口径在 5.3.6 上复测确认症状仍在。
2. 在 dev（CDP 9223）上构造用户口径臂并复现：打开 1MB 档（带恢复位置的落位，即先滚/跳到深部再关闭重开，或直接用恢复链）→ **立即**直接上滑（快滚与慢滚两种）。记录抖动清单：发生时刻、像素量、同帧对齐的刷新事件（cv 变现/装饰、行内 ready、块级 mnt、prewarm 批）。
3. 若 dev 复现不出：换 5.3.6 安装包实例（9224）复测；仍复现不出 → 口径未对齐，**停下呈报**（列出已试臂与结果），不许猜着修。

### 阶段 1：归因探针（产物是证据，不是代码）

- 以 `perf/tmp-r15/probe-attrib.mjs` 为蓝本建 `perf/tmp-r16/probe-firstup.mjs`，新增场景臂：
  - **A 开档→立即首滚上**（快/慢两档；不 settle、不等预热）——主臂；
  - **B 开档→等预热/静置→首滚上**——隔离「首滚窗口」变量；
  - **C 跳 90%→settle→慢滚上**——R15 原臂，回归对照；
  - **D 先下滑再上滑**——用户明言不抖，阴性对照；
  - **E 纯下滑**——阴性对照。
- 扩归因维度：表格块专项跟踪（tag=TABLE 的高度/pin/deco/变现 delta——补 R15 空白）；行内公式 ready 态与块变现的先后帧关系；prewarm/reseq/G6 让路事件与首滚帧对齐；落位校正写入与补偿族的期望值登记命中情况。
- 沿用双口径（三哨兵残差 + 锚块 rect.top 视觉残差，剥离滚轮采样伪影）与克隆对照实验（**必须覆盖表格块**：atContentW == realH 逐块验证）。
- 输出 H0-H5 定罪/排除表（含数据与产物文件名），写入 `perf/results/r16-phase1-attribution.md` 后才准动修复。

### 阶段 2：修复迭代（fix1→fixN，每步一个探针编号 + 前后对比）

- 修复语义必须对齐既有纪律：补偿在 paint 前提交、经期望值登记（seq）、rAF/idle 调度、不破坏 R15 五项修复与补偿族吸收防线。
- 预期方向（以阶段 1 定罪为准，不预设结论）：首滚窗口的上方带覆盖时序（落位后立刻按「上方优先」重排预热/装饰序，赶在首个 wheel 前）、表格终态量测/盒锁、快滚臂预测带与补偿限幅、落位写入的登记挂钩。
- 每步 fix 后跑主臂 A + 对照臂 C/D/E，防「按下葫芦浮起瓢」；出现翻案式改动（推翻 R15 某项修复）须先举证旧修复在新证据下有害。

### 阶段 3：门禁、审查、打包

- 全部门禁（§七）达标 → `code-reviewer` 全量过一遍（对齐 R15 的 P0/P1/P2 逐条处置规格）→ 版本 5.3.7 四处同步（package.json / tauri.conf.json / Cargo.toml / Cargo.lock）→ `npm run tauri build` → 安装包冒烟（用户口径：真实大文档打开→直接首滚上，仪器断言 + 目视无感）。
- 交付：`docs/large-doc-upscroll-r16-report.md`（归因实锤链 → fix 迭代 → 门禁表 → 遗留）、CHANGELOG 5.3.7 条目、`perf/results/r16-*` 全部产物。

## 六、硬约束（红线，违反即返工）

1. 归因先行：阶段 1 定罪书落盘前禁改 `src/`；每个 fix 必须有独立探针证据编号，不许"顺手修"。
2. 挂载/渲染/量测永不在 wheel/scroll/IO 回调内同步执行——rAF/idle 纪律（红线 17 沿用）。
3. R15 修复清单（RC-A~E）与 R13 预挂载链不许翻案重查；新修复不得绕过期望值登记与补偿族吸收防线，不得引入第二套补偿回路（RC-D 教训）。
4. ABAB 开关语义保留：`__cvBandWarmCfg` / `__blockPreMountCfg` off 必须回到旧行为供基线臂；`__cvBandWarmStats` / `__scrollDebug` stats 字段只增不破。
5. 不引入新依赖；补丁侧（`patches/@milkdown+*`）改动须再生成 patch 并清 `node_modules/.vite`；Git Bash 下 taskkill 须 `cmd //c`。
6. R8 负结果不许重走：方向不对称已证伪（位置混杂伪象）、禁用「头部 down 对照 vs 中部 up」口径；对称性判定用同位置深位对照。
7. 用户真实库冒烟只读（滚动观测），不改用户笔记；探针全部产物落 `perf/results/`。
8. 验收场景必须含用户口径主臂 A——只跑 R15 原臂 C 达标不算结题。

## 七、验收标准（门禁表，全达标才可结题）

| # | 门 | 判定 |
|---|---|---|
| G1 | 主臂 A（开档→直接首滚上，快/慢 × 1MB/密度档）真实视觉跳变 | 单次最差 \|px\| ≤ 24，其余 ≤ 17，Σ ≤ 250px 量级（具体值以阶段 1 基线臂钉死并写入报告）；「首次刷新帧」（首变现/首渲染同帧）跳变对齐此限 |
| G2 | 停滚后大跳（\|px\| ≥ 46） | 主臂 A 与全部臂 = 0 |
| G3 | 阴性臂不回归 | D（先下后上）/ E（纯下滑）维持无抖；C（R15 原臂）不劣化于 R15 水位（Σ201px/最差 -24px 同级） |
| G4 | 克隆量测保真 | atContentW == realH 逐块一致，**覆盖公式段与表格块** |
| G5 | 回归门 | R7/R8 D 组（密度档位移帧全 0、1MB ≤9 不劣化）+ M 组（vpUnready 0/泵队列 0/块公式挂载率 100%）维持 |
| G6 | 守卫 | vitest 全绿（新增场景契约测试）+ tsc 0 错 + eslint 0 error（存量 warning 不增）+ useMemoryGuard 门不回归 |
| G7 | 打包冒烟 | 5.3.7 安装包，真实大文档打开→直接首滚上：仪器断言达标 + 目视无感；R15 口径冒烟不回归 |
| G8 | 文档与产物 | R16 报告 + CHANGELOG 5.3.7 + `perf/results/r16-*` + 探针脚本留档 |
