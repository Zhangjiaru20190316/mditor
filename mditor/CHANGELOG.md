# Changelog

## 5.3.11（2026-12-01）：大文档滚动「滑动卡顿」——帧节奏 + 位移双口径治理（R21）

### R21 大文档滚动「滑动卡顿」治理（已结题；1MB 压测档留档）

- **修复：行内公式 demote 波次合批（读/写分离）**（`lazyInlineMath.ts`
  `flushDemotes`）。离开 IO 带的公式各自 `setTimeout` 降级，在滚轮串间隙（>400ms
  无输入）集中到期；逐个执行时「读盒尺寸 → 写占位 → 下一个读盒尺寸」，每次读都
  触发一次强制布局。LoAF 实锤：271KB 档 20 次 demote 合计 261ms（单次 52.5ms）。
  现在到期的降级进共享队列，由一个 0 延时定时器统一执行——先读完所有盒尺寸（一次
  强制布局），再统一写占位；执行时若用户又在滚动，整批顺延一个 `DEMOTE_DELAY`。
  `DEMOTE_DELAY`、静止门、回带双保险（R6 Fix-A/C）、锁盒语义（R7 Fix-A）不变。
  真实滚轮：271KB 档 S3 首遍 >32ms 帧 5→0、最长帧 73→24ms；1MB 压测档两轮与基线
  落在同一噪声带，**无可证明效果**（该档由空闲预热切片等支配）。
- **修复：跳过态预绘必须以块真的处于跳过态为前提**（`cvMemory.ts`
  `prePaintSkippedBlockOnce`）。预绘的收集条件是「视口上方 600px 以外」，但 WebView2
  渲染窗前沿约 2200px——渲染窗内的块早已变现，预绘是真实布局变更且该路径不带
  补偿。真实滚轮实锤（271KB 档下滚）：滚轮串间隙的 idle 帧预绘了视口上方
  825~1108px 的三个段落，各长高 3/15/16px，视口内容整体位移 34px，下一帧才被
  别的补偿器补回。现在预绘前用 `isCvSkipped()` 真判定，已变现的块交给公式泵
  （pumpCompensate 同帧补偿）。真实滚轮、R20 位移口径：271KB 下滚
  回弹 34→0、顺向超量 22→0（该轮零块高变化）；上滚两场景无回退。
- **修复：跳过态预挂载的块级公式在变现长高时同帧补偿**（`blockPreMount.ts`
  `finishSettleWatch`）。真实滚轮实锤：开档后位置未稳时，预挂载把视口上方
  1300~2300px 的块公式在 `content-visibility` 跳过态就挂好；跳过态的盒子由 pin +
  预留决定，而这个 pin 仍是占位高（`refreshCvPinForBlock` 对跳过态早退，挂载态
  高度没量到）。R20 的定型跟踪挂载 4s 后一律收尾——用户停顿几秒再上滚，块进入
  渲染窗变现时各长高 41~102px，无人补偿：68KB 档一次上滚 12 处、视口内容顺向
  多走 678px。现在定型跟踪对「仍处跳过态且预留未撤」的块观察到变现为止，变现
  长高走既有 ResizeObserver 补偿路径（块在视口上方 → paint 前补写 scrollTop →
  挂载态高度写回高度表并撤预留）。真实滚轮、R20 位移口径（丢滚 / 回弹 /
  顺向超量）：68KB 上滚 678→0、455→0，271KB 上滚 171→0、71→0、切回等 2s 70.5→0；
  帧节奏不变（p95 6ms）。
- **观测基建**（`src/lib/frameTrace.ts`，默认关）：滚动期各子系统（cvMemory 带内
  预取 / 行内公式泵 / 代码块预挂载 / 预测扫描 / idle 轮询 / 三套空闲预热 / 盖章
  通道 / scrollDebug tick）的每帧主线程耗时出口 `window.__frameTraceStats()`
  （开关 `window.__frameTraceCfg = { on: true }`），供真实滚轮探针按帧对齐归因——
  R14–R20 只量了位移（跳动/弹回），帧节奏从未被同窗测过。关闭时不读时钟、不起
  rAF，调度行为零变化。
- 基线（WebView2 158、165Hz，归因书 `perf/results/r21-phase1-attribution.md`）：
  真实笔记（68KB / 271KB）滚动帧间隔 p95 = 6ms、子系统 JS 0.2~0.8ms/帧——帧节奏
  完好，「卡」的真身是内容跳变；1MB 压测档帧间隔 p50 34~38ms、>32ms 帧占 53~64%，
  来源是空闲预热切片与滚动相撞（单次 15~18ms）、demote 波次（强制布局）、盖章
  通道（单次 27.7ms）。
- **收尾状态**（结题报告 `docs/large-doc-scroll-smoothness-r21-report.md`）：真实笔记
  12 个场景回弹 / 顺向超量归零（「切回即滚」的文档重建冻结期除外），滚动窗 >32ms
  帧 6 → 2；1MB 压测档帧节奏未治（空闲预热切片、wheel 事件内同步微扫、盖章通道
  与滚动相撞），留档。**未做**：安装版冒烟 / 打包、M/T 组与 1MB 打开 / 打字 / 切换
  基准复测、1MB 档 ABAB。门禁：vitest 143 文件 / 1553 条、tsc 0、eslint 0 error。

## 5.3.10（2026-11-25）：大文档切回后「首滚上跳动/弹回」——公式块三态高度切换根治（R20）

> 归因与复验数据见 `docs/large-doc-upscroll-r20-report.md`；真值口径工具在
> `perf/tmp-r20/`（真实滚轮注入 + 轻量多哨兵探针；口径定义见 `metrics.mjs`）。
> **验收口径换新**：此前各轮用 CDP 合成滚轮（瞬时跳变）在 1.57MB 压测副本上
> 测「锚块位移」；本轮改用真实滚轮消息（一格 100px、约 180ms 平滑动画），在
> 用户真实笔记的副本（67KB / 271KB）上按「用户看到了什么」计：丢滚、回弹、
> 顺向超量。

### 根因（5.3.9 包复测仍跳动/弹回）

- **公式块三态高度切换（主犯）**：块级公式（Crepe 改写成 code_block）的高度
  表条目取自**挂载后**的真实高度，但 `contain-intrinsic-size` 只在 c-v 跳过态
  生效——块一变现而尚未挂载，占位 pre 的自然高度只有几十 px。真实滚轮逐帧
  实锤（切回标签后 0.3s 上滚）：视口上方三个公式块 167/167/116 → 59/75/59 →
  167/167/148px，视口整屏 −203 / +128 / −81px 三连跳，全部落在首滚头几格。
- **水合竞态**：恢复覆盖链先用克隆尺给未挂载公式块量出「占位自然高」并落
  pin，之后的高度表水合见「已有 pin」就跳过，表里更好的挂载态高度没用上。
- **预览迟到**：KaTeX 预览异步出现，首挂高度是中间态（271KB 档实测 250 →
  350.7px），中间态还被记进高度表。
- **恢复期补偿截断**：单拍落 pin 的合法位移可达上万 px（271KB 档切回实测
  +9166 / +10869px/帧），固定 8000px 限幅把它截成半截补偿。
- **证伪的旧假设**：「补偿写 `scrollTop` 打断滚轮平滑动画」不成立——动画
  进行中的写入实测视觉无感（锚块位置 ±0.2px、丢滚 0）。

### 修复

- **高度预留**（`cvMemory.ts`）：未挂载的公式块加 `min-height` = pin 对应盒高，
  使「跳过 / 变现未挂载 / 挂载」三态等高；挂载完成即撤，只撤自己写的。
- **水合以表为准**：未挂载公式块已有内联 pin 时不再跳过（表里的条目只可能
  来自挂载态）。
- **挂载后高度定型跟踪**（`blockPreMount.ts`）：共享 ResizeObserver 跟到高度
  稳定，刷新高度表；块整体在视口上方时同帧补写 scrollTop。与既有补偿器去重
  （重校验链在盯的块、c-v 跳过态的块都不补）。
- **补偿限幅**：派发补偿限幅按本批 pin 总高放宽（瞬移防护默认仍是 12000px）；
  单块首挂补偿上限 400 → 2400px。

### 验证（真实滚轮；可见口径：回弹 / 顺向超量应为 0，丢滚 ≤ 5px）

| 场景 | 修复前（5.3.9 包同源码） | 修复后 |
|---|---|---|
| 67KB · 切回后 0.3s 上滚 | 回弹 132–271px（1–2 帧）、丢滚 −200~−272px | **回弹 0、顺向超量 0**、丢滚 −4px（3 轮） |
| 271KB · 切回后 0.6s 上滚 | 基线空跑，未取到 | 回弹 0、顺向超量 0、丢滚 ≤1px（2 轮） |
| 271KB @30% · 等 2s 上滚 | 顺向超量 94px（预览迟到的 +101px 重排） | 0 |
| 271KB · 等 0.8–2s 上滚（三个位置） | 基线空跑，未取到 | 回弹 ≤0.2px（6 轮） |
| 67KB · 等 2s 上滚 | 干净 | 干净 |

- 上表为 dev 实例 + 真实滚轮；修复后最后一处收尾改动（跳过态的块不再重复
  挂观察）之后只跑了自动化门禁，真实滚轮补测因用户正在使用应用而空跑。
- vitest **139 文件 / 1535 条全绿**（R20 契约新增 13 条，含变异检查）；tsc 0；
  eslint 0 error（7 warning 为存量）。
- 安装版 5.3.10 已静默安装（FileVersion 5.3.10），**用户实测确认跳动消失**；
  安装版上的自动化验收未运行（当时用户实例在运行，探针按保护机制退出）。

## 5.3.9（2026-11-22）：大文档「直接首滚上」抖动根治——派发补偿可靠性（R18）+ 零 DecorationSet 架构重构（R19）

> R18 归因见 `docs/large-doc-upscroll-r18-report.md`；R19 归因见
> `docs/large-doc-upscroll-r19-report.md`。R19 随 11-22 14:54 的 5.3.9 包
> 发布，当时未录入本文件，此处补记（2026-11-25）。

### R19（补记）：主线程阻塞与变现零误差

- **RC-1 卡顿主犯**：`prosemirror-view` 的 `DecorationSet.forChild` 对每个顶层块
  线性扫描全部装饰（11,629 × 11,629 ≈ 1.35×10⁸ 次比较），每次派发阻塞主线程
  150–575ms。移除 DecorationSet 通道，改为暂停 `view.domObserver` 后直写
  `contain-intrinsic-size`。
- **RC-2 变现缩水**：`contain-intrinsic-size` 指定的是 content-box，旧代码直接
  写 `offsetHeight`（border-box）→ 段落变现 −8px、标题 −4px、引用 −12px、代码
  块 −26px；克隆尺补齐 BFC 语义（列表末项 +16px）。
- **RC-3 公式错拍**：上滚扫描顺序反转、陈旧探测条目占用配额、已缓存公式未
  趁跳过态预绘。
- **RC-4 二次误补**：`scrollDebug` 滚动中保留旧哨兵导致 +291px 重复补偿；无
  诊断订阅者时仍全树轮询。
- **RC-5**：`checkVisibility({contentVisibilityAuto:true})` 只查祖先链，导致
  3em 占位高被误学进高度表。
- **RC-6**：`hashNode` 忽略行内原子节点，独立公式段落全部碰撞到空段落的键。
- 验证（旧探针口径）：各臂真可见 Σ=0；vitest 1522 条全绿。
  **更正**：R19 报告帧间隔 `max` 列原值是原始数据的 1/10，已按原始值改正。

### R18：根因（5.3.8 残余的主犯：装饰派发裸奔）

- **哨兵选取脆弱**（fix-5 核心）：段级补偿的视口哨兵用「二分首块 +
  height>0 单块判据」选取，视口顶是零高孩子（空段落 / 变现瞬态 / 零高
  widget）时取不到哨兵 → 派发裸奔（rebuild-slice 的 pin 落地位移直接
  可见，等 anchor-comp 两帧确认迟到纠正 = 弹跳）。f2A1 计数器实锤
  **noAnchor=20/46**（stale=0、sj=0）。
- **无补偿路径**（fix-6）：learn→scheduleRebuild→startSlicedRebuild 的
  整树分片派发完全没有段级补偿（f1A1 t=575 位移 -63.4 无派发计数）。
- **pin 精度**（fix-1/3，次要 ±8 族）：finalizeCloneMath 写真身 HTML 前
  不清克隆继承的锁盒内联样式（vertical-align:bottom 对 inline 生效，
  与真渲染 clearLockbox 后差一行内偏移）；learnVisibleSizes 把源码态
  （公式未渲染）高度学进表污染 pin。
- **负结果回滚**（fix-2）：UP_BAND_PX 1800→2400 扩带——恢复带激活条目
  +33%，泵与覆盖链同帧叠加超帧 → rAF 饥饿 → 落位带覆盖 34/34→17/33
  崩塌、真可见 272→427 回退。与 R17 fix-14 同构教训：**扩带挤占覆盖链
  帧预算，扩带只扩候选集不改善落地**。

### 修复（真可见 Σ 272/217 → 28/75/183；noAnchor 20→0）

- **fix-5 哨兵稳健化**：pickWarmSentinel 二分后前向扫描 ≤8 个跳过零高
  孩子；取不到哨兵不派发（段回队 60ms 快拍重试，连败 8 拍保险丝后仍
  派发）；跳过原因三分类计数（fix-4：noAnchor/stale/sj）。
- **fix-6 整树重建补偿化**：startSlicedRebuild 每片派发挂同款哨兵补偿。
- **fix-1 锁盒清理**：finalizeCloneMath 真身路径清全部锁盒内联样式
  （与 applyRenderedHtml→clearLockbox 同集）；盒路径先清陈旧 minHeight。
- **fix-3 源码态不学**：learnVisibleSizes 跳过含未渲染行内公式的块。

### 验证（诚实口径）

- A 臂（用户口径：切回大文档直接首滚上）真可见 Σ **28/75/183** vs 基线
  272/217；f5A1 单轮 8370px 派发位移**全额同帧补偿**（不可见）。
- C 臂回归（R15 口径）真可见 **262** vs R17 343 / R16 622——逐代改善
  无回退；残余全为 ±8-16 小跳族。
- 落位有效性核验全轮通过；vitest **1513 全绿** / tsc 0 / eslint 0 error。

## 5.3.8（2026-11-16）：大文档「直接首滚上」抖动续修（R17——R16 后用户仍复现）

> 归因与复验数据见 `docs/large-doc-upscroll-r17-report.md`；探针
> `perf/tmp-r16/probe-firstup.mjs`（新增落位有效性核验）。

### 根因（R16 遗留的覆盖竞速与渲染节拍）

- **3em 裸变现族（主犯）**：R16 终轮 recurring 跳变值 64/81.5/180.3/228.5
  全部 = real−48——未装饰块被渲染窗变现时从 3em 占位直接跳真高。R16 的
  覆盖链被节拍拖死：量测走滚动帧预算（6ms/12 块）+ 装饰派发 150ms 防抖/
  8ms 拍 + aboveFirst 预热 300ms 批同窗抢帧 → 反应窗（落位收尾到首滚
  ~300ms）只装 3-4 帧，带内覆盖完不成（实测 15/35、6/17）。
- **公式晚渲染（late 族）**：IO 激活落 800~1800 环的条目被泵判 rest 留队
  （上滚分类带宽 800 < 渲染窗 ~1250px）→ 块变现（源码态）→ 泵渲染 →
  ±8-16 双跳。
- **落位失败链**：锚块指纹用 textContent，懒公式占位态（源码文本）与渲染态
  （KaTeX 字形）跨态失配 → 精确落位退化为 scrollTop 梯子，被未长齐高度钳制
  乃至落 0；梯子 8×300ms 在慢解析下等不到高度长齐（R16 报告「最好轮 380」
  实为落位失败轮——R17 探针加落位有效性核验并判废重跑）。

### 修复（裸变现族消除；near 覆盖 8/14 → 13~19/近全；最好轮 Σ578 vs 基线 1202）

- **覆盖窗快车道**（fix-6/9/11/12）：恢复落位起点即起预量测（梯子飞行期只
  量测/入队，收尾首拍 1-2 大段派发）；覆盖窗专用预算（量测 14ms/96 块、
  派发 14ms、段细分 ≤24 块、装饰跳过 150ms 防抖逐帧 flush）；aboveFirst
  预热让位覆盖窗（reseq 顺延至覆盖链收）。
- **泵提速 + 上滚带对齐**（fix-7/13）：覆盖窗内泵帧预算 10→24ms（只作用
  静止补渲染路径）；classifyEntry 上滚带 800→UP_BAND_PX(1800)，与 R15
  「变现即终高」语义对齐。
- **落位健壮性**（fix-8/10）：锚块指纹渲染不变化（懒公式段归一为 data-value
  源码——占位态/渲染态恒等）；梯子在内容仍生长时延长重试（40×300ms），
  untouched/settled 判据不变（用户一滚即尊重现状）。
- **负结果已回滚**（fix-14）：WARM_BAND_PX 1600→2200 单边扩带无改善且
  P 族放大（f14A1 Σ1785）——渲染窗 ~2200px 级的对策应改滚动路径装饰延迟，
  记入报告 §⑦ 遗留。
- C 臂回归（R15 口径）：Σ1221/1234，方差带（552-1548）内，无回退。

## 5.3.7（2026-11-15）：大文档「直接首滚上」抖动（R16 用户口径对齐轮）

> 完整归因链 / 克隆保真 6 轮实验 / fix1-fix5 迭代（fix-5 负结果已回滚）/
> code-reviewer 全量处置见 `docs/large-doc-upscroll-r16-report.md`；定罪书
> `perf/results/r16-phase1-attribution.md`；探针 `perf/tmp-r16/`。

### 根因（R15 复验口径错位——「首滚」从未被单独测过）

- **口径对齐**：用户口径「打开大文档恢复位置后第一个动作就是向上滚」的
  落位链是会话内 tab 重开/切回（tab-restore）；R15 门禁场景（跳 90% + settle
  3s + 诊断滚轮）掩盖了首滚冷带——5.3.6 在用户口径下复现 Σ~1300-1400px。
- **表格块 pin 高估（A 臂最大单源）**：编辑器 UI 挂件（表格拖拽手柄/
  drag-preview）的定位样式挂 `.milkdown .milkdown-*` 后代链，克隆进量测尺
  后链断 → 挂件变流内元素参与布局 → 表格克隆高 ~2 倍（real 271/克隆 544、
  2102/2718）→ pin 高估 → 变现后收缩 -116~-560px 无补偿跳变；且
  `.milkdown .ProseMirror p` 双祖先链使克隆段落行高 28 ≠ 真身 24。
- **首滚窗口冷带**：恢复落位是程序 scrollTop 写入（无 wheel 打点），泵的
  预测带不重建、预热序「先下后上」让上方带永远最后被学 + G6 让路——
  带内公式从未被激活入队，块变现先于公式渲染（±24px 一行族）。

### 修复（G4 克隆保真逐块 Δ=0；表格族 byTag absDh 3282→<900；停滚大跳最好轮 12→1）

- **克隆净化 + 尺挂载点根修**：cloneNode 后删 UI 挂件；量测尺挂进真身
  `.milkdown`（Crepe root）内使全部样式祖先链原生命中（克隆与真身完全
  同源，克隆保真实验 6/6 精确相等）。
- **落位收尾变现带公式优先**：`prioritizeRestoreBandMath()` 把新视口变现
  带内未渲染行内激活入队并重排到泵队首（落位程序写入无 wheel 打点，
  IO/预测扫描都没跑过这些块）。
- **恢复落位上方优先预热 + 带内快覆盖**：`prewarmOrderAboveFirst`（视口
  带→上方由近及远→向下）+ 落位收尾 `prewarmRestoreResequence()`（400ms
  去抖、吸收落位回声的旧序 reseq）+ rAF 链 restore 档扫描（2800px 专用
  带宽、让位可重试、句柄受 disarm 管辖）。
- **rebuild-restore 同构路径**挂同款钩子；ABAB 开关语义保留（off 时预热
  序/带内覆盖回 5.3.6 行为）。
- 遗留（下轮输入）：快滚带宽（400px@70ms 未治）、未装饰块变现 330ms
  收敛瞬态、主臂方差驯化——详见报告 §⑧。



## 5.3.6（2026-11-14）：大文档「初次向上滚动抖动」残留根修（R15）+ 设置页字体叠字修复

> 完整归因链 / fix1-fix9 迭代实录 / 复验数据 / code-reviewer 全量处置见
> `docs/large-doc-upscroll-r15-report.md`；探针 `perf/tmp-r15/`、测量产物
> `perf/results/r15-attrib-*.json`（12 份）。5.3.5（R14）修后仍有可感抖动，
> 本轮归因探针实锤五个残留机制后逐一根治。

### 根因（R14 修复开启下的残留，r15 归因探针实锤）

- **量测尺克隆被 content-visibility:auto 跳过（隐蔽根因）**：`.cv-warm-ruler > *`
  强制 visible 的覆盖特异性 (0,1,0) 斗不过 data-big 基础规则的 (0,3,0)——深滚动位
  克隆全部被跳过，尺量出来的永远是 3em=48 占位高（克隆对照实验：任意宽度克隆恒 48，
  真实块 32/56）→ R14 以来 pin 大面积失真；
- **行内公式占位↔渲染态高度差**：尺量「源码占位态」高，变现时公式已渲染（±1 行
  ≈24px 成族，`dh=-24 decoP=true @dist≈1200`）；上滚带维持留队走静止补渲染
  （R4-①）让公式在变现后才渲染；
- **prewarm 干扰**：预热序按开档视口推进，滚动一停批次恢复即成串大跳
  （-320/-415/-800，补偿不足）；
- **装饰派发无限顺延**：超预算簇拆回单块后下一拍重新合并 → 永远派不动
  （settle 期末带内覆盖 12/37）；按 warmDir 全局排序把大批量 pin 派到文档顶，
  当前视口带反而最后；
- **双重补偿回路**：cvdeco-comp 同步补偿后 anchor-comp 对同一位移再补一次
  （scrollTop 漂移 runaway）；补偿写被 scroll 监听误读为用户滚动
  （方向翻转/误触预热重启）。

### 修复

- **cvMemory**：尺克隆公式终态化（缓存/冷算真身 HTML、会话盒锁盒、每块冷算 ≤6 条
  预算）；尺宽改真实 .ProseMirror clientWidth（根除 padding 差一行）；
  **CSS 特异性根修**让克隆强制 visible 恒胜；warmDecoTick 重写（拆平去重 →
  按距视口锚块距离分段 → 段级同步补偿 → 8ms 自适应预算，根除无限顺延）；
  prewarm 全面迁移克隆尺（零 PM 派发零强制 visible）+ 大跳转落位自动重排序 +
  已学未装饰兜底重排；idle 吞吐 12→64 块/拍；
- **lazyInlineMath**：渲染批同步补偿（mathpump-comp，rAF 内 render→flush→补→paint）；
  **上滚带渲染放开**（废除 R4-①/R6 Fix-B 保守门）+ 激活带扩到渲染窗外
  （1800px）——公式在变现前渲染完，变现即终高 = pin；
- **scrollDebug**：共享期望值登记（seq 非消费匹配，多监听去重）；anchor-comp
  补偿族双重补偿防线（窗口内只吸收基线）+ 自写登记；
- **inlineBoxPrewarm 默认开启**（R11 拍板落地）：空闲分批填公式盒表，
  占位锁盒复刻真身行内布局。

### 验证（1MB 档跳 90% 慢滚上，视觉口径剥离滚轮伪影）

- 真实视觉跳变 **Σ~1400-1500px → 201px（↓86%）**；单次最差从
  -120（整滚轮步长被吃）/-320/-415/-800 → **-24px 一次、其余 ≤17px**；
  停滚后大跳绝迹；克隆量测保真 atContentW == realH；
- `vitest run` 129 文件 1490 全绿（策略测试随新语义改写 + 新增 3 例契约）；
  tsc 0 错；eslint 0 error。

### 另含（工作区既有未提交修复，随版本合入）

- 设置页「字体叠字」根治（global.css）：面板级联入场动画 fill 由 both 改
  backwards——both 会把终帧 transform 永久钉成非 none 值，子级成永久层叠
  上下文困住弹层 z-index，被后续兄弟的不透明底盖住。


## 5.3.5（2026-11-13）：大文档「初次向上滚动抖动（下滑不会）」根修（R14 带内高度预取）

> 完整归因链 / 三轮方案迭代实测 / 同会话 AB 验证见
> `docs/large-doc-upscroll-bandwarm-report.md`；探针 `perf/tmp-r14/`、
> 测量产物 `perf/results/r14-upjitter-*.json`（9 份）。

### 根因（r14 基线探针实锤，1MB 档跳 90% 慢滚上 vs 跳 30% 慢滚下）

- cv 档（data-big）顶层块 c-v:auto + 3em 占位：**上方视口**冷块进入浏览器渲染窗
  （实测 ≈1250px）时变现（3em ↔ 真实高度），高度差平移下方全部内容 = 视口内容
  整体跳变（up 臂 31 个跳位帧、残差 -120px = 整个滚轮步长被吃掉 vs down 臂 5 帧噪声）；
  滚动进行中 anchor-comp 不参与（运动帧不补偿），静止后两帧确认补偿 = 可见抽搐；
- 冷因：prewarm 先下后上（上方 phase③ 最后）且滚动中让路；视口学习只挂文档变化
  不挂滚动；二次上滚的 remembered size 驱逐↔恢复往返（±23.6 成对震荡）也在基线实锤。

### 修复（`src/lib/cvMemory.ts` R14 段 + `global.css` 量测尺 + `scrollDebug.ts`）

- **带内高度预取**：滚动方向前方预测带（1600px + 步进余量 > 渲染窗 1250px）+
  idle 双侧轮询，未学块在到达前量高学表；装饰（intrinsic 占位 = 真实高度）经
  **分簇限块 rebuild-slice 派发**（350ms 防抖、每拍 ≤24 块、上滚大 pos 优先）落地
  → 浏览器变现 delta≈0；
- **克隆量测尺 cv-warm-ruler**：候选块 clone 进 .mditor-milkdown 下带 ProseMirror
  类的隐形容器量高（同排版上下文、宽度对齐、c-v 强制 visible 覆盖）——零 PM 派发、
  零编辑器布局扰动，实测 ~0.1ms/块（dispatch 路线实测每批 ~160ms 被否决）；
- **派发时哨兵差值同步补偿**（cvdeco-comp）：上方向块高变化无「安全时刻」，派发后
  同任务补 scrollTop（零帧可见窗口）；自写 scroll 事件按期望值吞掉；
- 预算只计真正克隆的候选（已学块跳过不占预算——防带内饥饿）；量测**两阶段读写分离**（阶段一纯读收集候选+缓存宽度、阶段二统一克隆——消除逐候选 gBCR 强制 flush，审查落地）；尺覆盖规则无条件生效（不依赖 data-big）；字体未就绪/sv 隐藏/
  恢复梯子在飞一律让位；`window.__cvBandWarmCfg={on:false}` 基线臂开关 +
  `__cvBandWarmStats` 统计；scrollDebug OVERLAP_INTRUDERS 登记 cvdeco-comp。

### 验证（同会话配对 AB，哨兵口径 = 帧时序免疫的同锚块 docTop 帧间不变性）

- 修复关 Σ2838px / 23 次（avg 123px）→ 修复开 **Σ383px / 15 次（avg 25px，↓86%）**；
  上方变现 Σdh -644 → -273（↓58%）；
- 量测保真诊断：装饰 intrinsic == 真实布局高逐块一致；残余偏差块全部是行内公式
  未渲染态（R6/R11 既有水位）；
- `vitest run` 128 文件 1487 全绿（新增 cvMemory.warm.test.ts 4 例 DOM 契约）；
  tsc 0 错；eslint 0 error。


## 5.3.4（2026-11-12）：导出公式截断根治 + 导出链全面正确性修复（MC 轮）

### 根因定罪（Edge headless 真实布局复现，`perf/mathclip/`，证据入 `perf/mathclip/results/`）

以 A4/15mm 版心（680px）+ KaTeX 多形态公式夹具在真实浏览器跑工厂/分页/
补丁测量面，三个「公式截取不全」根因全部坐实：

- **超宽公式被光栅窗口硬裁**：KaTeX display 公式是 `white-space:nowrap` 块，
  实测 1083px 公式在 680 版心下溢出 403px——PDF/PNG 工厂窗口
  `overflow:hidden` 直接把溢出段裁掉（长推导/长多项式右侧整段消失）；
- **公式补丁矩形缺墨迹**：KaTeX vlist 零高盒墨迹越出布局盒（实测块公式
  上方 5px、行内高公式上方 24px/下方 14px），矢量模式的补丁按布局盒
  `getBoundingClientRect` 裁剪——∑ 上下限顶部/行内高公式上下沿被削；
- **aligned/cases 行盒 2px 缝**：多行公式的行盒之间存在 2px 级间隙，分页
  刀口可落进公式内部（跨页切成两半）。

### 修复（PDF/PNG/DOCX 三链同修）

- **墨迹盒测量 `lib/exportInk.ts`（新）**：子树真实墨迹联合矩形（文本 run
  的 Range 矩形 + svg 盒，跳过隐藏 MathML 与 pstrut 撑高件）+ 护量/版心
  钳制，补丁/栅格化/缩放归一三处共用；
- **超宽公式缩放归一（Fix-C）**：工厂资源就绪后把宽于版心的 display 公式
  transform 缩放恰入版心（水平居中 + 高度补偿防重叠；行内超宽锚左下角缩
  进行盒），PDF/PNG 共用，且在任何测量之前落定——坐标面全链一致。版心内
  公式零改动；超宽代码行同病同修（工厂内 `pre` 按字符回行、表格/svg 钳
  版心——无滚动媒体面不存在横向滚动语义，HTML 导出保留滚动不注入）；
- **补丁矩形墨迹化（Fix-B）**：`collectPatchPlan` 对含 `.katex`/svg 的补丁
  取「元素盒 ∪ 墨迹盒 + 3px 护量」（横向钳版心防裁小画大错位）；行内补丁
  的自身匹配补齐（`.katex`/`.katex-display`/svg 自身即矢量件，querySelector
  只查后代）。纯 `pre` 块保持元素盒原语义（零墨迹越盒、零开销）；
- **公式块原子分页（Fix-A）**：`measureBlocks` 对 `div.md-math-block` 标记
  keepTogether（行盒照常测量——墨迹链仍成立）；高于一页的极端公式放行按
  行切分（完整性优先：整块推下页必然溢出页底丢内容）；
- **DOCX 栅格化墨盒（Fix-B DOCX 面）**：`rasterizeFormulas` 的栅格化窗口
  从布局盒 `offsetWidth/Height` 换为「布局盒 ∪ 墨迹盒 + 护量」的外包裹壳
  （SVG foreignObject 对窗口外内容硬裁剪）——行内高公式上下沿不再被削。

### 导出链全面审查（4×P1 + 7×P2，全部修复）

**P1（导出产物内容丢失/错位）：**

- **LaTeX 闪卡语法泄漏**：`buildTexProcessor` 漏注册 remarkFlash——编辑器
  序列化回 `:::flash … ::>` 原文，`.tex` 里标记字面漏进正文、卡内 setext
  陷阱（`问题？\n---` 成 H2），`case "flashcard"` 降级分支成死代码。补注册
  （与静态管线同源）；
- **LaTeX 图片属性段泄漏**：`{#fig:id}` 自成一段时被 figure 环境消费为
  `\label`，但主循环不跳过该段——转义残文本 `\{\#fig:exp\}` 漏进正文。补
  对称跳过（判定与 figureBlock 消费条件逐项对称）；
- **嵌套闪卡内容重复**（HTML/PDF/PNG/DOCX 四路径共用）：单趟遍历在内卡
  上重入——内卡二次降级、外卡后半内容重复输出且残留孤立 `</div>`。改多
  趟归一（每趟处理互不嵌套的最外层，深度上限 10）；
- **LaTeX 空文献表吞 References 标题**：无可解析引用时 theBibliography 返
  回空串，用户手写的标题整块从产物消失。空表回退输出标题本身。

**P2：**

- LaTeX 标题内行内代码禁 `\verb`（移动参数，XeLaTeX+hyperref 编译失败）→
  恒走 `\texttt` 转义；
- LaTeX 代码块含字面 `\end{verbatim}` 时拆段发射（`verbatim*` 会显空格，
  不用），终止符经 `\verb` 桥接；
- LaTeX `\href` 的 URL 参数改专用转义（`~` 此前被文本宏转义损坏链接、空
  格/反斜杠百分号编码、`%`/`#` 转义）；
- LaTeX 图文混排段的行内图从 `height=1em` 改宽度约束（截图不再被压到字
  号高度不可读）；thebibliography 排序改用用户文献样式（与 HTML 导出同源）；
- **引用表替换区间与静态渲染对齐**：References 标题 → 下一同级/更高级标
  题之间的旧内容整体由生成表替换（此前只替换紧邻列表，「生成表 + 手写
  内容」重复并列）；
- PNG 管线背景兜底修复：computed 透明串 `rgba(0,0,0,0)` 是真值，旧 `||`
  兜底永不命中——透明/解析失败一律退白底；
- 代码高亮实体解码改单趟正则（多趟逐名替换时 `&#38;lt;` 双重解码）；
- **导出取消不再谎报「导出完成」**：五格式分支检查 pickSaveFile 取消态，
  改报「已取消导出」；LaTeX 未解析引用键告警从 console 提升到 UI 弹窗。

### 验证

- 单测 +23（exportInk 16 + exportLatex 6 + 闪卡嵌套 1），全量 1483/1483 绿
  （基线 1460）；tsc / eslint 0 错误（7 个 warning 全部为既有）；`npm run
  build` 通过；
- 真浏览器复验（Edge headless + CDP，`perf/mathclip/run.mjs`）：版心归一
  680=680（缩放 2 处）、4 公式块全部原子化、5 公式墨迹全部被补丁真实覆盖；
  E2E 跑通完整 PDF 管线出页图，像素级验收（公式笔画无削、无页缘切越、无
  重叠/缺失）；
- 期间单测抓住两个实现 bug 并修正：补丁坐标基准（视口坐标未换算 content
  相对即钳制——工厂 content 视口原点非 0 时补丁整体偏移）、行内补丁自身
  匹配缺失。

### 版本

- 三处版本号同步 5.3.4（package.json / tauri.conf.json / Cargo.toml +
  Cargo.lock）。


## 5.3.3（2026-11-12）：弹层样式收口 + 光晕/渐变令牌

### 弹层样式收口（ExternalLinkDialog / SyncScopeDialog）

- **分段按钮类名补 `seg-btn`**：两个对话框内 `.seg` 分段按钮此前只挂 `active`
  （无 `seg-btn` 基线类），选中态之外完全裸奔；全部对齐全局 `.seg-btn` 范式。
- **`sync-scope-body` / `wsfile-body` 补自身内边距**：两容器直接挂在
  `.modal-card`（无自身 padding）下，此前漏给 18px——提示/标签/分段按钮
  全部贴死卡片边缘被裁。统一 `padding: 16px 18px`。
- **弹层内裸 `.hint` 补样式**：不在 `.field-control` 上下文的 hint 此前完全
  无样式（正文字号深色渲染，与标签挤成一坨），对齐 `.field-control .hint`
  的小字弱化（`--font-size-xs` + `--fg-muted`）。

### 光晕/渐变令牌（光影质感增强）

- **新令牌 `--glow-strong` / `--glow-soft` / `--grad-accent`**：全部由
  `--accent` 经 `color-mix` 派生——主题换 accent 自动换光晕/渐变，亮色主题
  零逐主题定义；暗色主题（dark / claude-dark / ios-dark）在主题文件尾覆盖
  为更透档（暗底上彩色光晕更醒目）。
- **三类挂光**：主按钮族（`.btn-solid/.btn-primary/.sb-primary/.ai-send` 等
  10 个选择器）accent 纵向渐变 + 顶部内高光 + hover 外晕绽开；`background-
  image` 叠加纯色底之上，不支持 `color-mix` 的内核整条 var() 求值失败回落
  纯色，形态独立成立。
- **纪律**：光晕遵守全库「box-shadow 不参与 transition」——静态换档，颜色
  过渡仍由既有规则承担，本区不声明 transition。

### 版本

- 三处版本号同步 5.3.3（package.json / tauri.conf.json / Cargo.toml +
  Cargo.lock）；门禁 tsc / eslint 0 错误 / vitest 1460 全绿。


## 5.3.2（2026-11-11）：全面安全审查修复 + 保存链路数据丢失收口 + UI 动效/光影打磨

### 安全（双路审查：Rust 后端 + 前端核心，P0/P1 全修）

**Rust（威胁模型 = 渲染进程被攻破，对齐项目 Q9/S3 纪律）：**

- **P0 `ai_embed` 补端点校验**：embeddings 请求此前不经 `validate_ai_endpoint`
  ——被攻破的 webview 可把 API Key 经明文 http 发往任意主机（含内网元数据
  服务）。与 `ai_chat` 的 send_request 防线对齐：校验失败请求不发出、密钥
  不附带。
- **P0 `s3_upload_file` / `s3_download_file` 接入 Q9 路径圈禁**：此前只查
  空串——攻击者桶凭证 + `invoke` 即可外传任意本地文件（凭据/浏览器
  profile），或任意路径写入（启动目录持久化）。两命令加 `AppHandle` +
  `ensure_fs_path_confined`（提升为 pub(crate)）；合法路径（工作区 +
  appData 暂存区）本就在授权面内，功能零变化。
- **P1 共享 reqwest client 逐跳重定向防线**：首跳校验后 302 跳内网可绕过
  `validate_image_url`/`validate_ai_endpoint`（重定向后字节回传 = 内网读取
  原语）。client 层 redirect policy：内网/环回/链路本地逐跳拒绝、https→http
  降级拒绝（防同主机降级后 Authorization 裸奔）、跳数上限 3。
- **P1 `grant_fs_scope` 拒绝文件系统根/盘符根**：`invoke("grant_fs_scope",
  ["C:/"])` 此前即整盘递归授权。新增纯函数 `is_fs_root_grant` + 单测。
- **P1 `fs:allow-remove` 收窄至 `$APPDATA/**`**：`$DOCUMENT` 永久删除原语
  从 capability 移除（工作区删除统一走后端圈禁的 trash_file，可恢复）；
  print 清理与 sync manifest tmp 清理不受影响。
- **P1 `local_files_equal` 双端圈禁**（任意文件等值 oracle 收口）；
  `local_copy_file` 阻塞 IO 包 spawn_blocking（对齐同文件先例）。
- **P2**：S3 下载 tmp 改随机后缀（pid+序列，并发同目标互不踩）+ rename 失败
  走 copy 兜底（旧实现 remove 成功后 rename 再失败 = 新旧皆失）；`CredReadW`
  空 blob null 指针 UB 提前返回；CSP 补 `base-uri/form-action/object-src
  'none'`（tauri.conf.json + index.html 双镜像 + `tauriCspConfig.test.ts` 钉）。

**前端（保存链路数据丢失收口）：**

- **P0 `writeOnly` 返回值五处调用点全部核实**：false = 未落盘（保存防护
  跳过/确认拒绝）此前被当成功——App.tsx 五处（activateTab×2/closeTab/
  moveToNewWindow/flushDirtyTabs）分别处理：切标签保脏快照、关标签走确认
  框、迁移保脏、关窗置 savedFailed 兜底。Editor.tsx 既有正确范式铺开。
- **P0 activateTab 写盘窗口击键丢失**：await 链（prewriteCheck + 大文档
  prepareDoc 数百 ms）期间的新击键不在提交快照、又被新标签覆写——写盘后
  以实时缓冲区重算标签快照（settleAfterWrite 已在 useFile 侧保脏，本次补
  齐快照侧）。
- **P1 同步引擎**：冲突分支（远端胜 rename+覆盖 / 内容相同下载 / 单侧收编）
  补 doDownload 同款 D4/D5 脏文件守卫——比对窗口内保存的本地版本不再被
  无提示挤进副本；**D1 批量删除保险前移到任何副作用之前**（旧位置在 6d，
  冲突/上传已执行而清单回滚，下轮重放会凭空多出冲突副本）。
- **P1 `agentChatStream` 监听注册竞态**：E3 范式重写（先 await 全部 listen
  再 invoke）——tool_calls 丢失会让 Agent 循环误判无工具调用提前收尾。
- **P1 `file_save` 谎报已保存**：save 返回 false（另存取消/拒绝覆盖）时
  收回「已保存」提示且不推进索引/云同步（未落盘内容不再被当已保存状态）。
- **P2**：useFileWatcher 回写判别由采样哈希改全量比较（采样点之间且等长的
  外部修改不再被误判为自己的回写）；导出消毒补 SMIL 动画标签
  （animate/set 系——`values` 属性可把 href 动画成 javascript:）、
  `formaction`、`data:text/html`；markMissingImages 标签过 escapeHtml
  （文件名可含 HTML 的注入面）。

### UI：动效 Q 弹化 + 光影质感（三档动效/玻璃体系全量收编）

- **`--scrim` 主题化**（模态遮罩）：固定 `rgba(0,0,0,0.35)` 在暗色画布上
  亮度差不足（ios-dark 纯黑近乎失效）。六主题调参：dark 0.55 / ios-dark
  0.6 / claude 暖棕 / sepia 暖纸 / ios 轻遮罩 0.25。CDP 实测 claude 主题
  解析为 `rgba(45,35,25,0.45)`。
- **两个裸奔对话框收编**：HtmlToMdDialog、ExportProgressDialog 此前零动效
  + 层级/遮罩/圆角硬编码——进退场吃 modal-bg-in/modal-card-in 同款曲线，
  z 档/遮罩归位 `--z-modal`/`--scrim`，玻璃层（glass-thick + tint-modal +
  elev-4 + blur 蒙层 + squircle + lively spring 入场）全部编入 material.css
  四个分组；导出进度条 width 过渡改 `scaleX`（transform-origin left，不再
  触 layout）。
- **弹层退场族**（此前「入场 120ms、退场 0ms」半成品）：新增
  `useExitGhost` 快照钩子（useDelayedUnmount 的值快照版），右键菜单壳
  （FileTree/RecentList/TabsBar/Editor 块菜单四个调用点）、菜单栏下拉
  （内部 closingIdx 快照）、选区工具栏（自持 visible）全部接 140ms
  `.closing` 退场（menu-pop-out/sel-out 镜像入场曲线，transform-origin 沿
  锚点收回）；退场期背板与菜单禁指针——残影绝不拦截下层点击，Esc 不再被
  残影吃掉。遗留：批注弹层（anno-popover）退场需连带 ghost 化 active 派生
  态，收益/复杂度比低，暂缓。
- **闪卡翻面 Q 弹化**：display 硬切换 → max-height 展开（field-collapse
  同款，ease-sheet 340ms）+ 卡片 spring 弹跳（scale 0.985 → 3D 后仰
  rotateX(2.4°) 过冲 → 回正，lively 弹性曲线 360ms）。
- **标签栏**：激活指示条从中心弹性生长（scaleX 0.25→1 + spring，切标签
  旧条消失新条 pop 定住）；脏点 ↔ × 由 display 硬切改 opacity/scale 交叉
  淡化（圆点弹入 tab-dot-in，hover 双向弹性过渡）。
- **文件树**：子树展开 = group ul 整体挂载——容器级单动画淡入下移
  （ft-group-in，lively 档 spring 轻过冲；每次展开一次动画，避免数百 li
  各自入场）；ft-notice 通知条补淡入下滑（此前全项目最静止的元素）。
- **PrintDialog 令牌化**：内嵌 CSS 孤岛 ~20 处硬编码色收编主题令牌
  （card-bg/fg/fg-muted/border/hover/accent/danger/success/bg/shadow/
  scrim，全部带浅色 fallback）；纸面恒白（打印预览语义不随主题变暗），
  桌台底走 --bg——暗色主题下 chrome 面板/输入框/按钮全部正确染色。

### 验证

- 门禁全绿：tsc / vitest 1460（+1 CSP 钉）/ eslint 0 error / cargo test 36
  + clippy / vite build。
- UI 动效状态机 CDP 实测（perf/tmp-ui-assert.mjs，dev 实例 + claude 主题）：
  --scrim 主题解析 ✓、下拉 .closing 60ms 仍在播 menu-pop-out + 禁指针 ✓、
  退场播完卸载 ✓、模态遮罩 scrim + blur(8px) ✓、七个新 keyframes 编译进
  运行时 ✓；截图产物 perf/results/ui-smoke/*.png。
- ESLint 7 error 清零（含 engine.ts 控制字符正则的刻意豁免注释）。


## 5.3.1（2026-11-10）：外部关联按文件夹配置 + 同步范围 UI 优化 + 公式首滚修复 + remoteDir 多段子路径

### 外部关联：文件状态内外同步按文件夹配置（2026-11-07，v5.3.x）

「工作区与外部（磁盘/其他程序）的文件状态同步」此前三块行为全部无配置：
打开文件的外部修改重载（useFileWatcher）、全库索引增量（vaultIndex 递归监听）、
文件树刷新（**完全不监听磁盘**，仅手动 ↻）。本轮统一为**每个文件夹可单独配
置的「外部关联」开关 + 生效文件类型**（`Settings.externalLinkOptions:
Record<根, RootLinkOptions{ enabled?, fileTypes?, folders?: Record<相对目录,
FolderLinkRule{ enabled?, fileTypes? }> }>`），**子文件夹缺省继承父级、显式
设置就近覆盖**（父断开后子文件夹可单独恢复；文件夹级显式 `true` 与全选四类
是覆盖语义，归一层保留——与根级/ workspaceOptions 的「等价默认剔键」不同）。

- **消费方三处（同一份解析 `lib/externalLink.ts`）**：① 文件树自动刷新
  （新 hook `useTreeWatcher`：每根递归 `fs.watch` → `shouldReactToChange`
  过滤 → 400ms 防抖 → `refreshAll`——补齐缺失能力，默认行为唯一新增项）；
  ② vaultIndex 增量闸门（`setLinkFilter`：断开的文件夹不触发增量重扫；
  **只闸增量**——全量 rebuild 与 noteSaved 不过滤，QuickSwitcher 的发现性
  不受损）；③ 打开文件订阅门（`shouldWatch`：断开/类型外不订阅重载）。
  事件分类：四类笔记扩展名按生效类型过滤；无扩展名视为目录（结构性变化恒
  反应）；`.` 隐藏项与其余扩展名（.png 等）恒忽略。
- **保存防护（关重载后必须兜底）**：断开文件夹中打开的文件失去 watcher
  保护，`useFile` 写盘前做内容级比对（磁盘 vs 基线内容；基线 = 磁盘装载点/
  自身写盘成功/外部重载，脏标签快照恢复 fail-open 并自愈）——外部已改即
  冲突：自动保存/后台流程静默跳过 + 状态栏提示「Ctrl+S 可确认覆盖」，手动
  保存弹确认框后可覆盖。关联文件夹的文件零变化（watcher 即保护）。
- **入口**：文件树目录右键「断开/恢复外部关联」（快捷开关，label 随有效态）
  +「外部关联设置…」（`ExternalLinkDialog`：根开关/根类型/懒加载目录树三态
  + 选中文件夹规则详情，继承父级/关联/断开 × 继承/全部/自定义；无确认页——
  断开无破坏性后果）；设置 → 工作区 每根行「关联…」（随「应用」落盘）。
  监听无 watch 能力的平台静默跳过（回到手动刷新），失败软降级 sysEmit。
  归一 `normalizeExternalLinkOptions`（文件夹键复用 `sanitizeSyncRelPath`，
  容量上限 512 条/根）。锚点：`externalLink.test.ts`（级联/反应判定/切换
  往返）、`useTreeWatcher.test.tsx`、`useFile.saveGuard.test.ts`、
  `useFileWatcher.test.tsx`、`ExternalLinkDialog.test.tsx`、`FileTree.test.tsx`
  （右键菜单）、`SettingsModal.test.tsx`、`vaultIndex.test.ts`（闸门）。

### 同步范围规则界面 UI 优化（2026-11-10）

同步范围对话框（设置 → 云同步 → 每根「范围…」）信息密度优化：① 顶部新增
**状态摘要条**（accent 淡底胶囊，`aria-live`）——当前草稿一眼可读：「默认类型
（md / html / pdf / docx） · 排除 2 个文件夹 · 1 条规则」/「自定义类型 N 项
（png, csv…）」/「已停用——下方配置不参与同步」；② 根开关停用时下方三个配置
区整组**置灰且不可交互**（`.sync-scope-rest.disabled`：本轮本就不生效，编辑
是无效功）；③ 相邻区块细分隔线、卡片 560→600px 略加宽（外部关联对话框同款
体系跟随受益）。设置 → 云同步 每根行新增**范围摘要**（「默认全同步」/「自定义
类型 N 项 · 排除 M 个文件夹」/「已停用」，`rootSyncSummary`）——不开对话框
也能看到覆盖状态；超长省略、title 全文。

### 云同步 remoteDir 支持多段子路径配对（v5.3.1）

`resolveRemoteDir` 此前拒内部 `/`，设备目录只能配对到「同名根/专属根」——
专属根关闭即静默分叉（两端键空间不相交）。现允许多段子路径（如「笔记/cmc」）
直接配对桌面主工作区内的子目录键空间；段级消毒（逐段拒空/./..，整体回退
fallback）保证绝不产生穿越。

### 公式块「首次滑到必闪刷」输入全类型收口（R13）——滚动条拖拽 / 键盘滚动 / 跳转落点 / 开档首滚全剖面预挂载

症状口：用户终检（2026-11-08）「第一次滑动到公式块时肯定公式块刷新」「不够无感」「要求
提前刷新渲染好」。开发报告：`docs/large-doc-first-scroll-formula-flash-report.md`（归因
实锤链 → 改动清单 → 门禁表 → 遗留）；探针 `perf/tmp-r13/probe-inputs.mjs` + 测量产物
`perf/results/r13-inputs-*.json` ×4。

### 根因（阶段 0 输入臂矩阵实锤，非猜测）

R10–R12 只修了 wheel/touch 驱动剖面——`blockPreMount` 的 sweep 只由 wheel/touchmove 唤醒，
而**滚动条拖拽、PgDn/End/方向键、目录/查找/恢复等程序化滚动完全不产生这两类事件**：
冷块只能走 IO 原路径（cv 档布局延迟派发），挂载完成落进视口 = 占位→成品换装可见。
基线探针（解题技巧档 24 块级公式）：滚动条拖拽剖面 2/3（上/下拖）、真实滚动条 1、
PgDn 4、End 落点 2 可见，五臂 premount sweeps 全 0；快滚（900px×12）另有 perFrame=1
限速追不上的残差 1。与「第一次滑动到公式块肯定刷新」完全吻合——大文档日常翻页用的
恰是滚动条和键盘。

### 修复（主线 = 用户拍板方向「提前渲染好」）

- **驱动源扩展**（`blockPreMount.ts`）：window capture scroll 监听（只认宿主滚动体），
  scrollTop 差分推方向/步进——一切输入类型统一进预测带路径；自写 premount-comp 补偿登记
  期望值抑制（不污染方向）；enable 时种子差分基线 + 无基线首事件防御（开档/恢复首写直达
  跳落点路径）；平滑大纲跳转以增量事件沿途逐帧预挂。行内侧 `lazyInlineMath.ts` 同款盲区
  同修（scroll 驱动预测扫描 + 大位移同步直绘带；**绝不 mark()**——程序化补偿写不能被误判
  成"用户在滚动"，R1b ready 23→10 回落教训）。
- **跳落点例外（「打开即渲染」口径）**：单次 |ΔscrollTop| ≥ max(480, 半视口) 判为跳转
  （PgDn/End/瞬时目录跳转/恢复梯子首写），rAF 内把落点视口内冷块当帧挂完——scroll 事件在
  rendering update 的 run-scroll-steps 派发、rAF 批在 paint 前执行，**首帧即成品**；视口内
  挂载不做高度补偿（生长只推下方内容）；恢复梯子在飞（data-smooth-jump）时上方冷块让位。
- **无输入闲置兜底**：武装后常驻 idle 轮询（300ms 起指数退避至 2.5s），视口 ±800px 双侧带
  冷块按帧预算清零——开档/恢复后无输入窗口、AI 写入的新公式块都在用户第一滚之前挂完；
  带宽刻意 = IO rootMargin 保鲜窗（挂载块恒 intersecting 不被 teardown，**无挂拆 churn**），
  预挂 ≠ 永挂（teardown 15s 冻高回收照常）。
- **限速自适应**：perFrame=1 → 帧预算制（单帧累计挂载 ≥8ms 或 6 块即停，首块必挂），
  快滚簇一帧多挂追平。
- **档位门重审 + 防护**：武装位点从 cv 档放宽到一切 CodeMirror/Latex 特性激活档
  （`!isBigDoc`；降级档无 code-block 组件空转）；sv 模式（rich 面仅 hidden、实例常驻）与
  零矩形块双防护——隐藏子树 gBCR 全 0 会被带判定误收并 15s 挂拆循环。
- **ABAB 语义保留**：`__blockPreMountCfg={on:false}` 回 IO-only 旧行为（cfg-off 对照臂
  sweeps=0 实证）；stats 只增不破（scrollMarks / idleSweeps / idleMounted /
  landingRenders / landingMounted）。

### 验证（R10 口径 + paint 感知修正，全输入臂）

修复后 8 臂换装可见（真实口径）全 **0**（基线 2/3/1/4/2/0/1/1*；cfg-off 对照
2/3/1/1/**7**——fastWheel 关臂 7 vs 开臂 0 即限速修复净效果）；上拖臂 premount-comp 补偿
3/3 在位；p95 帧间隔 6.1–6.3ms 持平；R12 可比口径（wheel 臂）大位移帧 0。vitest 全量
1459 绿（blockPreMount 10→20 例、lazyInlineMath 41→44 例）+ tsc / eslint / build 绿。


## 5.3.0（2026-11-03）：打印笔记（PI2）——应用内打印全自研，四格式一入口，不经任何外部程序

任务书：`docs/prompt-print-notes.md`（PR 轮）+ 用户重设计指令（2026-11-03：
自己写组件、不调用外部功能）。开发报告：`docs/in-app-print-report.md`。

### 根因（为什么推翻 PR 轮的外部通道）

PR 轮打印经「临时 HTML/PDF + openExternal 交系统浏览器/PDF 阅读器」——体验
割裂（打印动作跳出应用、依赖 .html 文件关联、浏览器里再弹一次打印框），
且 docx/html 需要用户在外部程序里二次操作。用户拍板重做：**打印必须应用内
完成、组件自己写、不调用任何外部功能**。同时历史铁律继续成立且更强：webview
打印（wry#707 静默限制 + RC-4 超大 DOM 崩溃，`docs/export-overhaul-report.md`）
不复活——新方案根本不碰 webview 打印设施，`printIronRule.test.ts` 升级为
**全仓零 print 调用字面量**（连 PR 轮的「打印模板唯一例外」也一并退役）。

### 方案（自研四层）

- **Rust GDI 直打引擎（`src-tauri/src/printing.rs`，新）**：`list_printers`
  （EnumPrinters + 默认标记）/ `print_png_job`（后台线程：DocumentProperties
  DEVMODE 两步法协商纸张 → CreateDC → 逐页 PNG 解码 → StretchDIBits 等比
  居中到可打印区；HALFTONE 缩放；逐页按位图宽高比 ResetDC 切横竖向，支持
  混排 PDF）/ `print_job_cancel`（页边界生效）。进度经 `print-job-progress`
  事件回推；release panic=abort 下全路径零 panic（错误全走显式字符串）。
  依赖仅 windows-sys 两个 feature 扩展 + png crate（纯 Rust 解码器）；
- **PDF 管线横向（`exportPdfPipeline.ts` 小改）**：`orientation` 选项——
  横向版心宽高交换，单点注入（工厂版心/分页/组装器尺寸全部由此派生），
  导出路径不传该参数、行为零变化；
- **内容层（`lib/printJob.ts`，重构自 printNote.ts）**：四 kind 打印源单一
  事实源——md 走 `buildExportContext`（与导出同序）、docx 走 mammoth（副本
  纪律）、html 走**应用内重排版**（提取 body + 收集内联/本地 link 样式 +
  css url() 绝对化 + 本地图内联；远程样式表跳过并提示——保真度边界）、
  pdf 原文件零转码直打；`runPrintJob` 编排（job 目录逐页 PNG → invoke →
  事件等待 → 目录清理，先注册监听再启动零竞态）；`parsePageRange` 页码
  范围解析（中文逗号/分号容忍、去重排序、显式错误文案）；
- **自研对话框（`components/PrintDialog.tsx`，核心交付物）**：左侧打印机/
  份数/页码范围/纸张/方向/边距/打印质量（150/300 DPI），右侧 pdf.js 分页
  预览（可视渲染 + LRU 页缓存 + dpr 感知，借 PdfNoteView 惯用法）——
  **所见即所打**（打印页由同一 doc 光栅化）；参数改动防抖 500ms 重排（旧
  预览保留可见）；「保存 PDF…」直存当前预览；偏好记忆（`printPrefs` 新
  设置键：纸张/方向/边距/上次打印机，Word 同款）；无打印机降级为仅保存
  PDF；打印中页边界取消 + 双阶段进度（渲染/打印）。

### 从 PR 轮继承与退役

- 继承：`wrapStandaloneHtml` 共享骨架抽取（exporter）、tauri.conf.json 的
  shell.open 本地路径正则（HtmlNoteView 按钮仍用）、菜单/键位/视图按钮
  入口（`file_print` / Ctrl+Shift+P）、`cleanupOldPrintFiles` 48h 清理
  （升级为递归清理遗留 job 目录与旧件）；
- 退役：`lib/printNote.ts` 整体删除（浏览器/PDF 阅读器双通道、
  `wrapPrintHtml`/`injectPrintAssets`/自动打印脚本模板）；`printChannel`
  设置键删除（migrateSettings 幂等清除 + printPrefs 归一）；
  `PlatformCapabilities.print` 语义改为应用内打印（harmony 维持保守关——
  GDI 为 Windows 实装，鸿蒙打印 API 留待后续轮次）。

### 发布前加固轮（2026-11-04，全量审查 + 性能/动效迭代）

- **安全面**：移除 shell:allow-open 的 `$APPDATA/**` 死条目（plugin-shell
  2.3.5 的 open 只认 tauri.conf.json 正则，条目系 PR 轮遗留装饰）；正则
  本体保留——它修的是「用系统应用打开」本地文件的存量坏损。`print_png_job`
  增页路径域校验（仅 appDataDir/print/），命令面不成为把盘上任意文件送
  物理打印机的外泄通道；
- **bug 修复**：默认打印机标记失效（GetDefaultPrinterW 返回长度含 NUL）；
  打印↔重排防抖竞态（打印中 doc 被重排销毁→打印中途失败，三重修复）；
  CSS url() 背景图 file:/// 被 CSP 静默拦截（改 fs 读取 + base64 data:
  内联，与 <img> 同语义）；invoke 窗口期取消竞态补发；多窗口同秒作业目录
  碰撞（目录名并入 jobId）；HORZRES≤0 静默白页改显式失败；排版失败后改
  参数可重试（不再逼用户关掉重开）；
- **性能**：份数下沉 DEVMODE dmCopies（驱动接受则页循环单遍，同一 PNG 不
  再每份重复解码——300 DPI 多份大文档省分钟级纯 CPU；驱动不接受自动回退
  外循环并回写 dmCopies=1 防叠加复制）；
- **UI/动效**：对话框进出场动画（退场播完再卸载）、控件过渡 + focus-visible
  焦点环、预览 canvas 轻淡入、lively 档 sheet 曲线 + 侧栏字段级联；「无」
  档/reduced-motion 由全局 kill switch 压为瞬时。

### 二次加固轮（2026-11-06，三路并行代码审查：漏洞/竞态/泄漏 + 性能与动效迭代）

P0×1 / P1×5 / P2×15 全量修复；1343 → 1347 前端测试 + Rust 34 → 35 全绿。

- **P0 安全（任意代码执行通道封堵）**：`plugins.shell.open` 正则原允许任意
  盘符/UNC 路径——`open` 命令经 ShellExecuteExW 默认 verb，对 .exe/.bat 等
  等效「渲染进程可执行任意程序」（capability 的 url 白名单对 open 不生效，
  该正则是唯一闸门；plugin-shell 源码 scope.rs:207 核实）。收紧为外链
  （https?/mailto/tel）+ 白名单文档扩展名（`$` 锚定挡 `a.pdf.exe` 双扩展
  绕过，8.3 短名同被挡）；目录/无扩展名不放行——日志目录改走新专用命令
  `open_logs_dir`（commands.rs，后端解析路径，前端零输入面；devMode
  诊断面板改道）。正则语义用 Rust 测试钉死（lib.rs `shell_open_scope_tests`
  ——该正则运行时才编译，语法错误=启动 panic，cargo check 不覆盖）；
- **P1 路径遍历**：`print_png_job` 页路径校验只做分隔符归一+前缀比较，
  `print/../../x.png` 可绕过（把盘上任意 PNG 送物理打印机的外泄通道没闭合
  ——正是该校验的存在意义）。改词法规范化（消除 `./..` 段、越顶拒绝，
  commands.rs `is_log_path_confined` 同款威胁模型）后再前缀比较；
- **P1 打印错文档**：对话框开着时再按 Ctrl+Shift+P（穿透模态）只替换
  request prop——内容源 effect 依赖 `[]` 不响应，标题换成文档 B、实际打出
  文档 A（所见非所打，打印中触发时静默完成无从察觉）。`doPrint` 防重入
  （`printReqRef` 守卫 + 提示），关闭后自然解锁；
- **P1 pdfjs 泄漏**：改参数触发重排（新 AbortController）后立即关对话框——
  卸载 cleanup 只 abort 初始 ctrl（早已完成），在途重排跑完全程把新 pdfjs
  文档写回 `docTaskRef`，而 destroy 已执行过→worker 端悬挂到窗口销毁。
  cleanup 补 `layoutAbortRef.current?.abort()`（runLayout 内已有 abort→
  destroy 分支接手收尾）+ 清残留防抖定时器；
- **P1 密钥不可恢复丢失（既有缺陷）**：凭据库单槽位瞬时读取失败（凭据服务
  重启窗口）与「无值」不可区分→MARK 被清成空串→该会话任一次保存触发
  `secretDel`——AI/同步密钥静默永久丢失、零提示。双点修复：hydrate 读
  失败单独标记（保留 MARK 不清空 + sysEmit warn）；saveSettings 遇 MARK
  跳过 secretDel（值在库里只是没读出来，删=销毁）。回归锚点
  `store.secrets.test.ts`（故障会话→保存→库恢复→密钥完整水合）；
- **P1 UI 冻结**：`list_printers` 同步命令在主线程跑 EnumPrintersW（网络
  打印机/spooler 慢时整窗冻结秒级）——改 async + `spawn_blocking`；
- **P2 批量**：取消后终态事件永不到达（GDI 长阻塞/事件丢失）时前端永卡
  printing——settled 加 15s 超时按已取消收场；已取消作业即使先收到 done
  也不再报「已发送到打印队列」；份数/纸张非法值从静默钳制/丢弃改显式报错
  （对齐铁律 5）；锁中毒三处统一毒化取值（insert 被跳过=不可取消的幽灵
  作业）；job_id 注册表判重；PNG 解码加 512MB 像素上限（巨型分配是 abort、
  catch 不住，release panic=abort 整进程闪退）；偏好回写首挂跳过（打开
  对话框看一眼不再写盘+全窗口广播，lastPrinter 不被默认打印机静默覆盖）；
  CropBox 原点非零的外来 PDF 预览比例失真（view[2]-view[0]）；jobId 补随机
  段（多窗口同毫秒可撞：注册表串线/事件互收/目录互删）；「保存 PDF…」
  忙碌态防重复触发；`inlineCssUrls` 共享 g 正则改每次调用局部实例（循环内
  await 的 lastIndex 互踩雷）；打印临时件启动清理加 main 窗口门控（doc-*
  子窗口不再重复扫盘）；printPrefs 值域三处手写抽 `lib/pdfPaperValues.ts`
  零依赖模块单一事实源（store.ts 首屏路径引重模块的纪律不破）；
- **UI/动效/可达性**：对话框焦点圈禁（Tab 循环面板内 + 打开即聚焦首控件
  ——此前键盘可落到被遮住的背景 UI）；页卡入场动效（lively 档前三张
  25ms 级联）；对话框内提示条（矢量回退/远程样式跳过此前打进被模态遮住
  的底部状态栏=用户看不到）；「无」档/reduced-motion 全局 kill switch 继续
  覆盖；
- **测试**：PrintDialog 5→8 例（失败复位+显式报错 / 打印中取消传递与收场 /
  docx 源准备失败态）；store.secrets +1 例密钥丢失回归；Rust +1 例正则
  语义锚点。

### 锚点

- `printJob.test.ts`（19 例）：页范围解析 / html 提取各形态（大写标签、
  残缺文档、远程 link 计数）/ css url() data: 内联（含失败计数）/ 临时件
  命名 / 清理 / 作业编排（完整链含 jobId 目录前缀、failed 抛错且目录仍
  清理、渲染阶段 abort 不触 invoke）；
- `PrintDialog.test.tsx`（8 例）：ready 控件齐全 / 无打印机降级 / 自定义
  范围校验与打印传参+偏好回写 / pdf kind 参数禁用 / Esc 关闭 / 失败复位+
  显式报错 / 打印中取消传递与收场 / docx 源准备失败态；
- `printIronRule.test.ts`（升级）：全仓零 print 字面量 + printJob 零
  openExternal 引用；
- `defaults.test.ts`：printPrefs 键与默认值锚定；管线横向数学锚点；
- 首屏零增量：打印面只在 `PrintDialog-*.js`（18 kB）/ `printJob-*.js`
  独立 chunk，`print-job-progress`/`printdlg-` 标记在 index 等 chunk 零命中。

### 已知边界

- GDI 位图打印（150/300 DPI）：文字质量与矢量无肉眼差异；打印机队列状态
  不回查（完成口径 =「已发送到打印队列」）；
- html 笔记应用内重排版：页面宽度驱动布局会重排、远程样式表跳过（对话框
  明示）；需要原样时用「保存 PDF」外自行处理；
- 打印机未装所选纸张：驱动默认处理（缩放/提示），与 Word 同行为；取消在
  页边界生效（当前页输出完成后停止）。

### 云同步按工作区自定义范围（2026-11-06，每根过滤 + 云端副本清理）

设置 → 云同步 →「云端目录名与同步范围」每根新增「范围…」对话框
（`SyncScopeDialog.tsx`）：① 启用开关（停用根整根跳过，云端副本保留）；
② 同步文件类型「跟随默认 / 自定义」（替换式完整白名单，默认
md/html/pdf/docx 预置 chips + 自由追加）；③ 目录树勾选（懒加载
`fs.readDir`，仅目录、三态复选、`.` 目录恒不同步禁用态）；④ 高级排除
规则（含 `*` 叶子锚定通配 / 字面目录语义，`lib/sync/ignore.ts`
`isExcludedRelPath` 纯匹配器）。安全语义（`ignore.ts` 头注释）：每根配置
在本地扫描与远端 List **双侧一致**过滤——范围外远端对象对本端不可见、
永不误删；被排除的已跟踪条目走 `deleted|deleted → clearRecord` 自然清出
清单，云端副本保留为孤儿；范围配置**不**折进 `remoteFingerprint`（变更靠
矩阵收敛，避免全库首同步冲突副本风暴）。用户确认「同时删除云端副本」走
`pendingPurges` 持久化队列，引擎 purge 阶段执行（不受批量删除保险拦截，
范围内 key 跳过保护，失败留队列重试，成功经 `onPurged` 回调清除）。
锚点：`ignore.test.ts`（白名单参数化 + 排除匹配器）/ `engine.test.ts`
（custom 白名单双侧生效、clearRecord 零删除、purge 成功/失败/非法路径）/
`trigger.test.ts`（停用根零网络、队列执行与回调）/ `settingsNormalize.test.ts`
（rootOptions / pendingPurges 归一）。

### 按工作区选择文件树显示的笔记类型（2026-11-06，v5.3）

打开的工作区不必显示全部类型：每根可选 Markdown/HTML/PDF/Word 哪些出现在
文件树（`Settings.workspaceOptions: Record<根, { fileTypes?: NoteKind[] }>`，
替换式，缺省 = 全部）。三个入口：① 添加/替换工作区选完文件夹后弹一次
`WorkspaceFileDialog`（默认全选，确认才入工作区，取消 = 中止；全选不写键）；
② 设置 → 工作区 每根行「文件类型…」（随「应用」落盘）；③ 文件树根区头部
「类型」按钮（即时落盘）。管线：`tauriFs.resolveTreeExts`（类型子集 → 扩展
名并集；空/全选 → undefined 不过滤）→ `readDirLevel` 第三参 `allowed`
（目录恒保留；`collectMdPathsFromDisk` 删除收集不受影响）。**生效面仅文件
树**——全局搜索 / QuickSwitcher / RAG 索引行为不变（它们本就不含
pdf/docx）。FileTree 重载 effect 依赖 `fileTypesKey`（JSON 串，原始值防
无关重渲整树重读）；根匹配用既有 `rootOf`。a11y 修正：多控件分组 Field
（含按钮的「云端目录名与同步范围」「文件树显示的笔记类型」）从 `<label>`
改 `FieldGroup`（div）——label 隐式关联会把整段分组文本算进按钮的
accessible name。锚点：`tauriFs.test.ts`（resolveTreeExts + allowed 过滤）/
`WorkspaceFileDialog.test.tsx` / `SettingsModal.test.tsx`（每根行 + 全选删
键）/ `FileTree.test.tsx`（「类型」按钮）/ `settingsNormalize.test.ts`
（workspaceOptions 归一：白名单子集、空表/全选剔键）。

## 5.2.0（2026-11-01）：跨块选区高亮——一次选中文字 + 中间的代码块/公式块

### 根因

富文本档的代码块与公式块（公式块即 `code_block(language:"LaTeX")`，Crepe 把
`$$…$$` 归一承载）是嵌套的 CodeMirror 编辑面（`@milkdown/components`
code-block nodeview `stopEvent()` 全吞）。浏览器原生拖选无法把 DOM 选区伸进
嵌套 contenteditable——跨块拖选时块被「绕过」：PM 状态选区其实已完整覆盖块
（`getSelection` 的 `textBetween`、复制、批注锚点全走状态选区，内容本就不丢），
但浏览器只能在块外两侧画高亮，视觉上块像「没被选中」，一次拖选拿不到
「文字 + 中间块」的完整反馈。

### 修复

- `lib/blockSelectionHighlight.ts`：对「完全被选区覆盖」的 code_block /
  image / table / horizontal_rule 加 `Decoration.node` class
  `.mditor-block-selected`（paragraph/heading 等文本块浏览器原生可画，不
  叠加；部分覆盖不加——CM 内三击整选由 CM 自画）。装饰走 PM 官方通道上 DOM
  （`updateOuterDeco → patchOuterDeco` 只在现有 DOM 原地改类名，不重建
  nodeview、不重挂 CodeMirror）；状态选区零改动，复制/SelectionToolbar/
  AI 划选问答行为不变；
- 注册：`useMilkdown.ts` 全档无条件（big 档 code_block 回落纯 pre/code 原生
  可画，覆盖层由 CSS 在 `[data-big]` 下关闭避免双重高亮；image/table 在
  big 档仍是 nodeview，覆盖层保留）；
- 样式：`::after` 覆盖层而非背景色/内阴影（代码块、KaTeX 预览、表格单元格
  都有不透明子背景，只有覆盖层能盖在上面）+ 7 主题各配
  `--block-selection`（跟随各自 accent 色调）；
- 单测 `blockSelectionHighlight.test.ts`（10 例）：完全覆盖判定、容器嵌套
  下钻、collapsed/部分覆盖/NodeSelection 不命中、纯编辑事务装饰映射保持。

sv（源码）模式是单个 CodeMirror 文档，原生支持跨块选择，不涉及。

## 5.2.0（2026-11-01）：Word / 文字 PDF 原位编辑（DE 轮）——条件只读 + patch 模型 + 表格预处理配方

任务书：`docs/prompt-word-pdf-editing.md`（范围决策 2026-11-01 用户已确认）。
阶段 0 可行性闸门四项全 A：`docs/doc-note-edit-spike-report.md`。

### 阶段 0（spike 闸门，先行独立提交）

- **pdf-lib load→save 保真（A）**：外部生成器（Chromium + pdfcraft 增量链）/
  表单注释 / 53MB / 旋转裁剪四类夹具——文本层逐 item（transform ε=0.01pt）+
  注释 + 表单域全等，视觉 diff 零区域；增量历史折叠为全量重写（终态保留）；
- **坐标映射（A）**：pdfjs textContent transform 与 pdf-lib 用户空间**恒等**
  （/Rotate、CropBox 均不破坏 patch 层，dx/dy=0.000）；覆盖矩形几何（desc
  0.30 / asc 1.12 / 左右 1pt，视觉验收零残留）；底色定案 = 白 + 编辑时采样；
- **CJK 重绘（A，带强制前置条件）**：宽度两引擎 0 误差；收缩一发公式精确；
  **缺字形 + subset:true = fontkit 流回调异步 RangeError，try/catch 兜不住、
  杀宿主进程**——字形逐码点前置检查升格为进程安全红线；
- **Crepe 独立实例往返（A，带表格配方）**：mammoth HTML → turndown → Crepe
  幂等收敛（第二轮起逐字稳定）；表格往返死亡链（单元格 `<p>` → turndown 拒
  转 → 原始 HTML 表滞留 → Crepe 丢弃）由三步预处理断开（解包 p / 列数归一 /
  首行提升 th），**每次进入编辑面都要执行**（Crepe 自身序列化也包 p）。

### M1 条件只读底座

- `noteKind` 拆三判别：`isReadonlyTab`（语义更新为「md 管线隔离」，**含编辑
  态恒真**，全部管线隔离调用位一行不改）/ `isDocEditActive`（`TabItem.docEdit`）/
  `isViewOnlyTab`（dirty 圆点、关闭确认、Ctrl+S 分流的判定源）；
- `lib/docNoteEdit.ts` 状态机：`converting→editing→saving` 相位 + Word
  htmlBuffer / PDF patches（唯一事实源）+ baseMtime/baseSize 指纹（保存前
  外部修改校验，防覆盖他人改动）；
- 接线：TitleBar dirty 分流、closeTab 编辑确认（脏编辑显式丢弃）、Ctrl+S 经
  `saveDocEditTabRef` 分流（useMenuCommands）、导出在编辑态先提示退出、
  编辑态标签禁止移到新窗口（缓冲在本窗 JS 上下文）、关窗序列并入未保存编辑
  确认；能力位 `docNoteEdit`（tauri=true / harmony=false）。

### M2 Word 结构化编辑

- `convertDocxForEdit`（核心按字节入参）：mammoth 语义 HTML（图片 data URL
  内联全程不落盘）→ S10 消毒 → 表格三步预处理 → turndown → Crepe
  defaultValue；`flattenedSpans` 检测驱动「合并单元格平铺」UI 提示；
- `exporter.buildDocx(ctx)` 从 exportDocx 抽出（对外行为零变化，四格式导出
  零回归）；保存链 = Crepe getHTML → buildDocx（主题 CSS 复用 collectThemeCss）；
- `lib/docNoteSave.ts` 保存语义：**默认另存「原名 (编辑版)」**（Ctrl+S 零
  对话框，conflictFreeName 绝不覆盖，原件一字节不动）；**替换原件** = 显式
  按钮 + 强文案二次确认（明示「按 mditor 样式重新生成」）→ 原件 `trash_file`
  进回收站 → 新字节占原路径 → 缓存失效 + 指纹 rebase；
- DocxNoteView 编辑面：独立 Crepe 实例（懒加载，主编辑器/useMilkdown 零
  接触）；切走标签 getHTML 序列化进状态机（保态保 dirty），切回重水合；
  保真边界文案不静默；
- 端到端实证（headless Edge 真浏览器）：docx → mammoth → Crepe → buildDocx →
  再解析 8 项结构检查全真 + 产物 zip 结构断言全真（`perf/de-spike/
  m2-word-e2e.mjs`）。

### M3 文字 PDF 微编辑

- patch 模型：`PdfPatch { page, lineKey, origText, newText, bbox, baseline,
  fontSize, coverColor }`；命中层 = pdfjs 文本层行聚类（`piecesToEditLines`，
  旋转 run 过滤）→ canvas 上方透明命中框（用户空间→屏幕：viewBox 原点 + y
  翻转）→ 点击行内编辑（Enter 提交 / Esc 取消，打开时采样底色入 patch）；
  侧栏：修改清单（跳转 / 逐条撤销）；
- `applyPdfPatches`：**始终从原始字节重放**（幂等，绝不二次叠加）；加密
  load 直接抛错（禁 ignoreEncryption）；/Rotate≠0 整页拒绝（预览照常）；
  字形守护红线（fontkit 逐码点检查，未检查文本绝不进 drawText）；Noto
  subset 嵌入 + Inter 拉丁变体；覆盖矩形 spike② 几何 + 采样底色；收缩
  一发公式 + 0.55 下限；拒绝逐条列报（全拒抛错不产假成功）；
- node 全链单测：pdf-lib 造源 → pdfjs 行提取 → 应用（三类拒绝）→ 回读
  新文本落位原基线 dx/dy≈0（spike② 回归锚）。

### M4 转 MD 质量增强 + 收尾

- `rebuildPdfParagraphs`：字号聚类映射 ATX 标题（>1.7×→#、>1.4×→##、
  >1.15×→###；需独立成行——行距 > 1.2×中位 + 短行 + 非列表，软换行大字
  不误判）；项目符号 → `- `、数字/字母编号 → `N. `（保留原编号，软换行
  并入列表项）；
- docx 转 MD：合并单元格平铺检测 → 结果提示明示（spike④ 保真清单落文案）。

### 验证

- vitest 1302 用例全绿（阶段 0 起 +45：noteKind 拆分 8 / 状态机 10 / 表格
  预处理 + 保存语义 12 / PDF 微编辑 12 / 转换质量 3 等）；tsc / eslint /
  `npm run build` 全绿；
- 桌面手测清单（任务书 §五）与 harmony 冒烟待执行（门控关闭、编辑入口
  不可见）。


## 未发布：多格式笔记支持（MF 轮）——PDF / Word 只读预览 + 转 Markdown + 纳入云同步

任务书：`docs/multiformat-note-support-task.md`（范围决策 2026-10-31 用户已确认）。
架构完全复制 HN 轮母版（htmlNote + HtmlNoteView），只读语义铁律原样继承。

### 架构底座

- `TabItem.kind` 扩 `"pdf" | "docx"`（只读视图对象：dirty 恒 false、content 恒
  空，不进编辑器/useFile/docCache/批注/双链/RAG 全套）；
- 新建 `lib/docNote.ts`：扩展名判别 / tab 构造（`pdf-`/`docx-` 前缀 key）纯函数
  面（`.doc` 老格式明确不支持——不进树/对话框/白名单）+ 字节单条缓存
  （pdfjs 渲染与转 MD 共用同一份字节）+ 转 MD 管线（见下）；副作用面全部
  收在 docNote（模块纪律同 htmlNote）；
- 新建 `lib/noteKind.ts` `isReadonlyTab`：全仓只读判别收敛（App.tsx 12 处 +
  TabsBar 2 处 `isHtmlTab` 只读判定位全量替换——漏写一处 = 只读标签误进
  编辑器/自动保存的事故面归零）；图标分发等需区分具体格式的消费点仍用
  htmlNote/docNote 具体判别；
- 能力门控 `pdfNoteView` / `docxNoteView`（tauri=true；harmony=false——大文件
  base64 桥内存 + worker 性能未真机验证，降级卡片「用系统应用打开」，
  不假成功；文件树照常显示）。

### PDF 查看器（`PdfNoteView`，pdfjs-dist@6.4.299 锁版）

- 字节经 fs.readFile 二进制通道直读（不走 asset URL）；pdfjs 库 + worker
  全部懒加载（`lib/pdfjsLazy.ts` 单例），worker 经 Vite `?url` 产物以 module
  worker 注入，CSP 双镜像（tauri.conf.json + index.html meta）放行
  `worker-src 'self' blob:`（tauriCspConfig.test.ts 钉死）；
- 分页渲染：可视窗口 + 1.5 屏预渲染（滚动区间由累积偏移推导，零
  IntersectionObserver），canvas 页缓存 5 页 LRU（离屏归还/回借位图，滚回
  零重渲染），devicePixelRatio 上限 2（内存护栏）；缩放档位 50%–300% +
  适宽（跨页各自铺满，缩放/侧栏拖宽锚定当前页）；左侧大纲树（书签递归，
  dest 解析跳页）；页码吸底徽标 + 顶栏页码；重载按钮（字节缓存绕过）；
- 错误态：加密（PasswordException）/ 损坏（InvalidPDFException）/ 通用错误
  分文案，重试 + 系统应用打开；卸载/path 切换必 destroy（loadingTask）+
  取消进行中 RenderTask——反复开关无泄漏（对齐导出管线 AbortSignal 纪律）；
- 入口：文件树双击 / 拖入（= 打开预览非导入）/ CLI 与启动参数（Rust
  `MD_EXTS` 镜像扩 pdf/docx，`maybeOpen` 统一走 openNoteAny 按扩展名路由）。

### Word 查看器（`DocxNoteView`，docx-preview@0.4.1 锁版）

- docx-preview 离屏渲染 → 输出 HTML/CSS 过 `exportSanitize.ts` 消毒闸门
  （S10 红线）→ 完整 srcdoc 注入 `sandbox=""` 全限制沙箱 iframe（无脚本无
  同源；样式泄露与脚本执行双双不可能；图片 useBase64URL 内联）；
- 版式渲染失败自动降级 mammoth 语义 HTML（同样消毒），顶栏提示「版式预览
  不可用，已切换结构预览」。

### 一键「转为 Markdown 笔记」（视图顶栏 + 文件树右键）

- docx：mammoth → turndown（复用 htmlToMarkdown）；图片 data URL 拆出落
  `<md 同目录>/assets/`（对齐 imageManager 惯例），MD 内相对路径引用；
- pdf：pdfjs 逐页 getTextContent → 启发式段落重建（y 分行 + 行距聚类分段 +
  CJK 直连/西文补空格 + 列表起头识别，页间 `---`）；纯函数
  `rebuildPdfParagraphs` 可 vitest；**扫描版无文本层显式中止**
  （PdfNoTextLayerError → 提示建议 OCR，不产空壳 MD）；
- 落盘：源文件同目录 `原名.md`，冲突复用 HN 轮 `conflictFreeName`（绝不
  覆盖）；成功后 openPath 直接打开新笔记；
- UI 文案写明质量预期（「提取纯文本，排版/图片/公式丢失」）。

### 云同步白名单扩容（触碰 v5.1.2 冻结规则，最高风险项）

- `sync/ignore.ts` `SYNCABLE_EXTS`：`{md, html}` → `{md, html, pdf, docx}`
  （注释：v5.1.2 决策 → MF 轮修订，仍收死不可配）；其余同步代码零改动
  （传输字节透明）；50MB 上限维持（无分片，内存护栏）；
- engine.test.ts 白名单测试改锚：pdf/docx（含大写 .DOCX）上传断言 +
  「老规则遗留云端 pdf 无清单记录 → absent|new 下载回归（换机不丢）」新
  语义钉死 + 非白名单孤儿（pptx）保留语义迁移；
- **混跑矩阵**（双端锁步发版，仅「少同步」不误删）：老桌面×新鸿蒙——老端
  对 pdf/docx 不上传不删除（List 过滤侧无删除动作）→ 安全；新桌面×老鸿蒙
  同理反向安全。结论：混跑窗口期内新端文件暂不上云，无数据丢失路径。

### 验证

- 单测：docNote 17 例（判别/tab 构造/key/正则/段落重建/dataUrl）、noteKind
  3 例、PdfNoteView 降级态 4 例、CSP worker-src 钉 1 例、engine 白名单改锚；
  全量 1257 用例零回归；
- 构建：`npm run build`（pdfjs 436KB / worker 1.26MB / docx-preview 76KB /
  mammoth 均为独立懒 chunk，入口 chunk 仅含动态 import 引用——首屏库增量
  为零）+ `npm run build:harmony`（BUILD SUCCESSFUL，行为门控关闭）+
  `cargo check`；eslint/tsc --noEmit 全绿。
- 待手测（桌面 Windows）：50MB 大文件首屏/翻页、大纲跳转、加密损坏错误态、
  转全流程（含图片落盘）、minio 双假桶同步往返、鸿蒙包降级卡片冒烟。

## 未发布：PDF 导出直连光栅定案与性能收口（EX #8–#18，mexport 轮）

结题报告：`docs/export-perf-direct-raster-report.md`（2026-10-30）。大文档
多公式 PDF 导出正确性定案 + 三项有效优化：500 块全管线 74.4s→**24.0s
（3.1x）**，36 页哈希 i10→i18 全程一致，npm test 1204/1204 全绿。

### 正确性定案：direct 是对的，「参照」是错的

- 交接疑团「direct 路径哈希全变 + 累积垂直位移」实为**测量参照系错误**：
  modern-screenshot `domToCanvas` 的 iframe 克隆存在累积布局漂移（320 块
  fixture 文档末段偏移 ~400 CSS px、单调放大），i7 以前的全部哈希参照都
  建立在该漂移的渲染上；
- 证明工具 `perf/mexport-isolate8.mjs`（四方真值对比，可复用验收工具）：
  工厂 iframe 挪到屏上 `Page.captureScreenshot` 取真值做行墨带结构对比——
  direct（字体修复后）64/64 带全同、max 1 设备像素（mean 0.03）；ms 默认
  与管线配置均 0/64、max 809 px（配置无关）；
- 附带修复隐性缺陷：ms 位图漂移导致大文档公式补丁按工厂 rect 裁错区域、
  逐页错位。

### 修复的 bug

- **字体内联静默失效**（`inlineCssFontUrls`）：反解 URL 的正则未排除
  `(`，提取 key 带 `url(` 前缀与 resolved 裸 URL 永不相等 → 替换从未发生
  （实测 fontFaces 20 / dataUri 0），SVG-image 拦截外链字体 → 公式回退
  roman、布局发散；修法：replace 回调直接消费捕获组；
- **标记拼接路径 XML 转义缺口**（本轮引入、当轮修复）：CSS 编码缓存把
  raw CSS 拼进 XML 绕过 XMLSerializer 文本转义，`&`/`]]>` 拼出非法 XML →
  解码失败静默回退漂移的 ms 路径；缓存前过 `& < >` 文本转义。

### 有效优化（i10 → i18）

- #10 CSS 编码缓存：随机标记定位 + raw XML 头尾定位分段编码（serialize
  2.22→2.00s，主收益在 #12）；
- #13 woff2 独占内联（复审 P1）：@font-face src 多候选全量内联 = 载荷
  ~3 倍白背，收窄到仅 woff2（serialize 1.17→0.86s，总墙钟 25.9→24.0s）；
- #12 @font-face 按使用裁剪：`document.fonts` loaded 的 family|weight|style
  三元组并集过滤未用面（serialize 2.00→1.17s）；
- 计时归位：`raster.encodeWait` 子计时（并行 toBlob 编码器池吞吐等待 ~7s
  单列归因）。

### 失败尝试（已回退，教训入代码注释）

- #11a blob URL 替代 data URL：blob SVG 经 `<img>` 绘入画布即污染
  （toDataURL SecurityError）整管回退 raster（45.8s）；data: 才是同源干净
  资源；
- #11b 跨 chunk 预启动流水线：27.1s 更慢——SVG 解码与 toBlob 编码抢同一
  线程池，encodeWait 是编码器吞吐瓶颈而非主线程空闲。

### 验证与工具沉淀

- 单测新增 6 例（prune 三元组/引号族名/bold 归一/旧引擎全量保留、woff2
  独占内联 + woff/ttf 原样、内联失败抛出回退、html/body 选择器改写含
  `body>*`/`body .x` 形态）；`npm run build` ✅；
- 基准工具 `perf/mexport.mjs` 入库（经 CDP 驱动 `src/dev/exportBench.ts`
  暴露的 `window.__mexport`）；
- 证据链：`perf/results/mexport/i10~i18-*.json`（失败尝试 i11/i14/i15
  留档）+ `isodump8/` 真值四方对比图；页面 dump（i10/i17-pages-pages）为
  本地留档未入库；
- 遗留：raster 模式仍走 domToCanvas（ms 漂移同样影响大文档整页位图导出）；
  encodeWait（~7s）为下一个最大单块。

## 5.1.5（2026-11-01）：内置设计感字体 + 预览式字体选择器（FD 轮）

设置面板字体选项此前全是系统字体栈（未装同款字体即静默回退成默认字，
「设计感」不可靠），选择器是无预览、无分组的原生 `<select>`。本轮：

### 内置字体（OFL 开源授权，六款）

- **两条供字路线**（`FontPreset.bundled` 标记 + 选择器「内置」徽标）：
  - webfont npm 包（`main.tsx` import 切片 css，unicode-range 按需加载——
    未选中的字体零请求）：`lxgw-wenkai-lite-webfont`（霞鹜文楷 Lite）、
    `@fontsource/maple-mono`（Maple Mono）、`@fontsource/zcool-qingke-huangyou`
    （站酷黄油体）、`@fontsource/ma-shan-zheng`（马善政楷书）；
  - `src/styles/fonts.css` 手动注册 → `public/assets/fonts/`（与 PDF 导出
    共用资产目录，CSP `font-src 'self'` 已覆盖）：思源黑体（复用 PDF 导出
    已有的 NotoSansSC-Regular.otf，零新增体积）、得意黑
    （SmileySans-Oblique.ttf.woff2 单文件，无 npm webfont 包）；
- 各字体 OFL 授权文本随 `public/assets/fonts/*-OFL.txt` 入库；
- 选型说明：原计划的资源圆体（Resource Han Rounded）GitHub 直连/代理均
  不可达，替换为同属「圆润可爱」组的站酷庆科黄油体；得意黑经
  @fontpkg/smiley-sans 取得（官方 npm 包已 unpublish）。

### 预设扩充（正文 6→10、代码 5→7，`defaults.ts`）

- 升级 `wenkai` / `sans`：栈前置内置 family，从此真实生效；
- 新增正文：`mashanzheng` 马善政楷书、`kaiti` 系统楷体（零体积）、
  `smiley` 得意黑、`huangyou` 站酷黄油体；
- 新增代码：`maple` Maple Mono（内置）、`sarasa` 更纱黑体 Mono（系统栈）；
- `types.ts FontPreset` 新增可选 `group`（分组标题）/ `sample`（预览示例）/
  `bundled`（内置徽标）。

### 预览式字体选择器（`components/FontPresetPicker.tsx`，替代原生 select）

- 每行用该预设**自己的字体栈**渲染名称与示例——内置字体所见即所得；
- 分组展示（常用/手写楷体/美术标题/圆润可爱/书卷衬线；代码侧常用/特色
  等宽）、搜索过滤、当前选中 ✓、顶部保留「自定义」项；
- 零第三方依赖：绝对定位面板 + document mousedown / Esc 关闭；样式只用
  既有 design tokens（`global.css` 的 `.fpp-*` 段）；不得放回 Field 的
  `<label>` 里（label 点击转发会让面板开合抖动）——用同款 `.field` div
  结构，SettingsModal 注释钉死此约束；
- 触发按钮名称以当前预设自己的字体渲染，关闭状态也可见字体气质。

### 守卫与已知边界

- `lib/fontPresets.test.ts`：预设 id 唯一/默认值可回显、bundled 栈首
  family 必须在 fonts.css 或四个 webfont 包 css 中注册（防改名静默回退）、
  内置清单锚定；
- `SettingsModal.test.tsx` 字体耦合用例改写为选择器交互（开面板点预设→
  栈写入；手改栈→回「自定义」），新增面板分组/徽标/搜索用例；
- **修复（打包含此修复）**：选择器面板入场动画 `fpp-in` 原本带 opacity
  0→1——面板首开要同步拉取全部字体切片，主线程/合成器被打满时透明度
  动画可能冻结在中间帧，整块面板呈半透明、下层字段透出来（用户实截图
  「字体堆叠到一起」；冻结在 0 帧时面板整块不可见）。改为只动 transform
  的 4px 下滑入场：面板任何时刻完全不透明，动画冻结至多偏 4px。与
  global.css 动效速查表既有家规同源——涉及可见性的动画不做透明度中间态
  （「不只压时长，否则会有一帧可感的闪暗」）；
- 已知边界（与所有历史预设一致，非本轮范围）：PDF 矢量导出文本层
  （`exportVectorText.ts`）硬编码 Inter/NotoSansSC 映射，不随正文预设变化。

## 未发布：云同步进度环 + 同步方向/冲突策略模式（转圈动画退役）

### 状态栏指示器：整只云图标旋转 → 呼吸脉冲 + 环形进度环

- **问题**：syncing 态把 15px 云图标整体 CSS 旋转（`sb-sync-spin`）——观感
  差，且引擎早已逐文件广播的进度数据（phase/done/total/currentFile）UI 完全
  没用，用户只能看到「同步中…」黑洞。
- **改造**（`src/components/StatusBar.tsx` + `styles/global.css`）：云图标外
  包 17×17 SVG 进度环——transfer 阶段画 done/total 进度弧（stroke
  currentColor，随四态配色），finalize 满环一瞬；scan/list（无可量化进度）
  改为云图标透明度呼吸脉冲（1.6s ease-in-out，不旋转）；idle/error/offline
  完全静止。tooltip 首行显示阶段与计数（「正在传输 3/12：笔记/日记.md」），
  aria-label 同步 n/m；`html[data-motion="none"]` 下呼吸一并停用（无障碍
  对齐）。进度环组件内联于 StatusBar（唯一使用点）。

### 同步模式：方向 + 冲突策略 + 触发方式整合

- **同步方向** `syncDirection`（默认 bidirectional）：引擎 ops 计划层收窄
  （`applyDirection` 纯函数，动作矩阵本体不动）——仅上传（本地为准备份：
  远端改动忽略、本地删除传播云端、云端丢失自愈重传）；仅下载（云端为准：
  本地改动忽略、本地删除被云端拉回、云端删除不删本地——v5.1.2 铁律不破）。
  两种单向模式下冲突按本端/云端收编（仍走 resolveConflict，败者副本机制
  不变，双侧零丢失）；被忽略改动留 manifest 旧记录，切回双向按 changed 重
  算，无误删风暴；被忽略数量聚合进 summary.notes（状态栏 tooltip 可见）。
- **冲突策略** `conflictPolicy`（默认 newestWins = 既有新者胜）：localFirst /
  remoteFirst 显式指定胜者（`resolveConflictWinner`；显式胜者无需时钟不可信
  兜底），败者副本 `.冲突-时间戳` 在所有策略下保留。
- **触发方式整合**（纯 UI，存储格式零迁移）：「保存后自动同步」勾选 + 定时
  间隔（0=关）重组为单一「自动同步」select（仅手动 / 保存后 / 定时 / 保存
  后+定时），间隔输入仅含定时模式时显示；底层仍是 autoSync +
  autoSyncIntervalMin 正交字段，trigger 逻辑零改动，旧配置无损。
- **登记**：types.ts（SyncSettings 两新字段 + 枚举）、defaults.ts、
  settingsNormalize.ts（白名单归一，未知值回落默认）、SettingsModal 云同步
  分区（方向/策略两个 select + 触发方式重组，hint 写明删除语义边界）、
  trigger.ts（syncWorkspace 传 mode——设置每轮实时读取，改方向/策略即时生效，
  无需重建触发器）。
- **测试**：engine.test.ts 新增 applyDirection 映射表 7 例 + 仅上传/仅下载
  端到端 9 例 + 冲突策略 2 例；settingsNormalize 新增白名单归一 1 例。全量
  1232 绿（此前 1213，+19），tsc/eslint 干净。

## 未发布：鸿蒙文件树全树失联（join 剥前导斜杠）+ 桌面字面键源头收敛（StorePath::parse）

### 鸿蒙文件树「能看到文件名、打不开」：path-shim.join 剥掉前导斜杠

- **症状**：鸿蒙真机上同步下来的文件在文件树可见，点击打开必弹
  「打开失败： Error: 无法解析的虚拟路径: Docs/ws-1/00_冲刺总控.md」；
  子文件夹展开静默空白（readDirLevel exists 失败回空）。
- **根因**：`src/lib/path-shim.ts` 的 `join()` 对每个部分做
  `.replace(/^\/+/, "")`——首段 `/Docs/ws-1` 的前导斜杠被剥掉，树全部
  子路径变 `Docs/ws-1/...`；`UriMapper.resolve` 只认 `/Docs/`、`/AppData`
  前缀 → 解析必败。**Windows 桌面从未暴露**：首段 `E:\...` 盘符非斜杠，
  replace 不命中——跨平台路径原语的盲区。
- **修复**：修 join 原语本身——首段带根（`^([a-zA-Z]:\/|\/)`，POSIX `/`
  或盘符）保留根，后续部分前导斜杠仍剥（拼接语义不变）；Windows 桌面
  行为逐字节一致。一处修复覆盖 21 个引用方（树打开/新建/重命名/搜索/
  删除收集/reviewStore/ragIndex 等全部「基目录 + 子名」场景）。
- **真机复验**：原报错文件打开成功（8322 字，KaTeX 公式正常）、子文件夹
  展开列出子文件；vitest 新增 path-shim 9 例（根保留/相对/空段回归），
  全量 1213 绿。

### 桌面端字面键源头：s3.rs 五处 StorePath::from → parse

- **背景**：OSS 语义 = 收到 URL 路径解一层后匹配对象键。object_store
  0.13 `Path::from` 内部 percent-encode（`%E4...` 形态）→ PUT 落「字面
  键」（2026-10-23 事故源头，云端 2585 键已于 10-30 全量迁移明文）；
  `Path::parse` 原样保留明文 → 单层编码 URL → OSS 解一层得明文键，与
  鸿蒙端键空间一致。
- **修复**（`src-tauri/src/s3.rs`）：s3_get / s3_upload_file /
  s3_download_file / s3_delete / s3_head 五处统一 `StorePath::parse`，
  非法键报 SYNC-006；`PathPart::parse` 只拒 `.`/`..`/控制字符，% 字面段
  合法可寻址（List 还远端历史对象所需）。cargo test s3 新增 2 例键语义
  锁定（明文键原样往返 / 根斜杠剥离 / 空段与 `..` 拒绝），8/8 绿 +
  clippy 干净。
- **复发实锤与清理**：修复落地前旧二进制已再产 3 个字面键
  （`mditor/作文/`，用户保存作文笔记时重传），已按 COPY→明文键→size
  校验→DELETE 字面键 清理（migrated=3 failed=0），并以新二进制交付
  生产安装（`%LOCALAPPDATA%\Mditor`）阻断复发。

## 未发布：鸿蒙真机跳转失灵（WebView 吞平滑滚动）+ S3 空格键解码错位 + 浏览器预览兜底

### 鸿蒙真机大纲/批注/源码跳转失灵：WebView 吞掉平滑滚动三处收口

- **症状**：鸿蒙真机（IAB WebView）上点大纲条目页面不滚动，批注跳转同样
  失灵；桌面 WebView2 个别内核配置同病。
- **根因**：部分 WebView 内核配置会**整体吞掉** `scrollIntoView({behavior:
  "smooth"})`——调用发出但 `scrollTop` 纹丝不动，富文本路径的大纲/批注跳转
  等于失灵；sv 路径的 `scroller.scrollTo` CSSOM 平滑通道实测可用。
- **修复**（`src/App.tsx`）：
  - 大纲/批注跳转改「几何测量 + `host.scrollTo`」——落点 = 元素内容顶 −
    `scroll-margin-top`（从 CSS 动态读取，与 sticky 工具条预留保持单一真源），
    动画走 scrollTo 的 CSSOM 平滑通道（与 sv 路径同通道）；批注跳转保持
    center 对齐语义并加贴底钳制。
  - **引擎级兜底**：80ms 后仍无位移即补一次瞬时滚动（动画是锦上添花，落点
    是底线）；用 `setTimeout` 而非 rAF——rAF 在页面被视作不可见时整段停摆
    （IAB 面板后台实测），setTimeout 恒执行。
  - 大纲元素解析改**文本 + 出现次数优先、id 兜底**：attrs.id 链由多个盖章方
    次第生成（解析预盖 → sync 重盖 → toDOM 渲染），任一环与（防抖+deferred
    的）大纲快照分裂时 querySelector 落空或命中错误元素；文本是用户所见锚，
    永远与大纲一致（含内联标记的标题 textContent ≠ 大纲文本时再退 id）。
  - 跳转落点统一视口顶部（「点哪里、哪里到顶」的导航心智优先于打字机光标
    居中——打字机跟随只在真实输入时接管）。
- **sv 路径配套**（`src/lib/svCodeMirror.ts`）：`jumpToLine` 落点统一
  `"start"`（原打字机档走 center），平滑分支同样加 80ms 无位移瞬时兜底。
- 门禁：tsc 0 错 / lint 绿 / vitest 全量 1198（exportPdfAssembly 1 例负载
  抖动单跑恒绿，10-19 判据）；真机装机复验待设备连接。

### S3 键含空格解码错位：OSS `+` 形态空格不还原（List 可见、GET 404）

- **症状**：云端键含空格的对象在鸿蒙端列表可见、打开必 404（2026-10-24
  真机 7 例实锤）。
- **根因**：OSS `encoding-type=url` 把空格编码为 `+`（form 风格），
  `decodeURIComponent` 不还原 `+`——键错位成 `+` 字面。
- **修复**（`harmony/…/net/S3Bridge.ets`）：解码前统一 `+`→`%20`；桶内键
  空间为明文形态（对象键 = OSS 对单层编码路径解一层所得），一层解码即归位。

### 纯浏览器预览（npm run dev）白屏兜底

- 无 `__TAURI_INTERNALS__` 时 `getCurrentWindow()` 读取 internals **同步抛
  TypeError**（不是 reject）——静默失败兜底对它不成立，会打穿
  ErrorBoundary 白屏。`platform/tauri/app.ts` 加 no-op 窗口 stub（label 恒
  main、监听恒不触发、Unlisten 恒空函数）。

## 未发布（前批次）：大文档上滚冷块首挂闪刷/抽搐修复（R12）+ 鸿蒙云同步修复

### 大文档「上滚卡顿抽搐、下滚正常」修复：块级预挂载上滚侧收口（R12）

- **症状**：cv 档（懒渲染缓存态）大文档向上滚动时，公式/代码块首次滚入处
  卡顿抽搐（占位换装闪刷 + 内容跳动），向下滚动完全正常。
- **根因**（R11 拍板"上滚首挂不放开"的遗留）：`blockPreMount` 上滚安全门把
  从未挂载过的冷块一律跳过（实测 6000px 上滚 28 个候选被跳过、零预挂）——
  冷块只能走 IO 原路径，cv 档布局延迟派发使挂载完成落在视口内：实测 3/3 块
  换装闪刷全部可见，且首挂高度突变（占位 ~70px → 真实 ~138px）在视口内推挤
  内容（46~79px 视觉跳变），anchor-comp 两帧确认补偿迟到（24 次来回拉回）；
  下滚侧有 800px 预测带预挂、一切在视口外完成，故完全正常。
- **修复**（`src/lib/blockPreMount.ts` + `scrollDebug.ts`）：上滚冷块首挂放开，
  配 **premount-comp 同步高度差补偿**——挂载后微任务里读最终高度、当帧把
  `scrollTop` 补上新旧高度差（paint 前提交，视口内容视觉零位移；语言包缓存
  命中时补丁侧 reconfigure 亦在微任务完成，同窗抵消）；语言包首次加载的网络
  延迟期由 recheck 链（连续 6 帧重校验）兜底。三重防护（块顶坐标漂移 >2px /
  差值超 400px / 越滚动边界即弃）保证补偿不放大异常，残余交 anchor-comp。
- **验收**（同口径 AB，解题技巧档 750 公式/24 块级，6000px 慢滚）：上滚臂
  换装可见 3→**0**、首挂落入视口 3→**0**（4 块全部预挂视口外）、块级大位移帧
  4→**0**、补偿 4/4 零防护放弃；下滚臂与密度档（纯行内）零回归；±4~28px
  小位移帧为既有结构性水位（修复前后持平，与块级无关，报告 §① 记录在案）。
  tsc 0 错 / lint 绿 / vitest 全量 **1198/1198**（blockPreMount 单测 10→11 例）。
- 结题报告：`docs/large-doc-upscroll-coldblock-flicker-report.md`（归因链、
  探针口径与 6 份测量产物 `perf/results/r12-upscroll-*.json` 全留档）。

## 未发布（前批次）：鸿蒙云同步修复（下载链路断 + 跨端配对不可配）

### 鸿蒙端云同步「始终没作用」双根因修复

- **症状**：桌面端与鸿蒙端都配置了同一只桶（同步各自正常落清单），但内容从不互通；
  鸿蒙端从云端**下载任何文件都失败**（上传/列举正常）。
- **根因①（下载断链，鸿蒙）**：`FileManager` 的写类操作（`withWriteHandle`/`mkdir`/
  `rename`/`remove`）对 `file://docs/…` URI 直接 `openSync(uri, CREATE|TRUNC)`——真机
  实锤该组合对 docs 区**新建文件必败**（与 listFile 走 URI 报 ENOENT 同源的 URI 支持
  面问题）。上传读已存在文件不受影响，下载要创建新文件全挂：dev-events.log 抓到
  `sync:file-warn 下载失败：同步验证.md（Error: 写入失败 file://docs/…）`。
  修复（`harmony/…/io/FileManager.ets`）：写类操作统一转 `FileUri.path` 真实路径
  （与 `listTargetOf` 同构），URI 侧写前递归建父目录。
- **根因②（跨端配对不可配）**：两端键空间 = `前缀/工作区目录名/`，只有目录名一致才
  相交——桌面挂 `E:\笔记\cmc`（→ `mditor/cmc/`）、鸿蒙挂设备本地「C语言」
  （→ `mditor/C语言/`）时永不相交，且此前无任何 UI 可配。新增每工作区**云端目录名
  覆盖**（`sync.remoteDirs`，设置 → 云同步 → 云端目录名（跨端配对）），把一端改成
  与另一端一致即可配对；改名经远端指纹失配走首同步重算，零删除动作。
  （`types.ts` / `settingsNormalize.ts` / `App.tsx` / `SettingsModal.tsx`）
- **附带修复（鸿蒙）**：补注册 `local_copy_file` / `local_files_equal` 桥（此前未注册
  → UNSUPPORTED，冲突分支在鸿蒙必失败）；`FileManager` 新增 `copyFile`（字节直写）
  与 `filesEqual`（size 短路 + 256KB 分块比对）。
- **验收**：tsc 0 错、lint 绿、vitest 1193/1193（含 remoteDirs 归一新测）；鸿蒙
  ArkTS 编译通过 + 签名装机（修复包已部署真机，待解锁后 syncOnStart 首轮验证下载
  落地——云端 `mditor/C语言/同步验证.md` 为验证标记）。

## 5.1.4（2026-10-24）：矢量 PDF 渲染修复（RVF 追加轮）+ 编辑器图片裂图修复

### 编辑器图片显示修复：非工作区文档打开即整篇裂图

- **症状**：通过「最近文件 / 打开对话框 / 双击 / 拖放」打开**不在任何工作区内**的
  文档时，文中引用的本地图片（`assets/…`、`素材/…`、同目录文件）全部裂图；从
  文件树（工作区）打开的同一篇文档图片正常。实测用户文档
  「实验3.7、3.8 实验报告材料」（E:\笔记\电工电子\…，不在工作区）：最近文件
  打开 10/10 裂图，工作区文档（E:\research）16/16 正常。
- **根因**：`grant_fs_scope` 对单文件授权（`recursive=false`，最近文件/对话框/
  双击/拖放入口）只把 .md 文件本身加入 fs/asset 作用域——文档引用的图片全在
  **父目录**里，asset 协议逐一拒绝 → 全裂。附带一个竞态：`openPath` 的授权是
  fire-and-forget，图片请求可能抢在授权 IPC 落地前发出，且失败后 `<img>` 不自愈。
- **修复**（`src-tauri/src/commands.rs` + `src/App.tsx`）：
  ① `grant_fs_scope` 单文件授权的授权面改为**其父目录（递归）**（fs+asset 同
  步），语义对齐 Obsidian/Typora 与本应用 HTML 笔记标签已有的目录级授权
  （openHtmlNote）；盘符/POSIX 根下的文件保留单点授权不放大。授权目标推导抽
  成纯函数 `scope_targets`（含 3 个回归测试）。
  ② `openPath` 的授权改 `await`，消除图片请求与授权 IPC 的竞态。
- **验收**：修复后同一入口重开同一文档 10/10 图片加载（naturalWidth>0），视觉
  确认手绘电路图完整渲染；工作区路径回归 16/16 不回退；cargo test 32/32；
  vitest 1192/1192（空闲全量）。

### 矢量 PDF 渲染修复（RVF 追加轮）——中英混排导出乱码/缺字根治

- **症状**：5.1.3 导出的矢量文字 PDF，中英混排段落大面积缺字与叠字乱码（引用块、
  表格、粗体标题尤重），而复制粘贴的文字完整——文字层/ToUnicode 完好，纯属字形
  绘制损坏。实测用户文档 13 页中约 44% CJK 字形损坏。
- **根因 A（主犯）**：@pdf-lib/fontkit 1.1.1 `CFFSubset.subsetFontdict` 把每个字形
  映射到 `FDArray.length - 1`（最近一次新增 FD 的下标），而非该字形所属 FD 的下标。
  NotoSansSC 按字重分 18 个 FD（Dingbats/拉丁/汉字等），中英混排时 FD 频繁交替，
  交替后所有"回访"FD 的字形全部拿到错误 Private DICT（错误的局部子程序集与 bias），
  callsubr 越界/错位 → FreeType 画出乱字形或空白。纯 CJK 文档 FD 连续故不触发
  （此前轮次 fixture 未暴露）。
- **根因 B（从犯）**：同库 `CFFFont.fdForGlyph` FDSelect 二分查找用严格大于
  （`gid > ranges[mid+1].first`），恰好落在 range 起点的 gid 返回前一个 range 的
  FD（实测 1000 gid 中 26 个错分）。两缺陷叠加。
- **修复**：`patches/@pdf-lib+fontkit+1.1.1.patch` 增补两处（es/umd 双 bundle 同步）：
  ① FDSelect.fds 与 used-subrs 按源 FD 记桶；② fdForGlyph 改为"最后一个
  first ≤ gid 的 range"的正确二分。
- **验收**：fontTools 字节级校验——子集 589 字形 charstring 与原版逐字节一致，
  全部可执行且轮廓 op 数与原版一致（修复前 278/589 执行失败）；用户文档
  「AI替代教师-范文与讲解」重导出矢量 PDF 视觉与文字层完全正常，内嵌字体
  520 字形 0 执行失败（修复前约 44% 损坏）。子集体积 176KB→184KB（+4.4%，
  FDSelect 修复使更多子程序被正确保留）。
- 门禁：tsc 0 错 / eslint 绿（顺手清两笔历史欠账：spike-cdp.mjs WebSocket 全局
  声明、exportPdfAssembly embedFontMs 实际值回填）/ vitest 1192/1192。
- 复现与验收工具沉淀：`perf/rvf-subset-repro.mjs`（Node 子集复现）、
  `perf/rvf-subset-verify.py`（fontTools 字节级+执行体检）、
  `perf/rvf-round2-e2e.mjs`（CDP 双模式导出）；产物 `perf/results/rvf-subset/`、
  `perf/results/rvf-round2/`。

## 5.1.3（2026-10-24）：矢量 PDF 渲染修复（RVF 轮）——代码高亮 / Inter 真字体 / 线宽墨量校准

### 阶段 0：导出代码块语法高亮（F5，三出口同修）

- 根因修正：`getHTML()` 序列化的代码块是纯文本 `<pre data-language>`（编辑
  内 CodeMirror 动态高亮不进序列化），CSS 色板从未有元素可命中——新增
  `exportCodeHighlight`（rehype-highlight 同款 highlight.js common 语言集，
  懒加载、失败降级原样）在 `prepareExportHtml` / `buildPng` / `exportHtml`
  三出口统一补静态 token span。
- `exportProseCss` 注入 `EXPORT_HLJS_CSS` 显式色板（`.vditor-reset` 作用域
  `--tok-*` 变量 + VSCode Light+ 浅色兜底），HTML/PDF/PNG 工厂同源注入。
- 验收（perf/rvf-stage0.mjs + perf/rvf-measure.py）：代码区彩色像素
  vec 8409 / ras 8171（修复前双模式均为 0），双模式页数一致 4/4。

### 阶段 1：Inter 真字体变体内嵌（F1/F2/F3 主线）

- 选型修正：Inter Regular 为高分屏设计，12pt 渲染墨量仅 NotoSansSC 拉丁的
  43%（stem/em 0.088 vs 0.149），直接替换反使 F1 恶化——正文档取 **Inter
  Medium**（stem/em 0.107，渲染墨量 ≈Noto×1.38，对齐 Segoe UI 低 DPI 屏显）；
  粗体档 Inter-Bold（≈Noto 干宽）。四变体（Medium/Bold/MediumItalic/
  BoldItalic，Google Fonts 静态 TTF 切片，glyf 轮廓绕开 CFF 子集补丁区）+
  OFL 许可随资产。
- **@pdf-lib/fontkit 补丁（glyf 4 字节对齐）**：fontkit TTF 子集不按 TrueType
  规范对齐 glyf 条目，奇长度字形（Inter .notdef=211B）使后续字形落在奇
  offset，短 loca（÷2 截断）丢字节→字形损坏（FreeType 拒载/渲染空）。追加
  到 patches/@pdf-lib+fontkit+1.1.1.patch（与既有 offSize 补丁同机制）。
- 组装器按需嵌入：零使用字体不入册（空 CFF subset 在 save 编码挂死——
  纯拉丁页曾必触发回退；也省 8.3MB 主字体解码）。run 按逐字符变体分组：
  拉丁段切 Inter 真粗/斜体（2 Tr 合成退位，仅剩 CJK 粗体兜底 14 处）；
  影子层拉丁同用 Inter（双模式字形 bbox 一致，抽取分词差 103→3 处）；
  拉丁字符逐字锚定（位置取实测位）。
- 验收（perf/rvf-stage1.mjs + rvf-measure.py）：2 Tr 53→14；墨量比
  0.665-0.755 → 0.81-0.99；非空白抽取逐字一致；页数 4/4 一致；体积 +3.4%；
  Inter 子集 pymupdf/FreeType 渲染可载；全量 vitest 1192 绿。

### 阶段 2：线宽与墨量校准（F4 + F1 残差）

- 装饰线宽下限 0.43pt → **0.5pt**：dpr 1.75 下 Chromium 把 1px border 的
  computed 值 snap 成 0.5714px（1 物理像素）——采集到发丝线，矢量换算后
  0.43pt 在 100% 缩放偏淡（实测线深 14 vs 位图 18）。采集侧下限 0.67px
  （≈0.5pt），组装侧 pt 下限 0.3→0.5；粗于下限的线保持原宽。
- CJK 墨量补偿描边 **0.012em**（任务书上界）：换 Inter 后正文区墨量比仍
  0.81-0.88，CJK 段（NotoSansSC vs 编辑器微软雅黑）加同色细描边补偿——
  正文区墨量比 **0.862/0.993/0.848/0.922**（表格页贴线 0.848，目检无差）；
  4x 暗游程分布与位图版同构（无描边双环），裁片留档人工终检。拉丁段
  不补偿（Inter Medium 已对齐）。合成粗体维持 0.026em。

## 5.1.2（2026-10-23）：同步安全铁律——永不删除本地文件 + 键编码修复

**事故复盘（2026-10-23 上午）**：5.1.1 首装后首次同步，`E:\笔记\cmc` 328 个、
`E:\笔记\英语\作文` 24 个本地文件被移入同步回收站（`sync/trash/`，原件完好，
已全部恢复原位）。根因链：

1. object_store 0.13 的 `Path` 以**百分号编码**形态上传/返回对象键（中文键在
   桶内即 `%E4%B8%93…` 态），`to_s3_object` 未解码——前端拿解码路径比对，
   **所有中文名文件恒判「远端已删除」**。旧版（0.11 时代键不编码）安装包一直
   正常，故 9 月以来未暴露；research 根 9 月底被静默回收 17 个（8.8% 低于保险
   线）即同一错配的早期症状。
2. 错配触发 deleteLocal（远端删除传播到本地）→ 5.1.1 逃生门确认框被用户点击
   「删除」→ 批量本地文件进回收站。

**修复与产品决策（用户拍板的两条铁律）**：

- **同步永不删除/移动本地文件**：引擎彻底移除 `deleteLocal` 动作与
  `trashMove` IO——远端丢失一律**重新上传自愈**（本地是存在性的唯一事实源）。
  批量删除保险与确认框随之只约束**云端删除**（文案明示「仅删云端副本，本地
  文件不受影响」）。`SyncSummary.deletedLocal` 字段移除。
- **只同步笔记类型（.md / .html）**：PDF/图片等附件只留在工作区、不进云端
  （双侧一致过滤，收死不可配）；存量云端旧副本保留为孤儿对象不清理。清单里
  的旧附件记录自然 clearRecord 剔除。
- **s3.rs List 返回键统一百分号解码**（`percent_decode_path`，仅折叠合法
  %XX；字面 `%` 经 `Path::parse` 编码为 `%25` 往返自洽，旧未编码键不受影响）。

测试：引擎矩阵/保险/逃生门/白名单用例重构（+白名单、远端清空自愈、云端删除
放行三向）；Rust 新增解码单测。门禁：tsc 0 错 / vitest 全绿 / cargo 29 绿。

## 5.1.1（2026-10-23）：云同步批量删除保险逃生门

**修复死锁**：真实的大批删除（用户清理库，单轮 ≥5 个且 >10% 已跟踪文件）被
D1 保险每轮拦下且清单不落盘 → 该工作区永久死锁（每轮重传全部改动后中止、
云图标转圈不止，永不收敛）。生产实锤：`E:\笔记` 134/1325、`E:\笔记\英语\作文`
6/31 双双触界，死锁一小时以上。

- 引擎新增 `SyncHooks.confirmMassDelete`：保险触发时征求放行；确认 → 本轮
  删除执行、清单落盘，下轮起比例归零自解；缺省 / 拒绝 → 维持原纯拦截语义
  （远端身份误配的保护不变）。
- 触发层仅**手动**同步（状态栏云图标 / 菜单「立即同步」）接原生确认框
  （「删除 / 跳过」）；自动轮次（保存防抖 / 定时 / 启动 / offline 恢复）不
  弹窗、保持纯拦截，防定时器反复打扰。弹窗异常一律按拒绝处理（安全缺省）。
- 中止提示文案更新：引导「手动同步 → 确认框选删除」的自救路径。
- 测试 +5：引擎确认放行 / 拒绝两分支；触发层手动弹窗拒绝 / 放行 / 自动轮次
  不弹窗三例；trigger 测试桩 `fs.rename` 由 no-op 改为真搬移——writeManifest
  是 tmp+rename 原子写，rename 空转会让清单恒停 `.tmp`（readManifest 读到
  null 走首同步语义，测试场景失真）。

门禁：tsc 0 错 / 全量 vitest 1166 绿。

## 5.1.0（2026-10-22）：首个正式版——5.0.x beta 线转正

与 5.0.7-beta 同代码，仅去 `-beta` 后缀定版；无新增改动。自 5.0.1-beta
以来 beta 线七轮迭代累计（详情见下各节）：

- **5.0.1-beta**：专注模式滚动掉帧修复（Fix-A 合成器保温动画）。
- **5.0.2-beta**：EX 导出体系全面翻新（PDF/PNG/HTML 统一管线）+ DX Word
  导出必败修复。
- **5.0.3-beta**：HX 轮——导出 HTML 滚动锁死 + PDF 分页切字修复。
- **5.0.4 / 5.0.5-beta**：R11 大文档首现闪刷修复收口；块级预挂载默认开启。
- **5.0.6-beta**：RV 轮——PDF 矢量文字导出（体积 -51% / 耗时 -34%）+
  导出表格边框修复。
- **5.0.7-beta**：HN 轮——可交互 HTML 笔记（导入 / 文件库 / iframe 交互
  视图 / 独立窗口 / 搜索索引 / 转 Markdown）。

## 5.0.7-beta（2026-10-22）：可交互 HTML 笔记（HN 轮）打包版

门禁：tsc 0 错 / 全量 vitest 1161 绿（`exporterImages`「总预算」一例在机器
高负载并行跑下偶发 5s 超时，单跑恒绿，与本次改动无关）。含 HN 轮全部四次
提交（阶段 0~3）：`3306da7` / `a9115be` / `75f61fc` / `5c322db`。

门禁报告 `docs/html-note-spike-report.md`；执行顺序 阶段 0 → 1 → 2（→ 3 仅设计占位）。

### 阶段 3：设计占位（不实施）+ 安全文档

- `docs/security.md` 增补「HTML 笔记隔离模型」：威胁面、三层防御（协议
  origin / sandbox / capability ACL，各自独立成立）、内容策略边界（iframe
  零消毒；派生物进主 DOM 的两条消毒路径）、外链 https 放行的决策记录、
  assetFrameUrl 的 URL 形态陷阱。
- 快照导出 PNG/PDF、md 内嵌 html-block（shadow DOM）、离线模式：设计占位
  与取舍记录见 `docs/html-note-spike-report.md`「阶段 3 设计占位」，本期
  不实施（快照受跨 origin iframe 捕获限制，备选 webview2-com
  CaptureScreenshot 或产品级取舍）。

### 阶段 2：配套能力——独立窗口 / 搜索索引 / 转 Markdown

- **独立窗口查看**：复用既有 `create_doc_window` 的 `?path=` 启动参数（App
  启动路由按扩展名分发，无需新增 Rust 命令）；HtmlNoteView 顶栏入口按
  `capabilities.multiWindow` 守卫（harmony 隐藏）。标签右键「移到新窗口」
  同样适用 html 标签（handoff 载荷保留 kind，恢复端不进编辑器）。
- **搜索索引**：`lib/htmlNoteSearch`——DOMParser 抽 textContent + `<h1>`-`<h6>`
  大纲（script/style 剥除，纯主线程，超 2MB 跳过），与 md 搜索并行执行、
  结果合并展示（HTML 徽标 + 文本摘录命中，点击打开笔记不定位——html 无
  行号语义）。摘要是纯文本，经 React 文本节点承载（无标记进入主 DOM）。
- **转为 Markdown**（可选工具，非导入路径）：turndown + gfm 插件（惰性
  import，不进主包）；转换前剥 script/style + 空 table（turndown-plugin-gfm
  对无单元格空表崩溃的已知缺陷，内容无损预处理）；预览经 renderMarkdown
  现有消毒管线渲染；确认后另存 .md 并打开，原 HTML 笔记不动。
- 真机 E2E：新窗口（?path= → 独立窗显示同一笔记）、搜索（「官方测试页」
  命中 + HTML 徽标 + 摘录）、转换对话框（消毒预览含 h1/正文）全部通过。
- 单测 +9（DOMParser 抽取/命中收集/磁盘搜索/转换——含空表回归钉与官方
  测试页整页转换回归钉）。

### 阶段 1：MVP——导入 + 文件库 + 应用内交互预览

**HTML 笔记 = 只读视图对象**：`.html/.htm` 进文件库（专属图标），点击在
`HtmlNoteView`（iframe，asset 协议 URL + sandbox 无 allow-same-origin）中打
开——笔记自带 CSS/JS 交互完整生效，内容与主应用完全隔离；不进
Milkdown/双链/闪卡/批注/RAG/md 导出链路（md 是 md，html 是 html）。

- 导入两入口：菜单「文件 → 导入 HTML 笔记…」（对话框选单文件或文件夹）
  + 拖拽（.html 文件 / 顶层含 html 的文件夹）；导入 = 拷贝入工作区首根，
  原文件不动，同名冲突自动改名（绝不覆盖）；浏览器「保存完整网页」伴随
  目录惯例（`<stem>_files` / `<stem>.assets`）随单文件一并带走。
- TabItem 增 `kind: "md" | "html"` 判别：html 标签绕开 useFile/dirty/
  docCache 全套，dirty 恒 false、content 恒空；App 编辑区按 kind 分发，
  关闭即卸载 iframe；窗口标题随标签类型同步。
- vaultIndex 平行收集：HTML 与 md 同一次目录遍历（零额外目录 IO），条目
  只记 path/name/mtime（stat-only，无内容解析/读取）；`htmlNotes()` /
  `stats().htmlTotal` 只读快照；watch 增量与 noteSaved（no-op）按扩展名分支。
- 文件树/标签栏 HTML 专属图标；删除清单（collectMdPathsFromDisk）纳入 html
  （删笔记后 html 标签正确关闭）。
- 平台能力位 `capabilities.htmlNoteView`：Windows true（spike 结论 A）；
  harmony false（未验证，降级为「用系统浏览器打开」提示页，不假成功）。
- 真机回归（dev + 真实 vault E:\笔记）：菜单→原生对话框→拷贝→文件树→
  应用内打开→测试页全绿（隔离/相对资源/CDN）端到端通过；16 轮开/关
  iframe 严格 1→0、JS 堆 36–39MB 震荡无单调增长；md 打开/保存/往返切换
  冒烟通过；打包版（tauri://localhost + 注入 CSP）frame-src 复验通过。
- 单测 +16：HTML_EXTS/TabItem kind/assetFrameUrl 相对解析钉/冲突改名/
  导入拷贝（含伴随目录、不覆盖）/vaultIndex 平行收集；tsc 0 错、全量
  vitest 1152 通过（exporterImages 一例为并行负载超时抖动，单跑通过）。

### 阶段 0：Spike 验证（闸门）——结论 A：iframe + asset 协议路线成立

官方测试页 `public/html-note-demo/`（内联脚本计数 / `<details>` / JS 选项卡 /
相对路径图片与外链 CSS / CDN 图表 / 隔离自检面板，长期保留作回归工具）+
dev 专用验证通道（`src/dev/htmlNoteSpike.tsx`，DEV 门控）+ 采集器
（`scripts/spike-collector.mjs`）+ CDP 探针（`scripts/spike-cdp.mjs`）。
Windows 实测四项：① 内联脚本执行 ✅；② 相对资源按文档 URL 解析 ✅（含 ..
上跳与子目录页）；③ 隔离全绿（invoke 被 Origin/capability 双层拒绝、父窗/
顶层窗跨源拦截，另有无 sandbox 纵深探针同样成立）；④ harmony 未验证（无
设备）→ 能力位保守关。两个必改点随本阶段落地：CSP `frame-src`
（tauri.conf.json + index.html meta 双份同步 + 指令集一致性测试钉死）与
`assetFrameUrl`（按路径段编码保留字面 `/`——`convertFileSrc` 的全量
encodeURIComponent 会把分隔符编成 %2F，令相对引用全部解析到协议根）。

## 5.0.6-beta（2026-10-21）：RV 矢量 PDF 导出改造 + 导出表格边框修复打包版

门禁：tsc / 全量 vitest 1134 绿；bundle 静态门见结题报告
`docs/vector-pdf-export-report.md`。含本轮全部七次提交（RV 阶段 0~5 +
结题）与「大文档视口渲染」锁定（2026-10-21 拍板，随包首次发布）。

### PDF 矢量导出改造（RV 轮）+ 导出表格边框修复

结题报告 `docs/vector-pdf-export-report.md`。两件事：

**主线：PDF 从「截图拼位图」升级为真·矢量文字**——正文以可见矢量文本
绘制（可选中/复制/搜索、任意缩放锐利），满铺页位图退位为局部补丁（公式
块/代码块/SVG/行内公式/行内代码），图片原生嵌入（embedPng/Jpg）。同文档
体积 -51%、导出耗时 -34%、4x 缩放文字边缘锐利 2.3×。设置新增
`exportPdfMode: vector|raster`（默认 vector，帮助 → 设置 → 导出）；矢量
路径任何阶段失败自动整体回退位图模式完成导出并状态栏告知。

技术要点（五阶段提交）：文本样式运行采集 + 判定（字重/斜体/装饰线/颜色/
字形覆盖）与位图摘除严格同批（span 包裹 color:transparent，布局零扰动，
页数与位图版逐轮对照一致）；矢量装饰（表格线/引用竖条/底色/hr/mark 高亮/
下划线/删除线）+ 跨页表格断口补线；合成加粗（Tr 2 + 细描边）/合成斜体
（xSkew）——不引入新字体文件；fontkit cmap 字形检测，缺字形（emoji）走
残留补丁兜底。顺带定罪修复两颗预存在地雷：多行文本结点整文按行重复铺设
（隐形层时代即有），@pdf-lib/fontkit CFF subset 头 offSize 非法字节
（FreeType/poppler 拒载，patch-package 一字节补丁）。

**修复：导出的 HTML/PDF/PNG 表格无边框线**（及同族缺口）——编辑器内容
样式全部带 .ProseMirror 作用域前缀，导出文档（vditor-reset）无一命中：
表格边框、引用块竖条/底色、mark 高光、代码块底色/边框、段落标题间距全部
丢失。`exportProseCss` 导出专用规则在 HTML 导出与渲染工厂同源注入，一次
修复三个出口；无尺寸属性图片补版心宽度钳制。

### 「大文档视口渲染」默认开启且锁定（设置项退役）

2026-10-21 拍板：视口档（content-visibility）是 R5~R11 滚动/闪刷全部优化的
载体（含公式块预挂载 E-a、行内公式懒渲染），不再提供关闭路径。四层锁死：

- 默认值 `defaults.ts` `bigDocViewport: true`；
- 加载迁移 `store.ts` `migrateSettings` 强制 `true`（幂等，每次加载 heals
  遗留持久化的 `false`，等价字段退役）；
- 运行期 `memory.ts` `setBigDocViewportEnabled` 锁定为开（参数忽略）；
- 设置弹窗移除该开关 UI（字段保留仅作持久化兼容）。

行为：达标文档（>3000 行 / >500KB / 行内公式 ≈400+）恒走视口档，代码高亮
与公式渲染保留；「大文档性能模式」总开关语义不变（其蕴含视口档，减配仍砍
CodeMirror/KaTeX——公式密集文档不建议开）。小文档零影响。测试：memory /
lazyInlineMath 两处"关门"前提改写为锁定断言（防回归锚点）。

## 5.0.5-beta（2026-10-20）：R11 拍板落地——E-a 块级预挂载默认开启（公式块首现闪刷修复生效）

### R11 拍板落地：E-a 块级预挂载默认开启（公式块首现闪刷修复生效）

用户实测 5.0.4-beta 反馈"公式块闪烁优化没效果"——归因：E-a 原型当时以
**默认关**入库（未拍板不合入），安装包内零行为，非修复失效。2026-10-20
拍板（指令"继续优化"）默认开启：`blockPreMount.ts` `DEFAULT_CFG.on=true`
（bandPx=800 / perFrame=1 / 上滚首挂不放开，均维持阶段五实测值）。cv 档
大文档滚动方向前方预测带内占位块经 rAF 限速预挂载（每帧 1 块，走与 IO
进带完全相同路径）；`window.__blockPreMountCfg={on:false}` 为测量基线臂
专用整体关闭。P3 盒预留预热维持不采纳（默认关）。

同批复验（dev）：解题技巧 down-slow 默认开启 ×2 **E1 可见 0/0**（基线 24，
显式关闭臂 24 精确复现）；帧代价 gapP50 6ms 持平、M 门 0 违例；1MB 档
scroll-abab 同批 off/on 交错无回归。拍板记录与复验数据：
`docs/r11-decision-materials.md` §④、`perf/results/r11-pmdefault-*.json`、
`perf/results/scroll-abab.jsonl` pmflp-* 臂。

## 5.0.4-beta（2026-10-20）：R11 大文档首现闪刷收尾 + 滚动性能归因（原型入库，默认关）

结题报告 `docs/large-doc-reveal-flicker-scroll-perf-report.md`；归因书
`perf/results/r11-phase4-attribution.md`；拍板材料 `docs/r11-decision-materials.md`。
用户报障（5.0.3-beta 观察）："上下滚动时第一次公式，文字等块刷新闪烁" + "优化滚动性能"。

### E-a 块级换装可见（主犯，R10 S-a 已决，本轮兑现修复原型 `7d8c980`）

`src/lib/blockPreMount.ts` + 补丁侧 `__codeBlockPreMount` 受控触发器：滚动输入驱动的
预测式预挂载（rAF 帧内扫描方向前方预测带，走与 IO 进带完全相同路径，幂等 + IO 兜底），
限速每帧 1 块（最坏帧预算 ~10ms）、上滚仅限曾挂块（冻结高语义）。开关
`window.__blockPreMountCfg` **默认关=零行为**。实测：解题技巧 down-slow E1 可见
24/24（×6 一字不差）→ **0/0/1（×3，-100%）**；down-fast 16→1；revisit 48 块 0 可见；
帧代价零（p50 6ms 持平）；M3 挂载率 100% 保持。**待用户拍板默认开启**。

### E-b/E-c 归因重排（不立项，负结果留档）

- "首开即滚"本身不构成症状：密度档 fresh（真冷启动）慢滚 S1=0/0/0——R10 Fix-A
  预测式发现连冷缓存窗口也覆盖；1MB 快滚 S1=124~134 的真因是**冷区穿越**
  （fresh≈warm，全程分布，预热被快滚甩开 cov .49→.52）。
- 文字块首绘（E3）可见高度跳全为行内公式行高变化（E-b 同源）或嵌套块挂载外溢
  （24/96 与块挂载 ±50ms 对齐）——主载体回指 E-a/E-b，随修复自然收敛；
  过渡样式波及块级/图片候选**静态排除**（选择器只覆盖行内 lazy span）。

### P1/P3 性能侧（1MB 快滚布局墙复核 + P3 第三次呈报否证 `04c4ac2`）

- R8 冷区首渲布局墙**复核坐实**（layout:block 553 + layout:height 544 伴随全程）；
  同批 ABAB 基线：1MB on 臂 p50 中位 64.7ms / p95 175.8ms。
- P3 盒预留预热原型（`src/lib/inlineBoxPrewarm.ts`，默认关）：同批 ABAB 修复臂
  p50/p95 与基线差 <2%（噪声级）——**R8 投影（p95→~130）在 R10 后代码上不复现**
  （队列积压主成分已被 R10 Fix-A/A' 消化，现存墙为块级变现层）。建议按原案不采纳。
- 方法学：E 剖面重记录器在 1MB 上加帧 ~75ms（p50 124-135 vs 轻记录器 48-53）——
  P 门一律以轻记录器/scroll-abab 为准。

### 测量与文档

- `scroll-abab.mjs` 增 `--pre-eval`（开档前注入，门控原型臂通道，缺省零变化 `25714c5`）。
- 单测 +8（blockPreMount 5 + inlineBoxPrewarm 3）；npm test **1097/1097 绿**。
- E5 盲序录屏素材与合成脚本（`perf/tmp-r11/capture-e5.mjs` / `assemble-e5.mjs`）。

## 5.0.3-beta（2026-10-19）：HX 轮——导出 HTML 滚动锁死 + PDF 分页切字修复

结题报告 `docs/html-pdf-export-fix-report.md`。用户报障两症状（打包版 5.0.2-beta 观察）：

### E-H1 HTML 导出滚动锁死（`b2ab0e9`）

应用外壳 `html,body,#root{height:100%}` + `body{overflow:hidden}` 随 `collectThemeCss`
整包进导出文件，wrapHtml 默认层叠盖不掉 → 独立 HTML body 视口锁死。修复：外壳显式
覆盖 height/overflow。H2 门 5/5（light/dark × 公式矩阵：用户滚动到底 + 主题保真）。

### E-P1 PDF 分页切字（四层根因分层修复，`fc5adfc`→`e1f5a52`）

1. **P-α** 行盒坐标系混用：视口坐标未换算 content 相对，全部行盒整体偏移。
2. **P-β** 变高页 vs 定高网格切片：累计漂移最大 211px + 窗口重叠重复；切片位改跟
   `pages[i].top` 按变高页拼接（`pageSlicePlan`）。
3. **P-γ** 行盒外墨迹出刀：KaTeX vlist/大操作符越盒墨迹；两遍墨迹感知 rebase + 行盒底
   自适应护量（≤4px，间隙半宽−0.25，表格行除外）。
4. **P-δ** trim 绝对化抑制父子 margin 塌缩：列表首行链 margin（16px）在绝对盒内再生，
   块内容整体下移 → 刀口系统性偏上 16px 切字（密度档 p71 拦腰切/p75/p76 页顶残端）。
   修复：ChunkTrim 构造期记录「首个流内块级后代」锚点原位 top，apply 后实测回拨
   （测量即真值，不枚举塌缩条件）。

验收：密度档 87 页生产路径全量重导，程序扫描 0 切字 + 视觉终裁 5/5 A；demo 档零标记；
npm test **1089/1089 绿**。

## 5.0.2-beta（2026-10-15）：EX 导出体系全面翻新 + DX Word 导出必败修复

### DX 轮（2026-10-15）：Word(docx) 导出必败修复——browser 构建全局垫片

结题报告 `docs/docx-export-fix-report.md`。根因：@turbodocx/html-to-docx 的
browser 构建（`exports.browser` 条件——webview 实际加载的那份）裸引用 Node
全局 `Buffer`/`global`，**任何文档**导出 Word 必弹「导出失败：
ReferenceError: …」（含图档崩 yM 图片解码、纯文本档崩尾段产物转换；vitest
走 node 构建所以 1077 绿测不出；上游 1.23.1 tarball 比对未修）。

- **fix(export) ensureBrowserNodeGlobals 垫片**（`4155006`）：
  `globalThis.global` 别名 + MiniBuffer（Uint8Array 子类：
  from(str,"utf-8"|"base64")/from(arrayLike)/isBuffer/byteLength/alloc/
  concat，仅补缺不覆盖、幂等）在 exportDocx 加载库前注入——零新依赖、零
  包体积，sidecar/Node 子进程预案（TODO P1）不需要。npm test
  1077 → **1080 绿**；本机 Word COM 无头实开 5/5（最小纯文本/最小 dataURL
  图/demo 全语法/公式档/多图档），data URL 图真实嵌入 word/media。
- **test(export) browser 构建根因回归**：exporterDocxBrowserBuild.test.ts
  （jsdom 模拟 webview 全局缺失，直驱 browser 构建钉两个 throw 点）与
  exporterDocx.test.ts 的 node 构建钉子互补——双构建覆盖。定罪证据
  `perf/results/ex-dx-phase1-conviction.md`（观测独立 commit `98dcfd7`）。

### EX 轮（2026-10-12~14 批）：导出体系全面翻新——PDF 自研管线重建 + 全格式完整性 + PNG 离屏工厂 + 导出设置持久化

结题报告 `docs/export-overhaul-report.md`（§4 门禁表已收口）。PDF 从「借道 OS
打印对话框」整体迁移到「应用内自研管线」（离屏工厂 → 分页器纯函数 → 分块
光栅 → pdf-lib 组装：页位图 + 隐形文本层 Tr 3 + CJK 子集内嵌）；`win.print()`
路径整体退役（wry#707 静默导出限制由此绕开）。npm test 997 → **1077 绿**；
编辑器热路径模块 diff 为零（R2 实查）。

- **fix(export) Fix-C2 图片内联全量显式报告 + 远程图抓取**（E-1 主犯，
  `1b949a7`）：每张图片显式结局（8 分类）+ missing 清单 UI 列报；远程图经
  平台 Rust http 抓取（SSRF 防线 + 并发 3 + 15s 超时）；exportDocx 既有
  S10 消毒缺口顺手修复。
- **fix(export) Fix-D4 减配档公式补渲染**（RC-5 全格式公式覆没，`cedc30f`）：
  大文档性能模式 + 超阈值下 getHTML 输出 `$` 源码（2,355 公式全灭）——
  `renderDegradedMath` 块容器逻辑串扫描 + Range 手术跨元素替换，残留 $ 
  4713→3（=基线）。
- **feat(export) 自研 PDF 管线**（`de8eb56`/`d5550df`/`2418c31`/`be39beb`）：
  离屏渲染工厂（真实版心宽 + 资源确定性就绪 + 进度/取消/幂等回收）、分页器
  纯函数（keep-together/表格行断/孤儿寡妇/标题随文 + resume 状态机）、
  分块光栅（画布预算 16384px/120MP）、pdf-lib 组装（隐形文本层 ε-合并组
  铺字 + Noto Sans SC OFL 子集内嵌 8.3MB→数十 KB）。
- **feat(export) U1 自有进度 UI + U2 设置持久化**：导出全链路零系统弹窗
  （唯一系统交互 = pickSaveFile）；进度对话框（阶段文案/逐页进度/取消）；
  设置面板新增「导出」分区（纸张 A4/Letter/A3 × 边距 10~25mm × 清晰度
  1/1.5/2x）。
- **feat(export) PNG 改走离屏工厂**（RC-6，`3f91375`）：懒渲染占位/未加载
  lazy 图不再入图（密度档实测 984/2355 公式曾以源码入图）；不再依赖预览
  模式。
- **fix(export) C2 产物内显式占位框 + JPEG 内存护栏**（`6634948`）：未内联
  图片在产物内为带原因的可见占位框（静默裂图禁止）；大文档解码预算
  >256MB 时页图转 JPEG 0.92（embedPng 解码驻留在 87 页 × 2x 档实测撞
  ~1GB 内存墙）。
- **fix(export) 分块序列化裁剪 ChunkTrim + 裁剪语义 A/B 判定**（阶段六）：
  密度档 87 页流式光栅第 7 块冻死 renderer（domToPng 全文档克隆 ~80 万
  节点/块）——改为每块暂存窗口外块 + 窗口内块绝对定位钉实测坐标，87 页
  145s 全量跑通。同工厂三变体 A/B（trim/stream/trim 对照）证实：trim 位图
  级确定性（corr=1.0）+ 坐标保真（块顶差 2×10⁻⁶px）；流式在 foreignObject
  中序列化坐标漂移（首块 margin 重现 21px + 逐页累积）且 18× 慢、大文档
  不可生存——**裁剪保留，fractional top 不取整**；跨文件 18px 位移之谜随
  之归因关闭（报告 §4.1）。调试口 `__exportDebug.rasterAb` + `pearsonBestLag`
  单测留档。
- **C3 公式完整性收口**：三档 `$` 残留 3/3/3（=基线）、KaTeX 2355/2355/2354；
  减配档 Δ1 归因为编辑器减配档把公式内 `](...)` 链接化吞字符（范围外既有
  缺陷，证据 `ex-phase6-c3-delta1.json`，报告 §5-4）。
- **生产级修复**：布局收帧弃 rAF（被遮挡窗口 rAF 暂停 = 导出挂死）；pdf-lib
  铺字逐页宏任务让渡（主线程饱和会冻结进度 UI/饿死取消信号）。
- 新增测试：exportRenderFactory 10 + exportPaginator 15 + exportPdfAssembly 5 +
  exportPdfPipeline 12 + exporterImages +2 + exporterDocx 1。

## Unreleased（2026-10-09 批，第十轮）：大文档滚动视口底部闪刷/换装可见修复（Fix-A'/Fix-B）

结题报告 `docs/large-doc-bottom-flicker-report.md`。S1 换装可见事件（dev 密度档
down-slow/down-fast/revisit：1173/906/103 → **1/1/0**；prod 真实文档
down-slow/down-fast/revisit：1795/884/222 → **1/1/0**，S2 密度档 164→**0**）；
1MB 档 1565→1；帧代价无回归（1MB 快滚 p50 205→209ms 噪声级）；npm test
997 绿；R9 双断言沿承全过（focus j32=0 ×3 臂 + 停滚漂移全臂 0 + keepwarm
身份钉）。S5 用户观感复核待用户执行。

- **fix(perf) R10 Fix-A' 快滚同步微扫三件套**（`src/lib/lazyInlineMath.ts`）：
  wheel/touch 事件内 `proactiveSweepSync` 同步微扫（滚动位移发生前把 jump
  组换装完成——快滚单步 1200px 可一步穿越整个预测带，事后 rAF 扫描原理上
  无法覆盖"本步将跳入视口"的条目）+ 对称 jumpSpan（双侧 stepPx×2，覆盖
  revisit 反侧遗留带）+ `activate("now")` 插队消费（已入队条目摘除立即
  run，消灭"入队早、渲染晚于步进瞬跳"窗口）+ 预测条目跳过几何判定直接
  消费（上滚维持 R4-①/R6 Fix-B 安全语义）。守卫用例 +3（41 绿）。
- **fix(perf) R10 Fix-B 移除 EMA 布局墙 gate（revisit 真凶）**：Fix-A' 的
  `frameGapEma` gate（帧间隔 EMA>50ms 判墙态跳过同步微扫）存在静置毒化
  ——静置 3s 后首帧 gap ~3000ms 直接打爆 EMA 且无衰减路径，revisit
  「滚→静置→回滚」整段 sync sweep 全被跳过（106 个 jump 元素无人消费，
  s1=103）。完全移除（gap<250 过滤版同证伪）。移除后 revisit 103→0 /
  prod 222→0；帧代价复测无回归——gate 无帧保护实效、纯害（两遍法读写
  分离已独立吸收同步布局成本）。临时诊断观测字段（dbg*/syncQueued）一并
  清理。

## 5.0.1-beta（2026-10-06）：第九轮 专注模式滚动掉帧修复（Fix-A 合成器保温动画）

结题报告 `docs/large-doc-focus-mode-scroll-smoothness-report.md`；归因定罪书 `perf/results/r9-phase4-attribution.md`。修复验证（r9fix2 批，打包版 8 run：down-slow ×4 臂序双向 / down-fast ×2 / up-slow ×2）：focus j32 8~10 → **0**、normal 恒 0、p95 比 0.98~1.08、D1 双臂漂移全零、focus 臂 `focus-keepwarm/running` 逐臂实证。

- **fix(perf) R9 Fix-A 专注模式滚动掉帧**：打包版专注模式慢滚大文档
  「一顿一顿」（scrollPhase 掉帧 8~12 帧 vs 正常模式 0，ABAB ×多 run 方向
  稳定）。定罪（任务书候选 F-a~F-f 全部实验排除，新源 **F-g** 定罪）：
  正常模式的 `.ai-fab` 呼吸动画（fab-pulse，合成器动画）逐 vsync 驱动
  合成器产帧、DXGISwapChain 常热；专注模式 `display:none` 掉 fab 时该动画
  一并消失 → 滚轮间隙零产帧 → swapchain/DWM 冷却 → 下一滚动帧
  `DXGISwapChainImageBacking::Present` 阻塞 40~124ms（CDP gpu trace：每个
  掉帧 gap 与一次 Present 停摆严格同长；正常模式同文档更大几何 Present
  max 仅 0.4ms）。修复：`.is-focus .main` 挂 `focus-keepwarm` translateZ
  亚像素 infinite 动画（无 2D 位移 → 视觉零变化、层纹理复用零光栅），
  恢复连续呈现保温；`.app-idle`（窗口隐藏）暂停。动效「无」档
  B12 kill switch 连带停用（该档 fab-pulse 同停、两模式对称，属用户显式
  偏好，不豁免）。守卫测试 `src/lib/focusKeepwarm.test.ts` ×4。
- **diag(perf) r9 专注模式掉帧探针族**：`perf/tmp-r9/probe-focus-jank.mjs`
  （dev，ABAB 同会话运行时切臂 + 独立滚动区间防加热曲线混杂 + 双 run 臂序
  互换）+ `prod-focus-jank.mjs`（打包版，prod store 只读，el.click 开档，
  width/vh/wh 对齐控制臂 + naf-* CSS 分组二分 + 原型 exp 注入通道）+
  `trace-focus-jank.mjs` / `trace-gpu-jank.mjs`（CDP Tracing 渲染管线与
  GPU/DXGI 环节定位）；产物 `perf/results/r9-*` 26+ 份。
- **归因负结果留档（防重走）**：dev 环境 8 run 复现失败（dev 构建预热
  1 块/26ms 爬行死锁致 1MB 高度表冷 + 密度档布局便宜 + dev 无 Present
  停摆形态）——症状 F 只在 release 呈现路径复现；几何三要素（宽度/高度/
  双维对齐）与 .main 样式、.app padding、hover-zone、titlebar/tabbar/
  statusbar/sidebar 塌缩全部排除；F-a 高度表宽度陈旧机制代码事实成立但
  未在本症状中转化（cv.relearn=0、掉帧帧 dsh=0）。

## 5.0.0 (2026-10-03)（5.0.0-beta 转正：R8 上滚掉帧归因专项收口）

版本号 5.0.0-beta → 5.0.0（tauri.conf.json / Cargo.toml / Cargo.lock / package.json）。
代码与本页 Unreleased 的 R8 批次一致（beta 后零 src 改动，仅版本号与文档），
发版级安装包 `Mditor_5.0.0_x64-setup.exe` 重建并过打包冒烟三断言。

### 2026-10-03 批（第八轮）：症状 U（上滚掉帧/丝滑度不对称）归因专项

结题报告 `docs/large-doc-upscroll-jank-report.md`；归因定罪书 `perf/results/r8-phase4-attribution.md`。

- **diag(perf) r8 上滚掉帧探针**：`perf/tmp-r8/probe-jank.mjs`（驱动期逐帧
  rAF 间隔 + Longtask Observer + 三哨兵残差位移（掉帧 vs 跳位判别）+ 250ms
  四路快照（math/pump/counters）+ marks 分窗 scrollPhase/quietPhase）+
  exp-metrics（Performance.getMetrics 段间差分）+ exp-demote（禁 demote
  可证伪对照）；产物 `perf/results/r8-*` 20 份。
- **版本核实（症状来源钉死）**：用户安装 = 10-03 09:12 对齐构建（含 R4~R7），
  与 dev/main 同源——版本差候选排除；生产日志 172 条 MD-9001（10-02 22~24
  时，jankFrames 30-99/30s 窗、worstGap p50 108ms）坐实生产掉帧。
- **归因定罪（三项）**：①主靶重新钉死为「冷区滚动首渲布局墙」——预热完成
  区滚动帧间隔 p95 104~119ms，冷区（未渲染公式密集区）无论上下滚 p95
  199~353ms（掉帧占比 ~80%），机制=视口内条目 5ms 预算首渲改行框/块高 →
  全树强制 layout ~67ms/帧（getMetrics 证据），与滚动方向无关；②demote
  回带重挂 = 1/3 强度成分（禁 demote 对照 p95 -34%）；③原「上滚不对称」
  立论证伪——exp1 深位对照同位置上下完全对称（1MB 1.02、密度档 1.05），
  原口径 up/down 差全部由文档位置（预热覆盖区 vs 冷区）混杂产生。
  掉帧 vs 跳位判别：三哨兵残差全 0，症状 U 全部为真掉帧。
- **门禁全表**：U1 修正口径（同位置对照，1MB 与密度档慢滚各两轮方向一致）
  1.00~1.15 ≤1.25 达标；U2 密度档 ≤3‰ 达标、1MB 未达附归因（根治=P3 待拍板，
  材料已备：队列膨胀 3,310、预期 p95 199→~130）；U3 longtask 全 0；D1 密度档
  四场景全 0、1MB 6≤9 不劣化；M1/M2/M3 0/0/100% 维持；T1 持平；T2 durP95
  字面未达（124/127/130 vs 40）归因环境漂移已落对照证据（WebView2 runtime
  154.0.4258.48 自 10-01 起未变、durP50 跨轮 35→118 方差、src 零改动）；
  R 组零回归（R1 4,565ms -60%、R2 112/404ms、R3 2,010ms、R4 986 全绿、
  R5 abab p95 +8% 门内且 p50 -35% 改善、ghost 11/+0/rebase0 与 R6/R7
  完全一致）。
- **零行为修复合入声明**：归因显示唯一根治路径 P3（预热批渲染态测高）属
  待拍板项（§3/§8 条款），demote/预算常量均在红线锁死——本轮以归因与
  拍板材料交付；src 零改动（exp patch 均 finally 恢复并核验）。
- 遗留：P3 拍板（本轮材料：R7 锁盒原型 32/32 零差 + 本轮队列/布局证据）；
  T2 durP95/R5 p95 长尾环境漂移（src 零改动下 p50/peak 全持平，单事件
  长尾两轮一致，归因 WebView2 runtime/系统后台状态）。

## 5.0.0-beta (2026-10-03)（第五~七轮合并发版：滚动稳定 · 公式渲染 · 停滚漂移）

发版事务：官网（site/）新增性能专区（七轮实测数据卡）并同步 v5.0.0-beta 实测口径；
pages.yml N30 版本注入正则支持预发布后缀（-beta）。

### 2026-10-03 批（第七轮）：症状 D（滚动停止后页面自我漂移）根治

结题报告 `docs/large-doc-scroll-drift-report.md`；归因定罪书 `perf/results/r7-phase4-attribution.md`。

- **fix(math) R7 Fix-A——demote 锁盒占位（宽度折行位移根治，D-e）**：demote
  潮批量降级时段落重新折行推移视口内容——minHeight 高度记忆只锁垂直锁不住
  水平（占位源码文本宽 ≠ KaTeX 渲染宽），停滚后 2.5s 阶梯位移 + anchor-comp
  逐格补偿即生产「页面一格一格自己动」（密度档 down-slow 21 位移帧 4 补偿；
  禁 demote 对照 0/1708 归零定罪）。修复：占位锁盒复刻渲染态行内布局
  （{w,h} 双记忆 + overflow:hidden + vertical-align:bottom + max-width:none，
  源码文本保留 DOM 内、查找/选区/复制语义不变，锁盒态仅存在于 IO 带外）。
  原型 32/32 样本段落块高零差。密度档四场景（下滚/上滚 × 快/慢）位移帧、
  程序化写入、补偿计数全部归零。
- **fix(cv) R7 Fix-B——预热批哨兵差值同帧补偿（D-b，1MB 档 12 格巨移根治）**：
  预热三段分界按启动时视口一次性计算，1MB 预热 >45s 未完成期间深滚后「带下」
  批实际全在用户视口上方，变现推移视口内容却无 prewarm-comp（计数零增长），
  残差全落 anchor-comp（12 格 +424~+1301px、scrollHeight 单窗 +46k px；等
  预热完成对照归零定罪）。修复四件套：视口顶块 docTop 哨兵差值（覆盖断批/
  混合批一切位移源）+ dispatch 后同任务强制布局量测同帧补偿（浏览器只 paint
  最终态）+ 哨兵同块复测（防换块误量）+ prewarm-end 清场同款补偿。1MB 位移帧
  72→3~9（-87~96%）、写入从 14 次逐格回拉降至 1-3 次同帧；预热完成后 10s 窗
  全零。负结果留档：死区 10px（滤噪声反劣化）、单 rAF（注册序竞态）、逐块
  oldH（断批不完备）、锁盒无 bottom 校正（+2px/条）。
- **diag(perf) r7 停滚漂移探针**：`perf/tmp-r7/probe-drift.mjs`（rAF 级三哨兵
  采样 + 250ms 公式 ready/unready 轨迹 + scrollDebug/pump 差分 + writeTrap 栈）
  + 三项可证伪对照实验脚本；产物 `perf/results/r7-*` 25 份。
- **M/T/R 门禁全过**：M1 三档残留 0、M2 队列 0、M3 挂载率 100%（23/23，
  勘误：须用解题技巧档——无穷级数档本无 ```latex 块）；T 组 durP95 40ms vs
  基线 38（+5%<10%）、上滚峰值 10≤11、quietPhase 占位 0；R 组见报告 §④。
- 守卫：npm test 978 → **986 全绿**（+8 用例：锁盒应用/清除/无记忆/失败回退、
  哨兵差值双向/大批/死区/瞬移防护/限幅）；tsc/lint/build 全过。
- 遗留（R8 候选）：1MB 预热推进期残余 3~9 位移帧（8px 级，浏览器 scroll/layout
  亚帧差）；P3（预热学渲染态盒尺寸）待用户拍板——首渲方向宽度跳变的根治项。

### 2026-10-02 批（第六轮）：行内公式漏渲染根治 + 上滚补绘提速

结题报告 `docs/large-doc-formula-render-report.md`；定罪书 `perf/results/r6-phase3-4-baseline-indictment.md`。

- **fix(math) 漏渲染根治（Fix-A，M-d'）**：demote 回带竞态——快速长滚中
  降级顺延链挂起，元素回带后停稳时 timer 到期把**视口内**公式降回源码占位，
  且 IO 因可见性无变化永不再回调 → 永久占位（超限 fixture 残留 6-9 条、
  1MB 3 条；微滚验证定罪）。修复：回带撤销挂起 demoteTimer + demote 执行前
  带内跳过。遍历往返后视口残留三档（超限/1MB/密度）全部归零。
- **fix(math) demote 后 IO 状态校准（Fix-C）**：降级时 unobserve+observe
  重置观察，下次交叉计算必按真实位置派发——兜底 IO 状态记录与实际位置
  失同步的残余漏渲染（1MB 档 2 条，enqueued=rendered 证明从未入队）。
- **fix(math) 上滚方向带安全直绘（Fix-B，T-c）**：上滚 band 全禁（无锚定
  补偿约束）连安全的命中直绘也禁了——有渲染态高度预留（占位 minHeight
  已撑行高）且缓存命中的条目直绘零高度变化、不上移视口。上滚瞬间积压
  尖峰 21→11 条（-48%），占位停留 p50 457→340ms（-26%）、p95 -13%；
  冷算/无预留条目照旧留队，上滚安全约束不破。
- **diag(math) 渲染泵统计**：`window.__mathPumpStats()`——队列深度/最老
  条目等待/命中直绘与冷算/回插/丢弃/失败计数（「公式不渲染/补绘拖尾」
  DevTools 直读；本轮归因主取证设施）。
- **test(perf) 基准扩展**：scroll-flash-bench 占位事件按 wheel 分窗
  （scrollPhase/quietPhase）+ 滚动中视口未 ready 峰值/时长占比（T2 口径）；
  新增 >8,192 唯一公式超限 fixture（9,420 唯一，钉死 katexCache LRU 截断档）。
- 排除定论（勿重查）：预热 LRU 截断不致漏渲染（残留位置均匀非尾部指纹）；
  泵队列零饥饿；render 零失败；块级公式挂载率 100%。1MB 档占位 p95 剩余
  长尾=帧饥饿（布局墙第四轮封案+学习窗），泵侧已无积压。
- **perf 安全**：scroll-flash-bench CDP 未就绪分支补 PID 树清理（防 dev
  泄漏互抢 WebView2 目录）。
- 守卫：npm test 970 → **978 全绿**（+8 用例）；coverage/lint/build 全过；
  R 组零回归（打开 13,181ms ≤ 基线、打字密度档 704ms、切换 2,254ms 持平、
  ghost anomalies+0、scroll-abab p50 99.9ms）。

### 2026-10-02 批（第五轮）：滚动乱闪（F）与乱动（J）专项治理

结题报告 `docs/large-doc-scroll-stability-report.md`；定罪书 `perf/results/r5-phase4-indictment.md`。

- **fix(scroll) MD-1011 高度塌陷窗（Fix-A）**：cvMemory 装饰对整批替换
  （tr.replace 全文——AI 全文写回/批注回退/脚注插入）立即按内容寻址高度表
  重放，不再回落 3em 占位（此前旧装饰经 mapping 全部丢弃）。
- **fix(scroll) 占位高度记忆跨重建存活（Fix-B）**：行内公式渲染态高度从
  逐元素 WeakMap 扩展为内容寻址会话表（cap 8192）——切标签/整批替换后的
  新占位保持渲染态行高，占位↔真身高度二象性行高跳动消除。
- **fix(scroll) 预热只学冷块（Fix-C）**：切回已知文档不再全量重预热（此前
  重测瞬态污染高度表构成弹跳波）——**大文档切换中位 2,254ms → 874-949ms**。
- **fix(scroll) 视口学习 webfont 门控（Fix-D）**：对齐预热侧 waitForFonts
  防御，字体窗内的紧凑度量不再写入高度表。
- **diag(scroll) 观测补点**：写入陷阱（未打标 scrollTop 写入的调用栈捕获，
  ghost 事件附带）+ 恢复梯子插队计数（J2）+ smoothJump 生命周期计数 +
  cv.relearn 高度表改写观测。
- **test(perf) scroll-flash-bench**：F1 占位残留 / F4 滚动帧 / 开档弹跳波
  窗口三场景 × 双 fixture × on/off 双臂基准（臂自证）。
- **perf 安全**：ghost-stress/scroll-abab 硬清理从按映像名 taskkill（会误杀
  用户正在使用的打包版）改为按监听端口 PID 树精确杀。
- 守卫：npm test 970 全绿（+25 用例）；coverage/lint/build 全过。

## Unreleased（2026-09-28 ~ 10-01 第四轮两批合并发版——v4.20.0）

### 2026-09-30 ~ 10-01 批：数学密集默认路径定罪 + 启动竞态根修 + headingStamp 直建

结题报告 `docs/large-doc-perf-motion-report.md`（含 10-01 补遗 §10）；提案
（待拍板）`docs/proposal-bigdoc-viewport-auto.md`（新增数据 C）。

- **v4.19 自动视口档回退补全（用户决策执行）**：移除 bigDocViewportAuto
  全链路；补齐回退时漏改的设置清单锚点两处（defaults.test /
  settingsNormalize.test），vitest 942→945 全绿。版本四处对齐回 4.18.0。
- **启动空树双竞态根修（高，正确性）**：① getWorkspaces 冷启动读空/被拒
  （LazyStore 就绪窗口）→ 退避重试三次；② fs scope 递归授权未 await →
  FileTree readDir 在授权落地前被拒 → 静默「没有 Markdown 文件」→ await
  串行化。文件树 0 行只能 reload 自愈的问题根治（第三轮遗留立项）。
- **输入延迟探针排队型盲区修复（中，检测器）**：打点从 handler 运行时刻
  改为 e.timeStamp（输入发生时刻）——按键被长任务排在队尾的真实延迟从
  测不到（≈0）变为可测（实验 299.8ms；ghost-stress 实测记录 631.8ms）。
- **P0 定罪（负结果，防重走）**：密度档（105KB/2,355 公式=15.4 万 DOM）
  默认路径三项降本尝试全部证伪——toDOM 接 katexCache（缓存全命中切回仍
  2.4s：墙是 updateStateInner 挂载 1.8s+原生布局，KaTeX 仅 138ms）、解析
  缓存门槛实验（无效）、分帧挂载原型（可行但实现=视口档本体）。打字剖面
  JS ~30ms vs 原生 3.6s（p95 1,456-1,984ms）。**结论：原生布局墙 JS 侧
  不可治，唯一杠杆 content-visibility → 提案数据 C 待拍板，默认值零变更。**
- **动效结论（M2/M3）**：MD-1001 ghost 四阶段压力零复发（自愈=补偿链+
  headingStamp）；MD-1003 切换阻塞完整量化（switch-bench：中位 2,254ms /
  >1s LT 10/10 / 动画冻结 1,638ms）——同墙同源随提案走。
- **MD-4011 打开期台阶假阳性复检（V2）**：09-30 生产形态（单窗 +154,216
  后走平）新检测器不报、真泄漏仍报（+1 测试）。
- **基建**：switch-bench（含 WebView 磁盘缓存毁臂修复：壳就绪后 ignoreCache
  重载）、ghost-stress、heartbeat-diff（心跳累计字段差分，V3）、密度档
  fixtures、g2-typing 文档参数化、公式下标双路径定案（已修，关闭）。
- **headingStamp 直建式盖章（高，性能，`01b52ce`，10-01 补遗）**：整篇载入
  前的 heading id 预盖章从 Transform.setNodeMarkup 逐步机器（每步
  resolve/validContent/cut 全套验证）改单趟 Fragment 直建——只重建含变更
  骨架节点，PM 结构共享原引用复用。1MB 档（1,666 标题）打开窗盖章开销剖面
  **1,047ms → 14ms（75×）**；+8 差分等价单测；墙钟 ABAB 被臂间方差淹没
  （剖面为准）。异常回退未盖章文档，行为同旧版。
- **密度档打开归因终局（负结果封案，10-01 补遗）**：stampfix 后打开忙时
  ~3.9s = 原生布局 2,315ms + PM 挂载 JS（updateStateInner）1,364ms +
  KaTeX 171ms（2,355 条**全急切渲染**）+ micromark 57ms——直觉嫌疑双双
  排除，**JS 侧无可治大头**，唯一杠杆 content-visibility（提案待拍板，
  默认值零变更）。复测（10-01，3 轮）3,396-3,644ms 与 09-30 白天基线同
  水平，09-30 晚 5.0-5.2s 判环境噪声；P4 ≤3s 门未达、四面（打开/打字/
  滚动/切换）归一同墙封案。normalizeMathDelimiters 扫描器化放弃（427ms
  为 1MB 档专属且 P1 门 5s 余量）。
- 质量矩阵：vitest 954（09-30 批 945 + headingStamp 直建差分等价组）；tsc 0 错；
  eslint 0 错；build 全绿；打包版公式冒烟 katex-error=0。
- **发版对齐**：v4.20.0（4.19.0 从未发布且其功能已回退，跳过该号）；版本
  五处对齐 package.json / Cargo.toml / tauri.conf.json / Cargo.lock /
  harmony app.json5（versionCode 1002000——补上 v4.19 回退时漏改的
  versionName/versionCode，当时仍停在 4.19.0/1001900）。

### 2026-09-28 批：生产日志驱动优化（公式密度视口档 + 检测器去噪 + 同步跨盘删除根修）

数据来源：`%APPDATA%/com.mditor.app/logs/` 生产日志（09-22~09-28 六天全量聚合，
MD-9001 持续掉帧 1,700+ / MD-10002 云同步 517 / MD-4011 DOM 增长 72 /
MD-5012 资源噪声 27 / panic 1）：

- **视口档公式密度旁路（高，性能）**：35KB~110KB 习题集文档（实测最多 2,356 个行内公式）因 500KB/3000 行阈值全不达标而永远急切渲染——MD-9001 三日 1,700+ 次、MD-1003 秒级阻塞 65 次（最坏 4,489ms）。`isBigDocCv` 增加 `$` 定界符 ≥800（≈400 公式）密度旁路（阈值取两类生产样本间隙中段：170 公式零异常 / 551+ 公式持续阻塞）；减配档 `isBigDoc` 不按密度触发（不能靠密度关掉 KaTeX）。设置默认仍关——开启 bigDocViewport 即覆盖这批文档。+11 例 `memory.test.ts` 钉住「密度绝不触发减配」。
- **帧统计可见性门 + 窗口口径最坏值（中，检测器）**：最小化/整窗遮挡时 rAF 暂停，恢复首帧的「挂机间隔」被计成掉帧并顶高最坏值（日志里 5968ms「最坏」连日复读）；且 MD-9001 detail 的「本心跳窗内最坏」实取会话累计 max。修复：`visibilitychange`→hidden 清帧基线 + tick 内 hidden 短路；新增 `windowWorstGapMs / windowWorstInputLagMs`（心跳消费后复位），MD-9001/9003 改报窗口值（旧快照无窗口值回落会话值兼容）。
- **MD-4011 台阶型假阳性过滤（中，检测器）**：编辑器重建/整篇上屏的一次性 DOM 台阶完全落在 15 分钟窗前半时，尾段平稳却被连报「持续增长」（09-25 同文档 72 连报同一 gain=56650）。增加尾半窗仍在增长（≥1/4 斜率）条件；线性泄漏尾半窗斜率恒为全程一半，不受影响。
- **MD-5012 空 src 噪声过滤（低，检测器）**：无 URL 的元素 error 事件（style-mod 注入的 `<style>`、空 src img）不可归因不可行动，曾以「资源加载失败：style 」空转刷屏 27 条；现在要求 src 非空。
- **云同步删除跨盘根修（高，正确性）**：`trashMove` 把工作区文件 rename 进 `<app-data>/sync/trash/`——工作区（E:）与 app-data（C:）跨卷时 rename 必败，09-22/23 生产日志 517 连报「删除失败：failed to rename old path …」。抽出 `moveFileWithFallback`：rename 失败回退 copy（Rust `local_copy_file`，字节不经 JS）+delete；copy 失败抛出不删源（绝不先删后拷）。+3 例单测（同盘直达/跨盘回退/copy 失败保源）。
- **未改代码的日志结论（留档）**：① panic.log 1 条 tao-0.35.3 退出期「cannot move state from Destroyed」（上游窗口库关窗竞态，应用无害，升级 Tauri/tao 时自然带走）；② MD-1001 ghost 滚动 47 次集中在一个文档（41-42px 往复，疑滚动锚定与告警卡开合互动），视口档落地后观察是否消失；③ MD-4001 堆增长 4.2MB/分仅 1 次（窗口内重建余波候选），不构成行动依据。
- 质量矩阵：vitest 926 → **942**（+16：memory 11 + devAnomaly 2 + moveFileWithFallback 3）；tsc 0 错；eslint 0 错 0 警。默认设置零变更（bigDocViewport 仍默认关，`docs/proposal-bigdoc-viewport-auto.md` 已更新密度档证据待拍板）。

## Unreleased（2026-09-24 第三轮大文档性能 + 打包版修复——v4.18.0）

- **打包版 CSP 根修（高，正确性，6bc1517）**：打包版 CSP 注入 nonce 致行内样式失效 → KaTeX 块公式整体塌陷（母题：公式显示为源码/竖排堆叠）。根修注入逻辑，块公式恢复。
- **Typora `$$` 收尾探针 v2（高，正确性，f4ef4f0）**：公式体内孤立 `$` 不再被收尾探针吞掉整篇文档（此前会把 `$$...$$` 后的全部内容折进一个公式块）；压测 fixture 重新生成并复测全轮。
- **大文档 1MB 档系统性卡顿优化（本轮主体，7 commits）**：结题报告 `docs/large-doc-perf-report.md`（G1-G7 全表 + 归因剖面）。
  - S1 顶层块粒度增量序列化（1dcc518）：保存/搜索/脏标签 O(doc)→O(变更块+拼接)；Ctrl+S 与搜索计数长任务归零（原 662/694ms）。
  - R1 行内公式视口懒渲染（7c88898）+ R1b 渲染泵四连修复（876a18d/5624316/bb2ddbd/60e3388）：打开墙行内侧——大文档视口档打开 7.0s→5.5s；滚动静止门控+帧预算+双门控（体量+bigDocViewport）+用户输入源门控，修公式密集档滚动回归。
  - R2 cvMemory 停顿重建分片（9407f44/7625db8）：停顿重建 300-500ms 单笔 → 8ms idle 切片；打字停顿窗 max 662→207ms。
  - R2b 预热让路用户滚动（dc733c1）：滚动窗口内预热不派发批次；滚动 p95 760→82ms。
  - I1 sv 模式每键全文摊平改脏标记（4721404）：O(doc)/键 → 停顿一次取串。
- **门禁**：G1-G5 达成 4 项（G2 打字 448-536ms 未达 ≤360，附 I5+装饰 diff 归因剖面）；G6/G7 零回归（终测滚动 B/A on 0.82 / off 1.00；拖选 -79%、点公式 -88%）。903 vitest / cargo / tsc / eslint / coverage / build 全绿。
- **提案（未合入默认行为）**：≥1MB 自动开启 bigDocViewport（`docs/proposal-bigdoc-viewport-auto.md`，待拍板）。
- 版本四处对齐 4.18.0（package.json / Cargo.toml / tauri.conf.json / app.json5 versionCode 1001800）。

## Unreleased（2026-09-22 修复发版：静态管线 KaTeX 双实例错位根修——v4.17.1）

根因取证与独立复核全链见工作流报告（证据 `.workflow/task1-forensics/`）：

- **F1 katex 双实例错位根修（高，正确性）**：rehype-katex 7.0.1 声明 `katex:^0.16.0` 不被顶层 0.18.4 满足 → npm 结构性嵌套 katex@0.16.47，静态管线（AI 面板/批注弹窗/导出再渲染）产出旧类名 DOM（`strut/base/sizing`），而全应用只加载顶层 0.18.4 CSS（`katex-strut/katex-base/katex-sizing`，旧类选择器 0 条，两版镜像互补）→ strut `display:inline-block`、`.base`、121 条 sizing 字号规则整体失效，分数 vlist 结构坍塌（截图症状：分子消失/分数线贴分母/上下标错位）。修复：`package.json` `overrides: { katex: "0.18.4" }` 单实例化 + 直接依赖收紧精确版。附带：`\ce{}`/`\pu` 在静态管线恢复渲染（mhchem 注册实例与渲染实例合一，此前从未生效过）；`\tag` 编号类名 `tag→katex-tag` 归一。回归守卫 `mathKatexDedupe.test.ts` 12 例（strut 类名前缀断言防再错位）；数学套件 90/90；编辑器路径 103/103 块逐字符干净未受影响。错位自 init 即存在（非新引入），"最新版本才出现"的感知源于 v4.12.1 Typora 双行 `$$` 根修让此前不渲染的公式真正进入（塌掉的）静态渲染。
- 版本四处对齐 4.17.1（package.json / Cargo.toml / tauri.conf.json / app.json5 versionCode 1001701）。

## Unreleased（2026-09-21 第 5 批：快赢批 + 插桩门控/lazy + 后端圈禁 + types 拆分 + App.tsx 首块拆分——v4.17.0）

第四批审计与路线图见 `docs/optimization_report4.md`（本批为其 §六第五批路线图 1/2/3/4 条的落地，实测与新审计 `docs/optimization_report5.md`）：

- **Q1 devMode 插桩发射侧门控 + 诊断面板 lazy（高，性能）**：① 新增统一谓词 `diagRecordingOn()`，sysDebug/annoDebug/ipcTrace 的发射函数（sysEmit/sysCount/annoEmit/annoCount/tracedIo 遥测）函数头早退——settings.devMode=false 时生产热路径不再付参数组装与栈帧成本（tracedIo 只短路追踪、被包装 IO 照常执行；scrollDebug/opDebug/cvMemory/devAnomaly 经逐个核对存在生产行为依赖，保留原样并留档理由）；② AnnoDiagnostics/DevAlerts 改 React.lazy + Suspense（具名导出 `then(m => ({default: m.X}))` 适配），移出主 chunk 9.4KB。
- **Q4 types.ts 拆分（中，可维护性）**：899 → 523 行只剩纯类型（24 个 interface/type，无运行时导出、无 re-export）；运行时迁 `src/defaults.ts`（346 行：DEFAULT_SETTINGS/FONT_PRESETS/MONO_FONT_PRESETS/SYNC_PROVIDERS/isDarkTheme 等 12 导出）与 `src/settingsNormalize.ts`（63 行：normalizeSyncSettings/pickEditorSettings）；消费方 11 文件 import 迁移；types.test.ts 拆 defaults.test.ts ×6 + settingsNormalize.test.ts ×10（先对旧实现跑绿再搬家）。"from types 必是类型"心智模型成立。
- **Q2 App.tsx 首块拆分（高，结构债偿还 1/4）**：菜单/快捷键层（dispatchMenu 264 行 switch + Rust menu 事件监听 + 全局快捷键 effect + execOnEditor）抽为 `src/hooks/useMenuCommands.ts`（536 行）；App.tsx 3,269 → 2,913 行（本批净减 356）；diff 校验与 HEAD 逐字节等价（依赖数组、case 顺序、preventDefault 语义一字未动）。
- **Q9 Rust 路径圈禁（低→中，纵深防御）**：`trash_file`/`local_copy_file` 强制"运行时 fs scope（grant_fs_scope 授权根 ∪ 拖放自动授权）∪ appData"圈禁 + `..` 组件一律先拒；`to` 不存在走词法判定；UNC/verbatim 路径 fail-closed；+3 cargo 单测（合法通过/`..` 逃逸拒绝/圈外拒绝）。
- **Q8 FlashcardModal overdue 时区混比（中，正确性）**：逾期判定右式从 UTC epoch 日序（`Math.floor(now/86_400_000)-1`）改本地日序 `dayOf(now)-1`，与 dueDay 口径统一——UTC+8 下逾期 1-2 天的卡恢复正确标记；+1 边界用例（today−2 标 / today−1 不标，任何时区稳定）。
- **Q6 侧边栏错误边界（中）**：`.sb-panel` 全部侧栏面板（FileTree/Outline/RecentList/WorkspaceSearch/LinksPanel/AnnotationList）整体包 `<ErrorBoundary key={sidebarTab} label="侧边栏">`——侧栏崩溃不再整窗白屏，与既有"面板级边界"分级策略对齐。
- **Q11 SettingsModal 组件测试（中，测试覆盖）**：22 例（10 分区导航 + 9 条改值→应用链路 + 云同步三重保存校验 + localhost 豁免 + 测试连接真实 syncConfigPayload/parseSyncError + 排除路径恢复 + 关闭语义与草稿生命周期），SettingsModal 行覆盖 81.65%；组件覆盖 12.26% → 17.58%。
- **Q12 coverage 防回退阈值（低，工程）**：vitest per-glob thresholds——`src/lib/**` lines ≥55、`src/components/**` lines ≥12（基线略下方防抖动），全量 coverage 实跑验证通过。
- **G3 scripts checkJs 清债（低，工程）**：scripts/ 六脚本 tsc -p tsconfig.scripts.json 111 错 → **0 错**（纯 JSDoc 注解，零 @ts-expect-error）；sigv4 oracle 21 向量与 mirror-check 5 对指纹复验一致（make-icons 产物 md5 逐字节不变）。
- **Q5/Q13 决策与流程（低，文档）**：`docs/decision-records.md` DR-001（界面语言保持中文单语，i18n 推迟至两大拆分后）；runbook 增"桥协议三方核对"清单（Registry ↔ platform/types ↔ harmony/README，首次核对 45 条命令 0 孤儿）；修正 README S3 命令数漂移（"六命令"→"八命令"，v4.16.0 P6 遗漏）。
- **Q7 裸 catch 注释纪律（App 侧清零）**：App.tsx 全部 16 处 `catch {` 带注释（补 3 处）；useMenuCommands 迁移随带 1 处。全仓 244 处基线不变，余量留第六批与 Q3 拆分同期。
- 质量矩阵：vitest 841 → **870**（+29：SettingsModal 22 + flashcard 1 + normalize 16 − 重组 10）；cargo 24 → **27**；hypium **15/15**；tsc 0 错；eslint 0 错 0 警；clippy -D warnings 0；sigv4 oracle PASS；mirror-check 5 对 PASS；`hvigorw assembleHap` PASS；`npm run build` PASS。**coverage：总行 34.78% → 36.38%（lib 59.35% / components 17.58% / hooks 4.32%——useMenuCommands 536 行 0 覆盖入分母，第六批 V1 垫测试）**。
- 性能（1MB 文档七场景 ×3 轮，同法同 fixture）：打字 p95 **88/96/96ms**、max ≤104ms、长任务 0（历史最优带）；点击 p95 88–96；打开 2,934–3,454ms（方差带内，r1 冷启动索引长任务 2,255ms 一次性）；滚动 p50 6 / p95 35；undo 收尾恢复原文——本批（门控+lazy+拆分）对热路径零回归。
- 版本四处对齐 4.17.0（package.json / Cargo.toml / tauri.conf.json / app.json5 versionCode 1001700）+ site/index.html 三处版本标记。

## Unreleased（2026-09-20 第 4 批：鸿蒙性能/正确性收尾 + 组件测试设施落地——v4.16.0）

第三批实施记录见 `docs/optimization_report3.md`（本批为其 §八路线图的完整落地，实测报告 `docs/optimization_report4.md`）：

- **W8 UriMapper 沙箱路径拼接真修（高，鸿蒙数据正确性）**：`resolve('/AppData/<rel>')` 的 `sandboxPath` 缺 `/` 分隔符——回收站实际写到 `<filesDir>trash`（filesDir 同级畸形目录）而 `cleanupTrash` 清理 `<filesDir>/trash`，两处永不相交 → 回收站永不清理、日志等 /AppData 路径全部错位。report3 记为"CLI 环境测试失败"的 3 例基线实为该真 bug（本批修复后 hypium 15/15 全绿，第 3 例为用例自身期望构造 bug 一并修正：mountRoot 按原样存储根 URI，encodeURIComponent 只作用于 rel 段）。存续期（4.13.0–4.15.x）畸形回收站由 `migrateLegacyTrash` 启动一次性搬入正确位置（30 天策略自然回收）。
- **W6 cleanupTrash 递归删除补齐（中）**：目录条目原 `fs.rmdirSync` 单删，非空目录必抛被吞 → 回收站目录条目只增不减；改后序递归整棵删（`removeTreeReal`）。
- **N8 鸿蒙 TaskPool 迁移（中，性能）**：WatchManager 全量快照扫描（≤5000 条 statSync × 每 2-5s 一轮）移出 ArkTS 主线程——`@Concurrent scanTree` 在 taskpool 工作线程以真实路径遍历（虚拟/真实双栈），主线程仅剩结果 Map 重组；目录读取失败仍整轮跳过、单条目 stat 失败跳过、超限丢弃本轮——语义与旧版逐条对齐。ArkTS 约束实测留档：@Concurrent 只能引用 import 绑载与 @Sendable 类，且 @Sendable 字段须 sendable 类型（collections.Array），类必须独立模块。
- **P6 鸿蒙 S3 文件通道（中，内存/稳定性）**：新增桥命令 `s3_put_file {cfg,key,path,mtimeMs?}` / `s3_get_file {cfg,key,path}`——上传/下载字节在 ArkTS 桥内经 FileManager 虚拟路径直读直写，对齐桌面 Rust 直读直写语义；前端 `s3PutFile/s3GetFile` 鸿蒙分支退役 readFile→btoa→s3_put 三重编码链（50MB 文件 WebView/桥两侧各 ~1.33x+ 内存放大归零）。get/put 核心抽 `getObjectBytes/putObjectBytes` 共用（原两份逐行重复的 HEAD 校验+上限+PUT+HEAD 回读收口）。
- **N16 closeWindow ack 协议（中）**：鸿蒙关窗从"盲等 1.2s 杀进程"改为 ack 协议——广播 `window-close-requested` 后等前端 `app.closeWindowAck {ok}`：收尾完成立即终止（快路径不再盲等）、用户取消不终止（返回 false 经适配层回执）、8s 超时按确认兜底；`flushDirtyTabs` 的 3s 落盘上限首次被关窗窗口完整覆盖（原先 1.2s 必截断）。`PlatformWindow.onCloseRequested` handler 签名放宽 `void | false`，Tauri 端包装丢弃返回值（preventDefault 同义）。
- **测试设施落地（高，长期收益）**：网络恢复后安装 @testing-library/react + jest-dom + @vitest/coverage-v8 + @types/node；vitest include 扩 `.test.tsx`（jsdom 经文件头 docblock 按需启用）；`@types/node` 的全局污染用 `types: []` 隔离 + 计时器类型改 `ReturnType<typeof setTimeout>`（跨环境安全）。**组件测试从 0 → 44 例**（QuickSwitcher ×9 / CitationPicker ×9 / FileTree ×8 / FlashcardModal ×9 / QuickSwitcher 纯逻辑既有 ×4 + s3 文件通道改造 ×2 等）。
- **N19 PickerShell 抽取（低）**：QuickSwitcher/CitationPicker 约 120 行重复外壳（overlay+键盘导航+scrollIntoView+延迟卸载+聚焦定时器）收进 `PickerShell.tsx`，两消费者各 -41 行，DOM 逐字节不变。
- **N20 插件断言收口（低）**：25 处 `as unknown as MilkdownPlugin[]/Plugin` 收进 `src/lib/pluginCast.ts`（`asMilkdownPlugins` + 泛型化 `asRemarkPlugin`——unified `.use()` 的 settings 元组推断需要）。
- **N21 FileTree 键盘可达（低，可达性）**：WAI-ARIA tree 模式最小子集——roving tabindex（焦点行派生：焦点行→activePath 行→首行）+ ↑↓←→/Enter/Home/End 事件委托（输入框/按钮守卫）；focusedPath 只驱动 tabIndex 不与选中耦合，行级 useSyncExternalStore 订阅保 memo 性能。
- 质量矩阵：vitest 806 → **841**（+35）；cargo **24**；hypium **15/15**（基线 3 失败清零）；tsc 0 错；eslint 0 错 0 警；clippy -D warnings 0；sigv4 oracle PASS；mirror-check 5 对 PASS；`hvigorw assembleHap` PASS；`npm run build` PASS。**coverage 基线（N32 首次量化）：总行覆盖 34.78%（lib 57.01% / sync 84% / platform 76.19% / components 12.26%）**，`npm run test:coverage` 入列脚本。
- 性能（1MB 文档七场景 ×3 轮，与 batch3 同法）：打字 p95 三轮全 **88ms**（batch3：96/392/96）；打开 2,910–3,458ms（方差带内）；滚动 p95 30–36ms；打字/滚动期长任务 0——本批对热路径零回归。
- 版本四处对齐 4.16.0（package.json / Cargo.toml / tauri.conf.json / app.json5 versionCode 1001600）。

## Unreleased（2026-09-19 第 3 批：鸿蒙删除/回收站语义根修 + 前端订阅正确性 + CI 补强——v4.15.0）

第二批实施记录见 `docs/optimization_report2.md`（第三批 26 项，全部附证据与复核，实测报告 `docs/optimization_report3.md`）：

- **N2 鸿蒙递归删除（高）**：`FileManager.remove` 此前丢弃 `recursive` 参数，删非空目录必失败（与桌面端跨端行为差异）。新增 `removeTreeVirtual` 后序递归删除（复用 copyTreeVirtual 遍历骨架 + UriMapper 编解码），`recursive=false` 与文件目标行为不变。
- **N13 回收站跨边界回退（中）**：trashFile 复制后删原件的裸 `rmdirSync/unlinkSync`（抛裸 BusinessError 被桥层归为 E_INTERNAL 掩盖真相）改为 BridgeError 包装；失败时清理已复制的回收站副本（清理失败不掩盖原错误）。
- **N3/N4/N14 前端正确性**：FlashcardModal 订阅-记忆化脱节修复（索引/进度变化现会重算到期清单；伴随修正评分跳卡回归——被评卡原位保留才手动前进）；QuickSwitcher trimRoot 字符下标误作数组下标修复（深层路径恢复显示）；RecentList loadRecent 补 catch。
- **N11/N12/N15/N17 健壮性**：saveAs 失败补状态栏提示（与 save 对齐）；FileTree 通知定时器补卸载清理；WikiLinkSuggest 键盘回调过期闭包修复（ref 镜像 + dedupe 比条目内容）；`isDarkTheme()` 谓词单一事实源（types.ts，App/MarkdownText 两处三连枚举收编，7 主题断言测试）。
- **N18/N9/N10 vaultIndex**：rewatch 仅随 roots 变化（excluded-only 变化不再全量拆重建 watch）；excluded 扩大后被排除文件剔出索引；`entries()` 缓存快照 + Object.freeze（全仓消费点核实无就地 mutate，bump 失效）；AnnoDiagnostics 事件合并 useMemo 化（3×300 环形缓冲不再每次渲染重排）。
- **N6/N24/N25/N26/N28 鸿蒙桥**：openExternal scheme 白名单对齐桌面口径（http/https/mailto，E_ARGS 拒绝）；windowToggleMaximize 真双向（`recover()`——注意 `restore()` 语义是"从最小化恢复"，SDK 22 无 windowStatusType 实时查询，用桥内布尔）；keyOf/parseCfg 参数错误改 E_ARGS + 前置校验；hilog 域统一 0x0D01。
- **N8/N27 鸿蒙性能/正确性**：statOf 三连系统调用（open+stat+close）改 `fs.statSync(path)` 直调（WatchManager 轮询成本降 ~3×；TaskPool 迁移遗留）；appendLog 轮转判据改 UTF-8 字节数（与 Rust 语义对齐，中文不再偏早触发）。
- **N7/N29/N30/N31 CI/发布链**：pages.yml 四个 action 全部钉 40 位 SHA + 部署前过 ci.yml 门禁 + 最新版本号注入（下载链接不再漂移 404）；ci.yml 加 `permissions: contents: read` + windows-latest Rust job（secrets.rs 平台门控代码首次进 CI 编译）+ `npm run build` 门禁。
- **N22/N23 鸿蒙测试与镜像守卫**：hypium 新增 9 用例（parseStreamChunk/mergeToolCallDeltas/finalizeToolCalls/validateKeyError/mapStatusError/xmlDecode/stripEtagQuotes，9/9 PASS；parseListXml 因本地单测宿主 kit stub 遗留真机）；新增 `scripts/mirror-check.mjs` SigV4 双侧镜像守卫（5 对函数指纹比对，单侧改动即 FAIL，已接进 ci.yml）。
- **N5 签名口令**：hap-sign-tool 经反编译确认不支持口令文件/stdin（仅 argv）——保留 argv 但失败路径全通道脱敏（message/stdout/stderr/cmd→"******"）+ windowsHide；泄漏向量实测复现并验证修复。
- 复核：3 个对抗复核（workflow-reviewer）17 项确认 / 0 驳回 / 1 真回归（N3 跳卡，已修复）。
- 质量矩阵：vitest 797 → **806**（+9）；cargo **24**；hypium 6 → **15**（+9，9/9 实际执行 PASS）；tsc 0 错；eslint 0 错 0 警；clippy -D warnings 0；sigv4 oracle PASS；mirror-check 5 对 PASS；`hvigorw assembleHap` PASS（HAP 7825KB）；`npm run build` PASS。
- 版本四处对齐 4.15.0（package.json / Cargo.toml / tauri.conf.json / app.json5 versionCode 1001500）。

## Unreleased（2026-09-19 第 2 批：密钥入系统凭据库 + 安全/健壮性 15 项收尾——v4.14.0）

继第 1 批 24 项（见下）后的第二批实施（`docs/optimization_report.md` 未完成项），全部附回归测试与实测数据（`docs/optimization_report2.md`）：

- **S2 密钥系统凭据存储（安全）**：`aiModels[].apiKey` / `ragEmbedApiKey` / `sync.secretAccessKey|sessionToken` 不再明文写 `mditor.json`——Rust 新增 `secret_set/get/del` 三命令（Windows Credential Manager / DPAPI；`secrets.rs`，凭据永不入日志），store 保存时先入库、JSON 只留 `@keychain` 引用标记；加载时从凭据库水合（并行）；旧明文首启自动迁移并脱敏重写。非 Windows 桌面回退明文兼容路径并留 warn 诊断。实测：凭据 set+get 往返 p50 6.8ms / p95 11.1ms（200 次分布），启动水合并行 get 对打开时长无可测影响。真实凭据管理器往返回归 ×1 + 前端脱敏/水合/迁移/清空回归 ×5。
- **S6 CSP 收紧**：`img-src` 去掉明文 `http:`（堵阅读场景 IP 探测信道）；移除 `dangerousDisableAssetCspModification`（恢复 Tauri 对注入脚本的 CSP 自动加固；index.html 无内联脚本，经 dev 实例 + 基准冒烟验证）。
- **S10 导出二次消毒**：HTML/PDF/DOCX 三入口 + 公式栅格化容器在消费 `ctx.html` 前过零依赖 deny-list 消毒（`exportSanitize.ts`：script/iframe/object/embed/base/meta/link 元素、`on*` 事件属性、javascript:/vbscript: URL；保留 KaTeX/批注 data-*/颜色 style 等合法结构）。回归 ×7。
- **D6/D7 同步反馈**：时钟冲突与「时间接近」警告从沉底的 summary.notes 升级为状态事件 `notes` 字段，状态栏云图标 tooltip 直接可见；手动同步在「同步中」被合并时不再静默——留 `sync:busy` 诊断并重发 syncing 状态。
- **E2 面板级错误边界**：SettingsModal / AiPanel / FlashcardMaker 各自成界（新增「关闭面板」按钮，只损失出错面板不重载整窗），编辑区与未保存缓冲不再被顶翻。
- **E5 浮动 Promise 收口**：handoff 迁移、PendingFile 拉取、工作区三操作（添加/替换/移除根）全部 try/catch + `noteOpError`；工作区持久化失败回滚列表 + 状态栏提示（不再显示未持久化的工作区）。
- **E6**：`chat()` 响应形态异常改抛 `[MD-8004]` 类型化错误（此前返回 undefined，调用方 `.match()` 远离根因崩溃）。**E8**：Rust 三处 `resp.text().unwrap_or_default()` 静默空串改为映射传输错误。**E10/E11**：agent 工具成败判定由子串嗅探改结构化解析（内容含 `"ok":false` 字面量不再误报失败）；超长工具结果改字段级截断（输出保持合法 JSON），回归 ×7。
- **E12 S3 重试显式化**：object_store 默认 10 次/3min 对交互式同步过宽（坏 endpoint 卡 3 分钟才报错）——显式 3 次/60s：瞬时故障仍吸收、持续故障快速反馈。
- **P10 编辑器设置窄切片**：Editor（含 useMilkdown）消费字段盘点为 13 项切片 memo，无关设置变化（拖侧栏宽度等）不再打穿 memo 重渲染整棵编辑器子树；AiPanel 复核后消费字段过多不做切片（防类型洗白）。**P11**：启动/自愈等编辑器就绪由 `onReady` 回调通知，替代 80×50ms 盲轮询（时序确定性）。**E9**：`replaceImage` 失败、useMilkdown 构建链意外 rejection 补可观测痕迹；`// silent:` 约定落地（App.tsx 余 16 处裸 catch 留待第 3 批清点）。
- **G2 tsconfig**：启用 `noImplicitReturns` + `noImplicitOverride`（4 处修正）；`noUncheckedIndexedAccess` 实测 578 处 fallout，留待专门会话。**G3**：`scripts/`（签名/发布/SigV4 oracle）纳入 eslint（最小 Node 全局），抓出并修复 make-icons 2 处未用变量；build-harmony.mjs TDZ 隐患（isWin 声明晚于 detectJavaHome 引用）顺手修复。**G4**：site 死资产（promo-v4.5.0.png/html，1.6MB）与失效脚本 md1011-correlate-prod.mjs 删除；新增 `CONTRIBUTING.md`（构建/测试/patch-package/发布纪律）与 `mditor/patches/README.md`。**R3 部分**：`EMPTY_MARKS` 常量收敛 4 处重复字面量。
- 质量矩阵：vitest 778 → **797**（+19）；cargo 22 → **24**（+2，真实凭据管理器往返 + key 校验）；tsc 0 错；eslint 0 错 0 警；clippy -D warnings 0；sigv4 oracle PASS。运行时基准（1MB 文档 × 2 轮）：typing p95 88–96ms、open 2.9–3.5s、scroll 6/35ms、打字期长任务 0——与第 1 批后基线持平（本批为结构性收益，见报告对比表）。
- 版本四处对齐 4.14.0（package.json / Cargo.toml / tauri.conf.json / app.json5 versionCode 1001400）。

## Unreleased（2026-09-19：云同步真机首批修复——对象键跨设备收敛 + 全败可见性 + 双端出包根修）

真机首批验收（MatePad Edge + 阿里云 OSS）暴露的四个问题，全部修复：

- **跨设备键收敛（设计修正）**：对象键 = `<prefix>/<根目录名>/`，鸿蒙端根是虚拟 token（`/Docs/ws-N`），basename 是设备本地标识 → 两端键空间按构造不相交，「云同步」实际退化为每设备独立备份、永不收敛。新增 `resolveRemoteDir/fullPrefixOf`：平台层可覆盖远端目录名（鸿蒙经新桥命令 `fs.syncName` 取挂载时的真实文件夹名），**两端挂同名文件夹即配对互通**；remoteDir 参与 `remoteFingerprint`，换配对名 ⇒ 指纹失配 ⇒ 首同步重算（零删除动作），旧前缀对象自然成为孤儿而非误判「远端已删除」。桌面端零变化（回退 basename）。
- **桌面 PUT 全败（object_store 0.13 语义变更）**：`with_virtual_hosted_style_request(true)` 在 0.13 起要求**调用方把桶名拼进 endpoint**（builder.rs 注释原文），库不再自动前置——实际请求 URL 缺桶名 → 阿里云 404 NoSuchBucket，且 List 的 URL 构造不同幸存 →「测试连接通过、上传全败、状态栏假 idle」。修复 `s3.rs build_store`：vhost 模式手动插桶进 host（`vhost_endpoint`，含端口/basePath 处理 + 单测）；Rust 探针对真实桶 PUT/HEAD/DELETE 全通。
- **鸿蒙 S3Bridge 双 latent bug**（真机首跑即崩，此前hypium 未在设备执行、Node 镜像够不到）：① cryptoFramework `Md.update` 拒绝空输入——空 body 请求（GET/LIST/DELETE）的 payloadHash 直接抛 "update failed"，改用 NIST 空串定值（镜像断言 21 锁定）；② `createSymKeyGenerator('SHA256')` 算法名非法（应为 `'HMAC'`）——HMAC 签名链全灭。
- **鸿蒙 listFile 走 URI ENOENT**：`fs.listFileSync` 不支持 `file://` URI（open 系才支持）——工作区列目录全灭、文件树静默显示空、同步 SCAN-READFAIL。修复 `FileManager.listTargetOf`：URI 经 `FileUri.path`（+防御式解码）转真实路径再列。
- **全败可见性**：trigger 的 error 状态判定原要求根级失败（fatal）——纯单文件失败（如服务端逐条拒绝）显示「上次同步 xx:xx」假成功。放宽为「零成功传输且（根级失败或存在失败文件）→ error 红云」。
- vitest 758 → 778（键收敛 3 例 + 此前增量）；cargo 21 → 22；tsc / eslint / `hvigorw assembleHap` / `npm run tauri build` 全绿。真机端到端：平板上传对象实际落库 OSS（`mditor/C语言/`）。

## 4.13.0 (2026-09-14)（鸿蒙端功能补全：AI / 云同步 / watch / 回收站 / 富导出）

鸿蒙（ArkWeb 混合壳）自 v4.11 迁移以来五项能力处于禁用态，本版全部补齐到可用。统一接入模式：ArkTS 桥按 Tauri 命令原名注册 method → `HARMONY_CAPS` 翻 true → 前端硬门控解除 → 断言单测重写——前端业务代码（ai.ts / sync 引擎 / exporter / agent / rag）零改动或仅改门控，本地优先与零遥测不变。

- **AI（P2）**：新增 `AiBridge.ets` 四命令（ai_chat / ai_chat_stream / ai_chat_cancel / ai_embed），契约逐条移植 ai.rs——SSE 增量解码（多字节安全）、tool_calls 分片聚合、reasoning 双字段名、thinking 映射、取消登记表；流事件 `ai_stream_*` 载荷与桌面逐字一致。Agent / RAG 随能力自动点亮。
- **云同步（P3）**：新增 `S3Bridge.ets` 六命令，手写 SigV4（cryptoFramework）+ ListObjectsV2 聚焦 XML 解析；SYNC-XXX 错误格式 / validate_key / 50MB 与 10000 键上限 / HTTPS-only（localhost HTTP 例外）全量复刻。**签名实现经 AWS SDK v3 官方签名器（@smithy/signature-v4）20 向量完整 Authorization 比对核验**（`node scripts/sigv4-check.mjs`，纯函数与 ArkTS 逐行镜像）。前端 `isSyncSupported()` 解除鸿蒙门控，s3Get 适配 `{base64}` 二进制通道；同步引擎 66 单测零改动。
- **watch（P4）**：新增 `WatchManager.ets` stat 快照 diff 轮询（文件 mtime/size 对比——目录 mtime 预筛会漏掉「外部编辑当前文档」主场景，有意全量对比；5000 条目上限、2s/5s 间隔、引用计数去重、页面重载全清）；useFileWatcher / vaultIndex 自动点亮。
- **回收站（P5）**：`app.trashFile` 由永久删除改为应用回收站 `/AppData/trash/<epochMs>-<原名>`（跨边界 rename 失败降级复制后删原件），启动尽力清理 30 天前条目。
- **富导出（P1）**：`richExport` 点亮（LaTeX/DOCX/PNG 纯前端，桥依赖已具备）；PDF 待真机 spike（iframe print），保守维持隐藏。
- **多窗口（P6）**：spike 需真机，本轮设备未连接未执行——`multiWindow` 保持 false，两条候选路线与实施要点已写入 `harmony/README.md`（双败降级不算失败）。
- **跨平台文案 bug 顺带修复**：FileTree 删除确认硬编码「永久删除不进回收站」与桌面 v4.9 起的实际行为（系统回收站）矛盾——改为按能力×运行时分支（桌面=系统回收站可恢复；鸿蒙=应用回收站 30 天；无能力=永久删除原文），Agent delete_note 说明同步动态化（`fileOps.deleteConfirmLine/trashDestinationNote`）。
- 桥协议新增重载清理钩子（Bridge.onReload）：页面重载时在途 AI 流与全部 watcher 自洽取消。
- vitest 742 → 758；tsc / eslint / `hvigorw assembleHap` 全绿；版本四处对齐（package.json / Cargo.toml / tauri.conf.json / app.json5 versionCode 1001300）。真机验收清单见 `harmony/README.md`（开发期间设备未连接，全部待验）。
- **上架与发布链（同日追加）**：新增 `npm run release:harmony`（`scripts/release-harmony.mjs`：`hvigorw assembleApp` 项目级出 unsigned .app → hap-sign-tool 发布签名，发布密码走 `MDITOR_RELEASE_KEYSTORE_PWD` 环境变量不入库；`--build-only` 实测通过，产物在 `harmony/build/outputs/default/`）；CI `release.yml` 新增 harmony job（tag 时构建 unsigned HAP 挂 Release，CLT zip 直链走 `HARMONY_CLT_URL` repo variable，未配置自动跳过；支持 workflow_dispatch 预验证）；AppGallery 上架 runbook `docs/harmony-release.md`（发布证书/Profile 申请、ICP 备案路径与兜底、提审避坑）；隐私政策页 `site/privacy.html`（上架必需材料，首页页脚挂入口）。

## 4.12.3 (2026-09-13)（编辑器图片裂图根修：docPath 同步窗口）

用户装 4.12.2 复验截图：公式已正常渲染（Typora $$ 块解析修复生效），但独立成段的本地图片仍裂图。取证定位到编辑器侧最后一个根因：

- **根因**：`openPath`/`showDoc` 在 `setDoc`（React 异步提交）后**同步**触发 `onLoaded → setValue → loadMarkdownFull`，ProseMirror 图片节点视图当场创建并按 `docPath` 解析相对引用——此刻读到的 `fileApi.doc.path` 是**上一次提交的旧文档路径**（应用启动后首开为 null）。相对图片引用按上一篇文档的目录拼接 → asset 404；组件 bindAttrs 只在节点自身更新时重解析，于是永久裂图。前一篇文档恰好同目录时碰巧正确，即「有的文档好有的坏」。启动恢复标签路径（缓冲重放）反而不受影响。
- **修复**：useFile 的路径赋值流（newDoc/openPath/showDoc/saveAs/updatePath）同步写 docRef；FileApi 新增 `docPathSync()`（读 ref），Editor 的 `docPath` 闭包改用它。调用点零改动，其余 `.doc` 读者均在提交后读取不受影响。
- **取证备注**：crepe 的 imageInline 组件同样从 ImageBlock 特性配置取 `proxyDomURL`（inlineOnUpload ?? onUpload 同模式）——一处配置覆盖块级与行内两个视图，v4.12.1 的结论成立，无需新增配置。
- **回归锁定**：useFile.docPathSync 3 例（jsdom + React act，锁死「同步 tick 内 docPathSync 已新、.doc 仍旧」窗口）。
- vitest 739 → 742；tsc / eslint / build 全绿。


## 4.12.2 (2026-09-13)（Typora $$ 块解析根修：图片被吞 + 公式红字 · 取证驱动第二轮）

装 4.12.1 后用户反馈问题仍在。本轮先取证后动手：对用户真实文档（`E:/笔记/` 数学密集型笔记）跑应用自研管线，锁定第一轮未覆盖的真根因——**不是** resolveImgSrc/CSP 链路，而是 remark-math 底层的 micromark mathFlow 语法扩展不认识 Typora/Obsidian 式 `$$` 块。

### 根因与修复：Typora 式 `$$` 块（一个根因，双症状）

- **根因**：mathFlow 只认「`$$` 独占开/闭行」的 fence 形态。Typora 式贴邻块（`$$公式首行` 开、若干行后 `公式末行$$` 闭）会把首行内容当 fence meta **静默丢弃**、行尾 `$$` 永不闭合——块一路吞到 EOF 或下一个裸 `$$` 行，**图片/标题/正文全部进公式节点**（取证样本：信号与系统笔记 7 张图全灭、整页塌缩成一个 KaTeX 红字）。单行独立 `$$…$$` 另外落到 text tokenizer 成为**行内**公式，`\tag` 直接报红（“\tag works only in display equations”，物理实验报告 4 处）。
- **修复**：patch `micromark-extension-math@3.1.0` 的 math-flow（`patches/micromark-extension-math+3.1.0.patch`，dev/prod 双副本）：开行 `$$` 后的内容即公式首行；闭合认「行尾 `$$`（Typora）」与「整行裸 `$$`（经典）」两形态；单行 `$$x$$` 独立成块即为 display 公式；未闭合块到 EOF 且不再丢首行；段落内 `$$…$$` 保持行内语义（零中断行为变化）。编辑器与静态管线共用同一解析器，一处修复两表面生效。
- **已知行为变化**：① 独立成行的单行 `$$…$$` 从行内渲染升级为居中 display 渲染（Pandoc/Typora 语义，`\tag`/`\equation` 随之可用）；② 编辑器内编辑保存后 `$$` 块定界符会规范化为经典 `$$\n…\n$$` 形态（语义等价，Typora/Obsidian 均兼容）。
- **回归锁定**：`typoraMath.test.ts` 10 例（多行贴邻/单行 display/经典 fence/段落内行内/未闭合 EOF/列表与引用内/吞图回归/缓存键）。

### 修复：静态表面（AI 面板/批注弹窗）本地图片

- `renderMarkdown` 新增可选 `docPath`：markdown 里的本地图片引用（含 raw HTML `<img>`）经 `resolveImgSrc` 重写为可渲染 URL——与编辑器 proxyDomURL 同一语义；批注弹窗已接线（App → AnnotationPopover → MarkdownText），AI 回复等无文档上下文表面行为不变。processor 与 HTML 缓存键纳入 docPath（同内容异文档不串缓存）。
- `resolveImgSrc` 直通协议表补 `mditor-asset:`（鸿蒙运行时资产 URL 此前被误当本地路径拼接）；rehype-sanitize 协议白名单对齐应用 CSP（`asset`/`mditor-asset`/`data`/`blob`），本地重写结果不再被 sanitize 砍成空图。`renderMarkdownImages.test.ts` 6 例锁定。

### 新增：版本号可见（取证盲区）

- 设置新增「关于」分区（logo + 版本 + 简介），帮助→关于弹窗同源；`lib/appVersion.ts` 两级取值（运行时适配层优先，回退构建期内联的 tauri.conf.json version，`?raw` 引入），3 例单测。以后报障先看版本号。
- Tauri `devtools` feature 打开：release 包也可 Ctrl+Shift+I 取证（第二轮排障时 release 无 DevTools 只能靠猜的教训）。

### 取证备注（内容级，非应用 bug）

- 用户 `cmc/一元积分学习题集_CMC备战.md` L2754 源文件含损坏字节 ``（`pprox` 的 `` 成 BEL）→ 该处 KaTeX 红字为文档内容问题，需手工修复源文件。

### 工程纪律

- vitest 720 → 739（typoraMath 10 + renderMarkdownImages 6 + appVersion 3）；tsc / eslint / build 全绿；production 与 development 两份补丁副本分别经 Node 直跑与 vitest 验证语义一致。


## 4.12.1 (2026-09-13)（本地图片显示与公式渲染修复）

桌面版用户实测两大症状的根修：① 已有文档的本地图片不显示（裂图/空白）；② 正文金额/价格被误渲染成「公式渲染出错」红字、`\(\)` / `\[\]` 定界的公式不渲染。修复主体自 v4.10.1 起稿（未发布的 WIP），本轮补齐三个残留缺口后随本版发布。

### 修复：图片显示

- **本地图片引用清洗（v4.10.1）**：`resolveImgSrc` 此前对引用裸拼接——其他编辑器（Typora 等）写下的 `file://` 前缀、`?query`/`#fragment` 分隔符、percent 编码（`assets/my%20pic.png`、中文编码文件名）导致 convertFileSrc 双重编码或路径带锚点，图片 404。现在先经 `cleanLocalRef` 清洗、再 `normalizeLocalPath` 归一 `.`/`..` 段；HTML 导出链路 `inlineLocalImages` 共用同一份语义（此前导出产物同样 404）。行内图片与块级图片同链路（crepe 两个 node view 共用 proxyDomURL）
- **CSP `img-src` 放宽（v4.10.1）**：允许 `https:`/`http:` 远程图片直接显示（`connect-src` 未动，零安全面扩大）
- **回退保底 + 测试锚定（本轮）**：`convertFileSrc` 抛异常时 `resolveImgSrc` 回退原引用；新增 resolveImgSrc 全链路单测（直通类 / 相对解析 / `..` 归一 / 反斜杠 / 中文 / `file://` / 异常回退）

### 修复：公式渲染

- **宽松定界假公式三层防线**：remark-math v6 会把正文里两个无关 `$`（`价格是 $100，优惠 $50`、`范围 $1-$10`）误配成行内公式，渲染出一段 KaTeX 红字报错（「公式渲染出错」的高频来源）。① `remarkMathGuard`（v4.10.1）在 mdast 层把非法形态降级回字面文本（首尾空白 / 闭 `$` 后紧跟数字，对齐 cmark-gfm dollar_math；静态渲染、worker 预解析、编辑器 $remark 三链路同注册，`expectedPluginCount` 哨兵 +1）；② crepe patch 收紧 `mathInlineInputRule` 正则（v4.10.1）——输入规则绕过 remark，键入层就必须拒绝首尾空白的公式体；③ `mathLiveGuard`（本轮）ProseMirror `appendTransaction` 实时兜底——`$1-$10` 在键入瞬间仍会成型的假公式节点，于同一事务链降级回 `$…$` 字面文本（与 remarkMathGuard 同两条规则，往返稳定）
- **`\(\)` / `\[\]` 定界误伤防护（v4.10.1）**：LaTeX 定界符与 markdown 转义同形——`a\[1\]`（转义方括号）、`\[文字\]\(链接\)`（整对转义链接）等三类人写转义不再被改写成夹在文字里的假公式；真公式（定界符前是空白 / 行首 / 标点 / CJK）照常归一化
- **行内公式宏支持（本轮，crepe patch）**：`katexOptions.macros` 此前只达块级公式预览，行内公式 toDOM 只传 `throwOnError: false`——使用了自定义宏的行内公式必然 KaTeX 报错（v4.6 已知限制）。patch 以模块级桥接把 create-time 配置透传给行内渲染（`throwOnError` 保持不可覆盖）
- **AI 写回/插入定界归一化（本轮）**：整篇载入会做 `\(\)`→`$ $` 归一，但 AI 写回路径此前直接插原文——AI 面板里渲染正常的公式，插入文档后变回原始文本（AI 是 LaTeX 定界符的最大来源）。7 个写回入口（全部应用 / 选区应用 / 插入光标 / 插入选区后 / insertValue / updateValue / 流式收尾）统一先过 `normalizeMathDelimiters`（幂等；写入侧归一，baseline 不动）

### 工程纪律

- vitest 695 → 720（mathLiveGuard 15 + resolveImgSrc 10 新增）；tsc / eslint / build 全绿
- 鸿蒙侧不受影响：`resolveImgSrc` 的清洗发生在 `convertFileSrc` 之前，两平台共享

## 4.12.0 (2026-09-13)（自带 S3 兼容对象存储的双向云同步）

按 `PROMPT-cloud-sync.md` 完成 v1 全量：设置分区（端点/桶/密钥/前缀/方向/冲突策略）、状态栏同步指示器、菜单「立即同步」；前端引擎 `src/lib/sync/`（远端清单 + 本地变更 → 4 态×5 态判定矩阵、路径忽略、触发器、状态机）+ Rust 侧 `src-tauri/src/s3.rs`（6 命令，object_store 0.13/ring，base64 上传通道）。冲突默认双侧字节比对；>50MB 超限键「冻结」不参与判定（防单侧超限误删对端，有防误删红线单测）。同步链路零 CSP 变更。

## Unreleased（鸿蒙 PC 版迁移 · ArkWeb 混合壳 · 核心 MVP）

与 Windows 版共享同一份 React 前端，新增鸿蒙（HarmonyOS PC）平台：前端平台适配层 `src/platform/`（tauri/harmony/browser 三运行时）+ `harmony/` ArkTS 原生壳（JSBridge 四域：fs/dialog/store/app）。桌面版行为零回归（582 用例全绿、构建链路不变）。

### 新增

- **平台适配层 `src/platform/`**：25 个文件的 `@tauri-apps/*` 直接调用全量收敛，业务代码零 Tauri 依赖；运行时检测（Tauri 注入标记 / 鸿蒙 document-start 注入标记），浏览器预览显示明确提示条替代静默失败
- **鸿蒙工程 `harmony/`**：ArkWeb 壳加载 rawfile 前端；WebMessagePort JSON-RPC 桥（未注册方法统一 UNSUPPORTED）；UriMapper 虚拟路径（`/Docs/<token>` 工作区 + `/AppData` 沙箱，URI 权限 persistPermission 保活）；`mditor-asset://` 本地图片供源；设置/最近文件与桌面版同一份 `mditor.json` 格式
- **`npm run build:harmony`**：一条命令 vite `--base ./` → 拷贝 rawfile → ohpm → hvigor 未签名 HAP（全程 commandline-tools，不依赖 DevEco Studio）
- **MVP 不做清单的能力守卫**：AI（面板发送提示「鸿蒙版暂不支持 AI（规划中）」，配置可保存）、多窗口、文件监听（软降级）、回收站删除（永久删除 + 确认文案注明）、PDF/PNG/Word/LaTeX 导出（菜单按能力隐藏，仅保留 HTML）、自绘窗口三键（鸿蒙系统窗口管理接管）

### 已知限制

- 无签名证书时只能产出未签名 HAP（真机部署需 AGC 调试证书，步骤见 `harmony/README.md`）；`fs.listFile` 对授权 URI 的目录遍历、`postMessage` 端口投递等真机行为待联调清单核验
- hypium 本地单测已编写并随 ohosTest 目标编译；CLI 无测试宿主，执行需 DevEco Studio 或真机

## 4.10.0-beta.2 (2026-09-06)（现网日志根修：表格视图整批重建 / 文档切换交叉淡化）

以两份现网诊断日志（正式版 + 开发版，截至 09-02）为输入的全量异常分诊：9 个异常码中 6 个确认已在 4.6.2 根修（视图残留 / DOM 增长 / watch 命令 / 未捕获异常等），唯一存活根因为 MD-1011 残余——修复它即同时消解下游 MD-1002/1001/1003/9001。分诊与定罪报告见 docs/overhaul/5-tableview.md。

### 修复

- **表格视图整批重建（MD-1011 残余，性能根因）**：`@milkdown/components` 7.22.1 的 `TableNodeView.update()` 语义反转——ProseMirror 契约里返回 `false` = 「销毁重建视图」，而它在新旧节点**完全相同**时返回 false。触发链：内容相同本可零成本复用，但装饰（cvMemory 学习尺寸/预热区间）一变即落入位置回退调用 `spec.update` → 上游返回 false → `recreateWrapper` 把子 DOM 移植进新壳、旧壳留空（线上 `<div.milkdown-table-block ×0>` 空壳指纹），每个新壳重挂一个 Vue app：单批最高 -199/+199 顶层替换、~3 秒 20 波，并级联视口位移（MD-1002）、ghost 滚动（MD-1001）、主线程阻塞（MD-1003）。patch-package 补丁改为保留视图、装饰原位补在同一包装器；双重回归守卫：`tableBlockPatch.test.ts` 源锚点 ×3（防 npm ci 丢补丁 / 升级冲突静默回退）+ `md1011-regression.test.ts` F6 行为级用例（装饰开关复现触发路径，红腿指纹与生产一致）
- 全量核对同库其余组件（code-block / diff / image / link / list-item）：`update()` 语义均正确，table-block 是唯一反转者

### 新增

- **文档切换交叉淡化**：切换期间编辑区内容随加载条「退场-到达」——旧内容 160ms ease-in 退暗至 0.5（与侧栏退暗同一视觉语言），内容替换发生在暗态下（无跳变可感），新内容 220ms ease-out 复亮。纯 CSS 类切换零 JS 工作；只过渡 opacity（合成器驱动，大文档重解析阻塞期照常播放）；「无」档与 prefers-reduced-motion 双保险豁免（保持 opacity 1 并撤 transition，避免一帧闪暗）

### 工程纪律

- 分诊报告 docs/overhaul/5-tableview.md（异常码 × 版本 × 最后复发时刻的存活判定矩阵、五步定罪链、A/B 红绿数据、复测路径）
- vitest 578 → 582（源锚点 ×3 + 行为级 F6 ×1）；build ✓ / eslint ✓；零新增依赖

## 4.10.0-beta.1 (2026-09-06)（美学升级：令牌体系 / 原子化 / 动效范式）

系统性视觉层重构，行为零变化（无 TSX/TS 改动、无交互流程变化、动效三档设置原样）：所有视觉属性收敛到唯一令牌来源，重复样式收敛到原子层，动效按「安静地精致」四范式统一。审计与落地报告见 docs/aesthetic-audit.md、docs/aesthetic-report.md。


### 令牌层（阶段 1）

- 动效四档时长：`--dur-fast` 120ms（悬停/按下/弹层）、`--dur-base` 220ms（面板/模态）、`--dur-exit` 160ms（退场 = 进入的 70-80%）、`--dur-slow` 340ms（主题切换）；缓动三曲线 `--ease-out/--ease-in/--ease-spring`；102 处散落时长、5 种曲线全部收敛
- 间距阶梯 `--space-1..4`（4/8/12/16px）；阴影补中档 `--shadow-md`（五主题各自定义，深色更深）；z-index 19 档语义阶梯（值不变只命名，消除互相压盖隐患）
- global.css 头部令牌速查表重写（圆角收敛映射 / 同心原则 / 字号特例 / 层级阶梯）

### 原子化（阶段 2）

- 「Atoms / Molecules」区块：`.popover`（8 弹层容器）、`.input`（19 输入框 + 9 处重复 focus 规则删除）、`.btn-solid`（10 主按钮 + 8 处重复规则删除）、`.menu-item`、`.chevron` 去重；B13 焦点环组补齐 11 个缺失键盘焦点的交互件
- 孤儿值清零：圆角 17 处、阴影 4 处、z-index 24 处、铬层字号 30 处全部改走令牌（特形保留并注释：胶囊/圆/气泡尾角/发丝线/色板 ring/vendor 200）
- v4.7 知识功能区（快速切换器/双链/引用/闪卡/RAG）整体并入令牌体系——深色主题下弹层阴影从此随主题加深（原为固定黑色）

### 动效（阶段 3）

- 范式对号入座：Popover（右键菜单/批注/选区工具栏：scale+fade+锚点 transform-origin）、Dropdown（双链补全新增 drop-in：translateY+fade）、Modal（进 220/退 160）、Panel（侧栏/AI 面板 220，退场加速）、反馈缩放统一 fast+ease-out
- **修复**：闪卡复习浮层 `.fc-overlay` 引用不存在的 `modal-in` keyframes（笔误），入场动画自 v4.7 从未生效 → 修复生效
- 性能红线：`transition: all` ×2 拆白名单；resizer 悬停 height 过渡改 scaleY；fc-card 阴影过渡改 transform 抬升；`.sel-submenu` 常驻 will-change 移除（不再常占合成层）
- 死代码：annotation.css `[data-motion="off"]` 选择器修正为实际的 `none` 档；Agent 卡片/审阅卡片的 chevron 重复规则删除

### 工程纪律

- `prefers-reduced-motion` 与「无」档全局 kill switch 原样保留（全部动效压至 0.001ms）
- 基线 lint 修复：eslint ignores 补 `perf/`（性能脚本目录遗漏）、`no-unused-vars` 配 `_` 前缀豁免——存量 125 错误全在 lint 范围外文件
- build ✓ / vitest 578 ✓ / eslint ✓；零新增依赖
- 明确不做（防镀金）：QuickSwitcher 逐项 stagger（列表随打字重挂载会反复重放）、高亮块 transform 游移（需结构改造）、间距存量全量扫替（与阶梯同值，零收益扰动）

## 4.9.0 (2026-09-05)（AI Agent：工具调用 / 批量整理 / 改动清单审阅）

AI 面板从「纯对话」升级为可选的 **Agent 架构**：面板顶部新增「对话 | Agent」分段开关（选择持久化），Agent 模式下 AI 能真正检索、读取、编辑、新建、重命名、删除笔记并支持批量整理。普通对话模式行为与改造前完全一致（请求体逐字节不变，见 Rust 单测锚点）；全部改动先暂存内存、经「改动清单」审阅后才落地。零新增 Rust / npm 依赖（trash crate 因网络不可达改用规格书备选方案：Windows PowerShell 回收站 API）。

### 新增

- **Rust tool calling 管线**：`ChatMessage` 可选 `tool_calls` / `tool_call_id` 字段（`skip_serializing_if` 保证旧消息序列化逐字节一致）；`ai_chat` / `ai_chat_stream` 新增可选 `tools` 参数透传（None 时不发送该键）；SSE 流式 `tool_calls` 分片增量聚合（按 index 分组、id/name 取首非空、arguments 拼接）+ 新事件 `ai_stream_tool_calls`（仅 `finish_reason == "tool_calls"` 发射一次，[DONE]/EOF 补发安全网兜住漏发 finish_reason 的兼容实现）
- **前端 Agent 核心（`src/lib/agent/` 五模块）**：`types`（AgentMessage / ToolDefinition / ChangePlan 等）、`tools`（10 工具注册表 + 安全边界）、`loop`（runAgent 主循环，上限 12 轮、到顶强制收尾轮、tools 不支持自动降级普通对话并提示、arguments 非法 JSON 回传自纠）、`prompt`（Agent system prompt：路径 + 大纲 + 短文内联 + 工作区根）、`apply`（ChangePlan 应用：部分勾选重算 + 应用时二次校验 old_text）；`lib/ai.ts` 新增 `agentChatStream`（不动现有 `chatStream`，复用同一套事件 / 模型解析 / 取消链路）
- **10 个工具**：`read_note`（截断保护）/ `get_outline`（围栏内 # 不误判）/ `list_notes`（上限 300，复用 workspaceSearch 收集逻辑）/ `search_notes`（关键词全文检索）/ `semantic_search`（向量检索，未配置时提示改用关键词）/ `edit_note`（old_text 唯一匹配语义 + replace_all + 工作副本链式生效）/ `append_to_note` / `create_note` / `rename_note` / `delete_note`；工具结果 JSON 字符串化、超 24k 字符截断置 `truncated`
- **写入策略可配置**：设置 → AI → Agent 小节新增 `agentWriteMode`（默认 `confirm` 逐条审阅；`auto` 仅当前笔记的编辑/追加循环结束直接应用 + toast 提示 Ctrl+Z 可撤销）；create/rename/delete 无论如何都需确认
- **AiPanel 集成**：模式分段开关（持久化 `aiPanelMode`，默认 chat）；工具调用卡片（图标 + 中文名 + 参数摘要 + 执行中/成功/失败状态 + 可展开结果预览）与流式文本按发生顺序穿插（消息时间线）；AgentPlanReview 跨文件改动清单（按文件分组、edit 可展开 diff、逐条勾选 / 全选 / 放弃，delete 标红明示「移入回收站」）；快捷指令在 Agent 模式作为首条用户消息进入 agent 链路；RAG 开关对 Agent 模式隐藏（检索由工具承担）
- **回收站删除（红线 trash > rm）**：新 Rust 命令 `trash_file`——零依赖跨平台实现（Windows PowerShell `Microsoft.VisualBasic.FileIO` + `SendToRecycleBin`，路径经环境变量传入零转义面；macOS Finder osascript；Linux gio trash / trash-put）；`fileOps.deleteFile` / `deleteDirRecursive` 迁移至回收站，全代码库不再有不可恢复删除调用
- **工作副本与 ChangePlan**：Agent 循环期间写类工具只改内存工作副本 + 追加 op（上限 100 条），同文件多条 op 依序链式生效；应用时对磁盘/编辑器实际内容二次校验 old_text，外部修改导致的冲突标记失败并展示原因；当前笔记编辑走 `aiWriteDoc`（一步撤销 + markDirty → 自动保存链路），其他文件读改写一次落盘，create/rename 拒绝覆盖已存在目标

### 安全边界

- 写类工具路径必须解析后落在已打开的工作区根目录内（拒绝 `..` 穿越与越界绝对路径；当前笔记本身除外）；相对路径挂第一个工作区根（工具结果恒返回绝对路径）
- FS 操作应用后经现有 `TreeChange` 处理（关标签 / 改路径 / 清最近列表）+ `mditor:vault-mutated` 轻量事件刷新文件树；当前笔记被删除/重命名给出明确提示（绝不静默关闭）

### 工程纪律

- 向后兼容锚点：`chat_message_serialization_unchanged_without_tool_fields`（无 tool 字段序列化逐字节一致）、`build_request_body_tools_passthrough`（None 无 tools 键）；`ai_chat`（测试连接）行为不变
- vitest 539 → 578（新增 agent 39 用例：路径安全边界 / edit 匹配语义 / 工作副本链式 / 大纲围栏 / prompt 阈值 / 主循环消息序列与降级与上限 / apply 重算）；Rust 测试 9 → 15（聚合多分片多 index 交错 / 线格式样例回放 / 序列化兼容 / 请求体透传）
- Settings 新增 `aiPanelMode` / `agentWriteMode`（types.test.ts 清单锚点同步更新）；多窗口设置同步（`settings-changed` 广播）天然覆盖新字段

### 已知限制

- 语义检索依赖嵌入配置与已建向量索引（未配置时工具返回错误并引导模型改用 `search_notes`）
- Ollama 等本地模型可能不支持 tools：自动降级为不带 tools 的普通对话（面板提示「已降级」），降级后无工具能力
- Agent 模式的追问/批注/插入等动作基于最终纯文本回答（工具卡片仅展示）；选区问答与「一键修复格式」恒走普通对话链路
- Windows 回收站删除经 PowerShell 子进程（约数百 ms）；trash crate 方案因本环境 crates.io 不可达而未采用，代码留有清晰分层，后续可无痛切换

## 4.8.0 (2026-09-04)（多窗口多开）

从「单窗口多标签」升级为「多窗口多开」：每个窗口是一套完整编辑器（自带标签栏 / 侧栏 / AI 面板），可开任意多个窗口，把不同文档分窗并排（Win+左/右分屏）对比阅读，用任务栏 / Alt+Tab 切换。零新依赖（前端无新 npm 包，Rust 无新 crate，WebviewWindowBuilder 为 tauri 自带）。

### 新增

- **窗口基座（Rust）**：`create_doc_window` 命令建窗——第一窗口 label 恒为 `main`（冷启动路径 PendingFile / heal snapshot / splash 只属于它），新窗口 `doc-{n}`（计数器 + 存活检查）；级联定位（相对源窗口偏移 32px，clamp ≥0）；URL 只带 `path` / `handoff` 短参数，dev/build 双模式正确解析
- **标签迁移 handoff**：未命名脏缓冲、大文档快照走 Rust 侧 stash（存-取-删，60s TTL 惰性清理），绝不进 URL 查询参数；新窗恢复为初始标签（含脏标记）并尽力恢复滚动位置
- **焦点路由**：单实例二次启动（双击 .md）与原生菜单事件 `emit_to` 定向到焦点窗口（此前全 app 广播会让每个窗口都开同一文件 / 重复执行菜单动作）；抬升目标从硬编码 main 改为焦点窗口
- **关闭语义分级**：关一个窗口绝不再带走其它窗口——`forceClose` 先 destroy 自己，250ms 后仍存活且已是最后一窗才 `exit(0)` 硬退（双窗同时 destroy 的竞态由「后消亡者兜底」天然安全）；所有关闭路径（点 X / Alt+F4 / 菜单退出 / 落盘超时兜底）统一过这条检查
- **「退出」广播协议**：菜单退出 emit `app-quit-request`，各窗自行走现有 flush（3s 超时）+ 未命名确认 → forceClose 管线；任一窗口取消确认 → 整 app 保留（与浏览器一致）；5s 硬退兜底仅在广播回路断裂的病态场景触发（监听器收到事件即取消）
- **入口 UI 四件套**：菜单「新建窗口」（Ctrl+Shift+N，与 Ctrl+N 新标签不冲突）；标签右键「移到新窗口」（未命名脏缓冲内容+脏标记完整迁移，有路径脏标签先落盘）；文件树 / 最近列表右键「在新窗口打开」（本窗标签不动）
- **窗口标题同步**：活动标签 name/dirty → 原生窗口标题（`• name — Mditor`），任务栏预览与 Alt+Tab 可区分各窗口文档与保存状态；依赖收敛为两个原始值，打字期间零 IPC
- **多窗一致性**：设置保存后广播 `settings-changed`，各窗幂等重载（主题等即时跟随）；窗口重新聚焦时刷新「最近」列表；同文件开两窗时干净窗随另一窗保存秒级自动重载（对比阅读的实时同步，复用现有 file watcher 语义不改）

### 工程纪律

- capabilities：windows 由 `["main"]` 扩为 `["main", "doc-*"]`；仅增补 `core:window:allow-destroy` / `core:window:allow-set-title` 两项必需权限（`getAll` / `emit` / `listen` 已含于 core:default），CSP 不变
- 零状态架构迁移：每窗口独立 App 实例，App.tsx 的 ref 镜像 / 空依赖稳定回调 / 「监听注册一次」模式全部延续
- vitest 532 → 539（新增 multiWindow 7 用例：URL 构建/解析往返含 `#`、`&`、中文、空格路径，标题格式，空串参数边界）；Rust urlencode 单测随行
- 明确不做（防镀金）：标签拖拽出窗、窗口内 split 分栏、跨窗拖放 / 合并窗口、多窗布局会话恢复、跨窗共享 vaultIndex / RAG 索引、QuickSwitcher Ctrl+Enter 新窗打开

### 已知成本与已知问题

- 每窗口约一个 webview 的额外内存（独立 vaultIndex / AI 面板实例，接受重复成本，不做跨窗共享）；后台窗口动画已由 `app-idle` 让路
- 多窗并发 `pushRecent` 为 last-write-wins（极端时序下最近列表排序可能丢一条窗口间交错，重聚焦自动刷新兜底）
- 非 Windows 原生菜单事件与单实例 open-file 定向到「最近聚焦」窗口；焦点记录在窗口全部失焦时保留最后值（点进其它应用后再双击 .md，仍路由到用户最后所在的 Mditor 窗口）

## 4.7.0-beta.1 (2026-09-03)（知识功能套件：全库索引 / 双链 / 学术引用 / 闪卡 / 全库问答）

从「单文件编辑器」到「本地优先的知识工具」的五模块升级，共享一个全库索引地基，全部数据留在本地（语法规范见 `docs/research-features.md`，验收样例 `docs/demo.md`）。索引 / 双链 / 闪卡默认启用（纯本地）；RAG 默认关闭（消耗嵌入 API，需显式配置）。

### 模块 1：全库索引 + 快速切换器（随 4.7 前期 commit 交付）

- workspace 全量 .md 轻量行扫描索引（标题/大纲/双链/标签/闪卡/mtime，不落盘），分批 + idle 调度，保存与文件监听走单文件增量；**Ctrl+P** 模糊跳转（频次/最近加权）

### 模块 2：双向链接 + 反链面板 + 标签（随 4.7 前期 commit 交付）

- `[[目标]]` / `[[目标|显示]]` 语法 + 输入补全 + 点击跳转（重名路径消歧）；侧栏「链接」页反链（含上下文片段）与全库标签过滤；导出降级为标准链接/纯文本

### 模块 3：学术引用链 + LaTeX 导出

- 自研 BibTeX 解析器（Zotero Better BibTeX 兼容，坏条目跳过告警不中断；200+ 条目验收）；`[@citekey]` / `[@key, p. 12]` / 多键行内引用，选区工具栏「@」引用选择器
- `# References` / `# 参考文献` 标题下自动生成文献表（编辑器内只读 widget + 静态渲染 + 导出三处共用同一份格式化纯函数）；numeric 引用序 / author-year 字母序（APA 简化）两样式
- 图表编号交叉引用：`![caption](x.png){#fig:id}`、`: caption {#tbl:id}`、正文 `@fig:id` → 「图 N」（照抄公式编号管线模式，静态渲染与导出生效）
- **导出 LaTeX (.tex)**：纯前端 md→tex（不调 pandoc、不加 shell 权限）——ctexart/XeLaTeX、公式天然平移、`\cite` + thebibliography、figure/tabular（booktabs）环境、双链/HTML 降级

### 模块 4：间隔重复闪卡

- `:::flash` 问答卡容器（编辑器内卡片样式块、内容可直接编辑；空段输入 `:::flash` 即时成卡）；SM-2 简化调度（间隔表 0/1/3/7/14/30 天 × ease 因子 2.5±0.15 下限 1.3；忘了/困难/良好/轻松四档）
- 做卡入口：选区工具栏「卡」（答案预填选区）+ AI 菜单「改写为问答卡」（AI 生成 Q/A 人工确认）；复习模式（翻面 + 四档自评 + 逾期/需重定位提示 + 来源跳转）；进度存 `appDataDir/review-state.json`（损坏静默重建）
- 导出降级为普通引用块；到期扫描复用全库索引（保存增量更新）

### 模块 5：库级 AI 问答（RAG，默认关）

- Rust 新增 `ai_embed` 命令代理 OpenAI 兼容 `/embeddings`（渲染层不直连外网，CSP 不变）；嵌入服务配置独立于对话模型
- 向量索引 `appDataDir/rag-index.json`：按标题分节 ~1200 字符/块（重叠 1 句）、分批嵌入可暂停/续跑（暂停即落盘）、两层增量去重（mtime 门 + 块 id+hash 双校验）、换模型自动重建、big 模式让路
- AI 面板「全库问答」：首次构建成本确认（明示处理 N 个文档）→ 问题嵌入 → 余弦 top-8 → 流式回答 + 可点击来源列表（文件名 › 标题，直达对应笔记对应标题）；检索失败静默回退普通对话

### 工程纪律

- remark 插件计数哨兵同步：双链/引用/闪卡三插件两档无条件注册，小文档 8→11、大文档 5→8，锚定测试随行
- 全量 vitest 532 绿（新增 7 文件 132 用例：bib 解析容错/引用格式化一致性/图表编号/LaTeX 转换/闪卡调度与持久化/RAG 分块检索与嵌入 mock）
- 大文档性能模式兼容：索引扫描与嵌入批次让路，普通文档编辑路径零新增开销

## 4.6.2-beta.1 (2026-09-01)

### 修复（MD-1011 专项，详见 docs/overhaul/4-md1011.md）

- **MD-1011「PM 顶层块批量替换」根修（heading id 预盖章）**：整篇应用文档（打开文件 / 标签切回 / sv 切换 / 程序化整篇写回）时，解析产物的 heading id 与编辑器内已盖章的 id 不一致——prosemirror-view 按 `node.eq` 判死，每个标题块 DOM 整棵重建两次（线上计数 79~227 块/次 = 2×标题数+1，元素消亡还丢失 content-visibility 高度记忆，下游连坐 MD-1002 视口位移 65 次 / MD-1001 ghost 滚动 20 次）。新增 `lib/headingStamp.ts`：整篇应用前按 sync-heading-id 同一算法预盖 id，同内容重载零替换、内容真变仅动实际变化的标题。实机验证：3 轮「打开-切换-重载」（9 次整篇载入）pm:rebuild 零触发（旧版每次必触发）；打开时长 A/B 交替测量无回退
- **MD-1011 日志采样空串修复**：被替换块常是「子节点已被移植走的空壳」或纯容器，旧采样只取 textContent 一律空串——现回落结构指纹 `<h4 ×0>` / `<ul>li ×3>`，异常条目自带「替换了什么」的线索
- 测试正则容错 prerelease 版本号（beta 版本号下 devContext 用例预存失败）

## 4.6.2-beta.0 (2026-08-29)（全面治理：性能 + 安全 + Bug 修复阶段产出）

### 修复（阶段 3，详见 docs/overhaul/3-bugs.md）

- **AI 流式「停止」真正停拉上游流（计费根修）**：此前点「停止」只摘前端监听，Rust 侧继续拉上游流到自然结束——被中止请求的 token 照常消耗（旧轮已知问题实锤项）。新增 `ai_chat_cancel` 命令 + 取消注册表（流退出自动清理条目），流循环逐 chunk 检查、取消即停；前端 cancel() 通知后端（旧后端静默降级）
- **ai_chat 解析失败不再整段回显上游响应**：经 300 字符截断（与其它错误分支同款纪律）
- **列表互转用例的 TextSelection 告警伪象清除**：测试光标位 2→3（落在文本位）——此前每次 `npm test` 打印的 `(list_item)` stderr 来自测试自身的选区构造，非产品行为；噪声消失后真实告警不再被淹没
- 结案两项（证据在报告）：文档内搜索计数「0」为测量竞态（复验 267 个正常）；html-to-docx 无 src 崩溃在真实导出路径不可达（milkdown image src 恒有默认值）

### 安全（阶段 2 审计，详见 docs/overhaul/2-security.md）

- **导出图片内联加魔数门（P2）**：html-to-docx 内部的 image-size 对 ICNS/JXL/HEIF 有解析死循环（GHSA-w3rx-r6r6-pgpr / GHSA-5p2g-fcmc-qvqq）——文档引用本地恶意图片 + 导出 DOCX 即可挂起应用。内联入口现按魔数只放行 PNG/JPEG/GIF/WebP/BMP/ICO/SVG，未知格式保留原引用（转换器取不到 file:// 引用会静默丢弃）；嗅探出的真实 MIME 取代扩展名猜测。npm audit fix 的依赖换包方案（image-size→probe-image-size）因供应链风险已回退不用
- **append_log 拒绝 `..` 组件（P3）**：路径收敛检查的 `Path::starts_with` 不解析 `..`，`<logs>/../../evil.bat` 词法上在日志目录内、实际写出之外——现含任何 ParentDir 组件即拒绝（纵深防御；fs 插件本就有全盘写，实际增量有限）
- 审计结论：无 P0/P1；npm audit 其余项（esbuild dev-only）与 cargo-audit（0 漏洞，18 条上游 unmaintained 警告）记录在案

### 性能

- **cv 档打字：装饰对账归零（1MB 档每键 ~500ms）**：bigDocViewport/性能模式下，块高度记忆插件（cvIntrinsic）原先在每个编辑事务上整树重建 1.16 万节点装饰——prosemirror-view 对全新 DecorationSet 做全树对账，占 1MB 档打字剖面 50%。改为增量映射（O(变更)）+ 编辑停顿后 1.2s 尾随防抖补一次整树重建（撤销/粘贴丢失的装饰由此复活）。1MB/2.5 万行实测：打字 p95 672→480~528ms，剖面 takeSpansForNode 2109→160ms。剩余 ~300ms/键为 prosemirror-view 对 1.16 万块文档的 O(顶层块数) 内生更新成本（零装饰证伪实验确认），不动 PM 本体
- **工作区搜索并发化（200 文件 4750→625ms，7.2x）**：跨文件搜索原先串行 `for await` 逐个读文件——plugin-fs 单次读取 ~21ms 纯 IPC 往返延迟是主要成本（50 文件串行 1046ms / 全并发 66ms）。改为 16 路滑动窗口并发池，结果保持文件顺序、截断与失败跳过语义不变
- **测量基建（`perf/`）**：冷启动（dev/生产 bundle 双口径）、1MB 档七场景基准（`MDITOR_DOC` 参数化）、击键 DOM churn 探针、导出/搜索/保存阶段计时、sysDebug 直读工具；本轮数据入库 `perf/results/{overhaul-base,big1mb}-*`

### 已知观察项（未处置）

- 1MB 档 DOCX 导出主线程阻塞 ~4s（juice 916ms + html-to-docx ~3s）——worker 化待决策
- 1MB 档默认设置下打开 35s / 打字 p95 2.7s——c-v 是唯一杠杆，是否对超大文档自动启用 bigDocViewport 属产品决策（当前默认关）
- html-to-docx 对非常规 HTML 输入（live DOM innerHTML）会抛 `startsWith of undefined`——真实导出路径是否受影响待验证

## 4.6.1 (2026-08-27)

大文档「选中与编辑路径」第二轮卡顿治理（测量驱动，详见 `docs/performance.md`「第二轮」）：归因推翻了「DOM 泄漏」假设（MD-4011 为跨文档切换的检测器假阳性），实锤真凶是全量渲染 DOM（21 万节点）的原生强制布局——并给出保留公式渲染的主杠杆。

### 新增

- **大文档视口渲染（设置「大文档视口渲染」，默认关）**：与「大文档性能模式」的减配解耦——文档超过 3000 行或 500KB 时只启用 content-visibility 视口化（视口外内容跳过布局与绘制，含高度记忆与冷启动预热），**保留代码高亮与公式渲染**。224KB KaTeX 习题集实测：拖选 816~1832ms→40ms、三击选段 ~1500ms→64~96ms、点击公式 968~992ms→24~32ms；Ctrl+A 跨视口全选实测正常，查找/批注/大纲跳转与性能模式共用同一套视口化机制。适合公式/代码密集的大文档
- **选区工具栏新增「链接」与「fx 行内公式」按钮**（接替 crepe 内置工具栏的独有功能）：链接为 URL 弹层（留空应用＝去除链接）；行内公式把选区文字包成 `$…$`、选中公式时还原为普通文字。源码模式分别以 `[](…)` / `$` 包裹

### 性能

- **停用 crepe 内置 Toolbar**（功能已并入自研选区工具栏）：它对每个编辑器事务做选区序列化 + Vue 工具栏重渲染 + 浮层定位（2 次强制布局读），是三击选段卡顿的直接贡献者之一
- **拖选期间选区不再被反复序列化**：选区工具栏改为「拖选中只做折叠/包含性判断，松开（mouseup/keyup）才取一次文本与定位」，取文本走 PM 文本层绕开公式双份 DOM；状态栏「已选 N 字」改为尾随防抖（选区静止后读一次）——原先拖选每帧全选区序列化 + 每 150ms 第二遍统计
- **行内公式点击的内部编辑器泄漏根修**（patch）：公式提示层每次展示都新建整套 PM 内层编辑器且不销毁旧的——改为 Schema 单例、新建前销毁旧视图、同一公式重复点击直接复用
- **停键后的全文序列化挪到空闲窗口**（patch）：225KB 文档实测单次 80ms 的「比较+序列化」不再占用停笔后的滚动/点击帧（markdown 回调至多延后 ~0.8s，下游本就防抖）；附带可开关计时打点（`window.__MDITOR_PROFILE_SERIALIZE`）
- **代码块离视口拆除修复**（patch）：聚焦/选中状态下离视口的代码块与公式块原先永不拆除（拆除定时器被消费后不再重排），现在会重新排队、失焦后照常拆除

### 修复

- **MD-4011 误报（诊断口径）**：「DOM 节点持续增长」的 15 分钟趋势窗口不感知文档切换——切到大文档再切回来会被报成每分钟上万节点的持续增长（实测 14.5 分钟连报 24 条，均无真实泄漏）。现在按文档标识切割趋势窗口，只统计同一文档内的趋势
- 打开大文档时若档位判定翻转（如开启视口渲染后首次打开），内容不再可能丢失（空编辑器）

## 4.6.0 (2026-08-27)

数学公式格式支持全面增强：导出修复、定界符扩展、公式编号与交叉引用、KaTeX 能力（mhchem 化学式 / 自定义宏 / 公式复制还原）。四个方向一次落地，公式从「编辑器里能看」升级为「全链路可用」。

### 性能（大文档交互卡顿根修，测量驱动）

- **聚焦切换全文档样式重算（MD-1003 主犯根修）**：crepe 仅在 `.ProseMirror-focused` 上定义 `--prosemirror-virtual-cursor-color`，编辑器每次失焦/回焦都触发十万级节点级联样式重算——3447 行 KaTeX 文档实测单次 **762ms**（用户侧表现为点选区工具栏/侧栏后点回正文卡 1.2~1.5s，日志 MD-1003 × 24）。修复：变量恒定存在，聚焦切换成为 no-op → **0ms**；点击场景最长任务 945→**167ms**、事件延迟 p95 976→**192ms**、双击+选区工具栏 **0 长任务**
- **虚拟光标插件每事务强制布局读（patch-package）**：rAF 合并三触发源 + 同位跳过，点击中档长任务 152→**86ms**
- **诊断结论（不再追）**：打开 ~2s 长任务与解析无关（221KB 解析 <5ms，100% 为首次布局，content-visibility 是唯一杠杆）；floating-ui 句柄轮询为等价换付（实验回退）；打字 ~140ms 为 dev+合成输入固定开销（生产 worstInputLagMs=6ms）
- **测量基建入库（`perf/`）**：零依赖 CDP 客户端 + 七场景基准 + CPU Profile/调用链/首交互阶梯/rect 打桩工具，dev 实例独立 identifier（`tauri.dev.conf.json`）与生产实例及真实笔记完全隔离；量化数据与阈值体系评估详见 `docs/performance.md`「交互路径卡顿治理」

### 修复（导出）

- **块级公式导出退化为 LaTeX 源码（长期存在）**：`$$…$$` 在 ProseMirror 里是 `code_block(language=LaTeX)`，`getHTML()` 序列化为 `<pre data-language="LaTeX">`——导出的 HTML/PDF/DOCX 里块级公式一直是一段代码而非渲染结果（行内公式正常）。修复：导出前经 `lib/exportMath.ts` 的 `renderBlockMath` 把这类 `<pre>` 再渲染为 KaTeX HTML（编号/宏配置与静态管线共享），HTML/PDF/DOCX/复制富文本四个出口全部生效（PNG 截实时 DOM，无需处理）
- **Word 导出公式栅格化**：Word 渲染不了 KaTeX 的 CSS 布局，DOCX 与复制富文本路径把公式（块级 + 行内）逐个离屏栅格化为 3 倍采样 PNG（暗色主题下强制深色文字，白底文档不空白；进度见状态栏），单式失败保留 KaTeX HTML 降级
- **独立 HTML 导出的 KaTeX 字体失效**：导出文件在磁盘上打开时 `@font-face` 相对/绝对路径都失效、公式退化到回退字体。含公式文档导出 HTML 时自动把 KaTeX woff2 内嵌为 base64（仅同源资源；woff/ttf 候选不动，现代浏览器均取 woff2）

### 新增

- **定界符扩展**：
  - `\(…\)` / `\[…\]` 在编辑器内生效（此前仅 AI 面板/批注识别，编辑器里是字面文字）。打开文档时归一化为 `$` 定界符（`loadMarkdownFull` / `setValue` 非载入分支 / worker 预解析 `prepareDoc` 三处同键空间）；**保存回写为 `$` 风格**（既定策略，LaTeX 粘贴内容最常踩的坑从此消失）。文件里的 `\$` 字面美元不被动（编辑器路径不还原转义）
  - ` ```math ` 围栏代码块（GitHub 风格）：静态管线经 `remarkMathFence` 转展示公式；编辑器/worker 经 `remarkMathFenceAlias` 转公式块（`code(lang=math) → lang=LaTeX`，与 Crepe latex 特性产物同形态），保存回写 `$$`。` ```latex ` 围栏保持代码块（代码示例语义）
- **公式编号与交叉引用**（设置「公式自动编号」，默认关）：开启后展示公式在 AI 面板/批注预览与全部导出中按序自动编号（注入 `\tag`），`\label{key}` 收集建表，正文与公式里的 `\ref`/`\eqref` 解析为编号文本（跳过代码区段）；显式 `\tag{}`/`\notag` 的公式保持作者定义（amsmath 语义：显式 tag 不占自动序号）。`\label` 始终剥除（KaTeX 不认，留着报红）。**编辑器内不做实时自动编号**（remark 不随键入重跑，编号会过期且注入的 `\tag` 会污染保存内容）——手动 `\tag{}` 原生可用
- **KaTeX 能力增强**：
  - mhchem 化学式：`\ce{}` / `\pu{}` 全路径生效（`main.tsx` 一次性注册 `katex/contrib/mhchem`，三条渲染路径共享同一 KaTeX 实例）
  - 自定义宏（设置「KaTeX 宏定义」，JSON 如 `{"\\RR": "\\mathbb{R}"}`，键可省略反斜杠）：静态管线与导出全量生效；编辑器经 Crepe `katexOptions` 对公式块生效（行内公式不合并该配置，已知限制）；修改后自动重建编辑器
  - AI 面板/批注预览的公式复制还原：选中含公式的内容复制，纯文本里的公式自动还原为 LaTeX 源码（容器级 copy-tex，`lib/copyTex.ts`）。**刻意不做全局 copy-tex**——document 级监听会与 ProseMirror 剪贴板序列化打架（选区同时含正文与公式时 text/plain 被覆盖丢正文）；编辑器内复制本就由 PM 输出 markdown 纯文本 + KaTeX HTML
- 设置新增 `mathAutoNumber` / `mathMacros`（设置弹窗「编辑」区），静态渲染 processor 与 LRU 缓存按配置签名重建（配置变化不吃旧渲染）

### 变更（行为变化，请注意）

- **保存会改写文件定界符**：打开含 `\(…\)` / `\[…\]` / ` ```math ` 的文档并保存，全文统一回写为 `$…$` / `$$…$$`（语义等价；git diff 会在这些行出现变化）。介意者请继续使用 `$` 定界符书写
- 静态管线（`renderMarkdown`）的 LRU 缓存键加入数学配置签名（归一化 + `\u0000` + 签名前缀），行为不变，仅缓存键形态变化
- worker 解析哨兵：`expectedPluginCount` 小文档 7 → 8（新增 ` ```math ` 别名插件），`remarkPipeline` 复刻同步——失配即自动回退主线程解析，不会静默分叉

### 验证

- `npm test` 362 例全绿（新增 `mathNormalize.test.ts` 7 例 / `mathNumbering.test.ts` 10 例 / `exportMath.test.ts` 8 例；`renderMarkdown` / `remarkPipeline` / `types` 锚点同步更新）；`tsc --noEmit` / `eslint`（改动文件）/ `vite build` 全绿（mhchem contrib 解析正常，`exportMath` 为 2.9KB 懒加载块）
- 关键实现锚点：mdast `math` 节点的 hast 映射在解析期挂于 `node.data.hChildren`（改 `value` 必须同步，否则 rehype-katex 拿旧源码）；rehype-katex 输出里编号元素类名是 `tag`（直接调 `renderToString` 才是 `katex-tag`）
- 待手验清单（GUI）：
  1. 粘贴 LaTeX 论文片段（含 `\[…\]`、`\label`/`\eqref`、` ```math `）→ 编辑器/AI 面板均渲染为公式；保存后文件定界符变 `$`
  2. 导出 HTML/PDF → 块级公式为渲染结果、字体正常；导出 DOCX → 公式为图片
  3. 设置开「公式自动编号」→ AI 面板/导出出现 (1)(2)，`\eqref` 引用生效；编辑器内不编号
  4. `$\ce{H2O}$`、自定义宏 `\RR` 在编辑器与 AI 面板渲染
  5. AI 面板选中含公式内容复制 → 粘贴得 LaTeX 源码；编辑器内复制正文+公式 → 粘贴不丢正文

## 4.4.0 (2026-08-25)

多根工作区（VS Code 式 Multi-root Workspace）：一个窗口同时挂多个文件夹，文件树分区显示，跨全部根搜索。废除旧「打开工作区外文件自动切换工作区」的劫持行为。

### 新增

- **多根工作区**（`lib/workspaces.ts` 新模块 + `store.ts`）：
  - store 键 `workspaces: string[]` 取代单值 `workspace`；首次启动自动迁移（旧值 → `[旧值]`，幂等），迁移后删除旧键
  - 文件树（`FileTree.tsx`）每个根一个可折叠分区（VS Code Explorer 式）：区头 = chevron + 文件夹图标 + 根名（悬停见完整路径）+ hover 显现的「×」移除按钮；折叠只藏行不丢状态（childrenMap/expanded 全保留，再展开零 IO）；单根时区头照常显示，行为一致
  - 懒加载树状态（childrenMap/expanded/loadingDirs）本就按绝对路径键控——跨根天然唯一，添加/移除某个根不影响其他根的展开状态（prune 规则改为「仍在任一根下即保留」）
  - 工具栏「新建文件/文件夹」目标根 = 活动文件所属根，否则第一个根（title 动态显示目标名）；「全选」「刷新」覆盖所有根
- **「添加文件夹到工作区…」菜单**（文件菜单，置于「打开文件夹…」之后；macOS 原生菜单同步）；侧栏树头部新增「＋」按钮同款入口；重复添加（大小写漂移同路径）提示「该文件夹已在工作区中」
- **最近工作区**（上限 8）：未打开文件夹的空态列出最近工作区，一键重开；添加/替换工作区时自动记录
- **跨根搜索**（`workspaceSearch.ts`）：`searchWorkspaces(roots, …)` 逐根收集、maxFiles 预算全局共享（根间公平），命中合并展示；搜索范围（根列表/排除项）变化后自动重扫（旧版切工作区后同 query 不重扫的隐患一并修复）
- 11 例新单测（`workspaces.test.ts`）：大小写折叠比较、分隔符边界（`C:\a` ≠ `C:\ab`）、去重保序、嵌套根判定、store 迁移归一

### 变更（行为变化，请注意）

- **打开工作区外的文件不再自动切换工作区**（旧版会把工作区静默替换为该文件所在目录，文件树展开状态全丢）。现在外部文件只进标签与最近列表；想挂进文件树用「文件 → 添加文件夹到工作区…」
- 「打开文件夹…」（Ctrl+Shift+O）与侧栏「⤢」按钮语义改为**替换整个工作区**：当前有 ≥2 个根时先弹确认（磁盘不受影响）
- 从工作区移除一个根（区头 ×）：不弹确认——磁盘文件不动，重新添加即可（VS Code 同款语义）

### 修复

- **文件外部修改监听自始失效（MD-6004「Command watch not found」）**：`tauri-plugin-fs` 依赖一直未启用 `watch` cargo 特性，Rust 侧从未注册 watch 命令，「外部修改自动同步」在全部历史构建中静默失效（capabilities 早已放行 `fs:allow-watch`，缺的只是特性开关）。v4.3.0 的诊断埋点把它暴露为 MD-6004 告警卡。修复：`Cargo.toml` 改为 `tauri-plugin-fs = { version = "2", features = ["watch"] }`（Cargo.lock 随之引入 notify）。判据：打开文件后 dev-events 心跳 `watch:attach` 计数存在且 `file:watch-fail` 不再增长

### 兼容

- 旧版单工作区用户：启动自动迁移为单根列表，树/搜索/设置行为不变；「从工作区移除」（excludedPaths）仍为全局设置，跨根生效
- 设置弹窗中已移除项目的相对路径显示以第一个根为基准（多根下其他根的排除项显示绝对路径）

### 验证

- `npm test` 327 例全绿（新增 11）；`npm run lint` / `npm run build`（tsc + vite）全绿
- 待手验清单（GUI）：
  1. 添加 2~3 个文件夹 → 树分区显示，各分区独立展开/折叠，重启后多根恢复
  2. 区头 hover →「×」移除该根（其他根展开状态不受影响），磁盘文件完好
  3. Ctrl+Shift+F 搜索 → 跨全部根命中；添加新根后同关键词自动重扫
  4. 打开工作区外的 .md（最近列表/拖入）→ 标签正常打开，文件树不动
  5. 未打开文件夹空态 → 「最近工作区」列表出现，点击重开
  6. 菜单「文件 → 添加文件夹到工作区…」→ 添加成功且重复添加有提示
  7. 打开一个 .md 后用外部编辑器改动保存 → 编辑器自动同步（无「文件监听启动失败」告警卡）

### 版本

- 4.3.0 → 4.4.0（package.json / tauri.conf.json / Cargo.toml / Cargo.lock）

## 4.3.0 (2026-08-24)

开发者模式全面升级：诊断数据广度覆盖（第四条「系统链路」总线 + 异常附环境/操作/文档上下文）、错误码体系细分扩容（MD-2xxx/3xxx/4xxx/5xxx 内部细分 + 新增大类 MD-6xxx 文件 / MD-7xxx IPC / MD-8xxx AI / MD-9xxx 性能）、滚动归因补上「视口尺寸变化」缺口（开合侧栏、最大化/还原、改排版/字号引发的滚动不再误判 ghost，灵敏度不降）。

### 一、滚动归因：视口尺寸变化成为一等信号

- **viewport:resize 事件**（`scrollDebug.ts`）：滚动容器挂 ResizeObserver，记录视口宽高变化（含「窗口级/容器级」来源判定——同帧 window 尺寸也变 = 窗口级）；事件发射 300ms 节流（拖拽侧栏时 RO 每帧触发），原始次数由计数器承载
- **归因状态机新增 resize 类别**：优先级 **用户输入 > 已知程序写入 > resize > 钳制 > ghost**。尺寸变化因果窗（500ms，CSS 过渡期间随 RO 逐帧顺延）内的滚动记 `session:resize`（info，保留研究价值）——不计 ghost、不弹告警
- **同窗 layout:shift / layout:height 降级**：视口尺寸变化引发的内容位移/高度突变降为 info 并带 `cause=resize` 标记；分析器对 MD-1002/1004 增加 `cause !== "resize"` 纵深防御（emit 侧规则漂移也不误弹）——最大化还原大文档（高度突变数千 px 且无点击，旧版必弹 MD-1004）由此根治
- **灵敏度红线（单测自证）**：resize 过期（>500ms）、无 resize 信号的不明滚动仍判 ghost；优先级测试（用户/写入压过 resize）与「最大化还原连续帧序列全程无 ghost」测试在 `scrollDebug.test.ts`
- ghost 事件数据附带 `resize` 字段（最近一次视口尺寸变化的距离），定罪上下文更完整

### 二、诊断数据广度覆盖

- **新总线 sysDebug（系统链路）**：文件 IO / IPC(Tauri) / AI / 生命周期 / 资源加载，形状与既有三总线一致（环形缓冲 300 + 计数器 + 订阅），DevTools 出口 `window.__sysDebug`
- **异常附上下文（`devContext.ts` 新模块）**：每条异常落盘时附 `ctx` = 环境快照（版本/平台/窗口尺寸/DPI/主题/编辑模式/data-big/最大化/侧栏状态）+ 最近 16 次操作（点击目标描述符、快捷键组合、打字合并标记、模式/标签切换语义埋点）+ 文档概况（标签数/活动标签/字符数/行数/图片数）——不看代码也能定位「哪条链路、什么环境、用户刚做了什么」
- **插桩点**：`tauriFs`（读/写/对话框/列目录/建目录）与 `fileOps`（删除/重命名/新建）经 `tracedIo`（新 `ipcTrace.ts`）包一层——成功只进计数器（次数+累计毫秒），失败发事件原样重抛不改语义，>2s 发慢事件（对话框不设慢阈值：时长=用户思考时间）；`dialogs`/`clipboard` 同款；自动保存失败与文件监听失败（原先静默吞掉/静默降级）留痕；docCache 命中/未命中/写入计数；AI 链路（`ai.ts`）请求失败/流式错误/异常结束（未收到 done）/响应形态异常/用户中止全覆盖
- **资源加载失败**（图片/webfont/脚本）：window 捕获版 error 监听常驻（MD-5012）
- **性能与渲染**（`scrollDebug` tick 顺带累计，每帧常数成本）：帧数/ >50ms 卡顿帧 / 最坏帧间隔 / 按键→下一帧延迟；心跳差分超阈值 → MD-9001 持续掉帧 / MD-9003 输入响应卡顿；warn 级视口位移 2s 内 ≥3 次 → MD-9002 布局抖动风暴
- **生命周期**：`lifecycle:editor-ready`（创建耗时+启动以来毫秒+big+序号）/ `lifecycle:mode-switch`；启动环境快照随 dev-mode enabled 会话行落盘
- **心跳扩容**：环境快照 + 文档概况 + 帧统计 + 四总线计数器 + 记录器自监控（两日志 written/dropped/queued/flushes/failures + mergedAlerts + uptime）——一条心跳即一份「当时的世界」

### 三、错误码细分（旧码语义不变、不回收、不重排）

- **MD-2xxx 编辑命令**按类别细分：2001 未分类（兜底语义不变）· 2011 块结构 · 2012 行内格式 · 2013 文档写入 · 2014 应用/窗口
- **MD-3xxx 批注**按链路阶段细分：3001 未分类 · 3011 盖章/徽章渲染 · 3012 批注写入 · 3013 批注流式 · 3014 批注体检
- **MD-4xxx 内存**：新增 4011 DOM 节点持续增长（≥30k 节点且 ≥1500/分钟，保守阈值防编辑误报）；cm-editor/KaTeX 计数随文档内容波动，只进心跳上下文不设码；监听器泄漏无通用测度不设码
- **MD-5xxx 运行时**按来源细分：5011 渲染层异常（ErrorBoundary，原归 5001）· 5012 资源加载失败
- **MD-1xxx**：新增 1011 PM 顶层块批量替换（pm:rebuild warn）；pm:root-swap 由既有 4003 承载不重复设码
- **新大类**：MD-6xxx 文件与持久化（6001 读 / 6002 写 / 6003 结构操作 / 6004 监听）· MD-7xxx Tauri/IPC（7001 调用失败 / 7002 异常缓慢 / 7003 对话框 / 7004 剪贴板）· MD-8xxx AI（8001 请求 / 8002 流式中断 / 8003 异常结束 / 8004 响应异常）· MD-9xxx 性能渲染（9001 持续掉帧 / 9002 抖动风暴 / 9003 输入延迟）
- **级别策略**：error（告警卡+原生弹窗）仅 5001/5002/5003/5011，其余全部 warn（仅告警卡）；新码全部走既有同码 60s 冷却合并（AnomalyTracker 按码键控），细分不引发告警轰炸
- 完整码表同步更新于 `devAnomaly.ts` 头注与 `docs/dev-anomaly-codes.md`（用户可见文档）

### 消费侧一致

- DevAlerts 告警卡 / 诊断面板（异常记录、四总线计数器与事件流合并、复制报告含环境与系统链路） / dev-anomalies.log（异常附 ctx）+ dev-events.log（四总线事件流）三处口径一致
- 复制报告（告警卡与诊断面板）均含环境行；`window.__devMode.report()` 增加 IO/IPC 计数汇总

### 验证

- `npm test` 316 例全绿（新增 39：resize 归因 8——含灵敏度红线 3 例与最大化还原帧序列 · 错误码细分与抑制 20 · tracedIo 5 · sysDebug 总线 3 · devContext 3）
- `npm run lint` / `npm run build`（tsc + vite）全绿
- 规格要求的新归因规则全部可脱离浏览器复现（构造帧序列单测）；待手验场景（开发者模式开启）：开合侧栏 / 最大化还原 / 改排版与字号——不再出现 MD-1001/1002/1004 滚动类告警且诊断面板可见 session:resize 与 viewport:resize 记录；dev-anomalies.log 中任一条异常记录带 ctx（环境+最近操作+文档概况）

### 版本

- 4.2.2 → 4.3.0（package.json / tauri.conf.json / Cargo.toml / Cargo.lock）

## 4.2.2 (2026-08-23)

大文档「打开后页面自己跳 60~90 秒」根修。开发者模式定罪（26,000 行文档、渲染后约 397,000px）：big 档位重建（pm:root-swap ×5）后全量 3em 占位（文档高度一次 +374,961px），cvPrewarm 自顶向下固定 100 块/批推进——每批强制布局 = 300~1200ms longtask（MD-1003 ×2），视口上方块成批变现持续推移视口（layout:shift ×18 / anchor.comp ×18），写入归因窗跨 longtask 过期把补偿尾段误判 ghost（MD-1001 ×2，↓3132px 实锤）。

### 修复

- **预热顺序改「视口优先、先下后上」**（`lib/cvMemory.ts`）：① 当前视口块起 +2 屏带先量（恢复落点/阅读区冷启动即可信）；② 带末向下推进到文末——视口下方块变现不推移视口内容；③ 视口上方由近到远收尾，每批 dispatch 前记旧高、量后按差值同步补写 scrollTop（`prewarm-comp` 写入打点，限幅 8000px）——视口画面全程静止，anchor-comp 只兜残差
- **预热分块按时间预算**（P0-2）：固定 100 块/批 → 单步量测预算 8ms、超时断批让出（requestIdleCallback 优先、200ms 超时兜底、定时器回退），批大小 1~100 自适应（耗时 < 预算半 → ×2，超预算 → ÷2）。总时长可以拉长（下方块变现用户无感），>250ms longtask 消灭
- **预热前等 webfont**（P0-3）：`document.fonts.ready`（上限 3s，已加载即过）后才开量——fallback 度量 → 字体上屏 → 二次批量高度变化的来源（font:loaded 后重测整批的旧模式根除）
- **恢复落点精确化（锚块恢复）**（P1-4，新 `lib/viewportAnchor.ts`）：per-tab 滚动记忆增存「视口顶锚块指纹（前 64 字符）+ children 索引 + 顶边偏移」，恢复时先写近似 scrollTop 再按指纹精确落位（索引先验 ±32 邻域由近及远扫描），与视口上方占位高度完全解耦，一次落位；重试梯子保留为找不到锚块时的回退（80ms 首跳 + 300ms×8）。rebuild-restore 同款：捕获光标所在块的视口偏移，恢复后按偏移对齐
- **写入归因窗跨 longtask 补偿**（P2-5）：PerformanceObserver longtask 回调登记时间区间，ghost 判定从写入年龄中扣除被阻塞时长——只有真实空闲时间参与 250ms 窗。anchor-comp 尾段跨 1158ms longtask 不再误判 ghost（↓3132px 修复）；↓10400px 一类 root-swap 同帧候选同样被覆盖
- **预热诊断计数**（P3-6）：`prewarm.fonts` / `prewarm.chunk`（≥800ms 节流，含游标/批数/批大小/耗时）/ `prewarm.done`（新学块数 + 覆盖率 + 批数 + 总耗时）/ `prewarm.abort`（原因）+ `prewarm.comp` / `write.prewarm-comp` 计数，下次事件可直接定位

### 验证

- `npm test` 277 例全绿（新增 15 例：prewarmOrder 预热顺序 4 + nextChunkSize 预算自适应 3 + matchAnchorIndex 锚块恢复 5 + stepSession × longtask 补偿 3 + longtaskBlockedSince 区间累计 2，其中 1 例为修正后落位语义）
- `npm run lint` / `npm run build`（tsc + vite）全绿
- 待手验（同一份 26,000 行文档，开发者模式）：打开后静止阅读 2 分钟 session.ghost=0 / MD-1001=0；无 perf:longtask >250ms；初始落位后 anchor.comp ≤2 且仅出现在视口上方段；打开后滚到中部阅读无可见跳动；切 tab 往返落点误差 ≤1 屏

### 版本

- 4.2.1 → 4.2.2（package.json / tauri.conf.json / Cargo.toml / Cargo.lock）

## 4.2.1 (2026-08-23)

圆角浮岛收尾修补版：用户反馈「装了 4.2.0 看不出变化」——排查定罪（关于弹窗确认运行 4.2.0 + 窗口处于最大化）：v4.2.0 把最大化设计成回退直角平铺，浮岛外观在最大化下完全不可见；同时审计发现 Crepe 编辑器自带浮层是最后一批 4~12px 小圆角硬编码。

### 修复

- **最大化保留浮岛**：拆除 `.is-maximized` 直角回退规则（留白/圆角/阴影归零 + 单侧细线全部移除），普通/最大化窗口全程圆角一致；沉浸式例外仅剩专注模式。`<html class="is-maximized">` 标记保留但不再驱动样式
- **Crepe 自带浮层圆角收口**（global.css 新增覆盖块，`.mditor-milkdown .milkdown` 双前缀保证特异性恒高于 vendor，不依赖打包顺序）：斜杠命令菜单/代码块语言下拉 → 16px（同 .mb-dropdown 下拉卡档）；链接悬停预览卡/链接编辑条/表格单元格按钮组/行内图片占位卡/LaTeX 行内编辑 → 10px；各浮层内部按钮/搜索框/cm 面板控件 → 6px；块手柄 32px 方形图标钮 → 圆形（999px，同图片操作钮 50% 先例）；已顶栏化的编辑工具条清掉 vendor 8px 残留（通栏 radius 0）
- 应用侧小项：批注代码行高亮 2px → 6px；选区工具条「清除高亮」钮补 6px；SV 模式 CM 自动补全 tooltip 防御性 10px（当前未启用）
- 说明：SV 源码模式/输入框右键弹出的是 WebView2 系统原生菜单（Windows 直角样式），CSS 无法修改，非缺陷

### 开发者模式：滚动异常误报修正

用户反馈：点击按钮改变页面大小引发的滚动被误报为「异常滚动」——那是我让它变的，不是页面自己动。

- **贴底钳制不再误判 ghost（MD-1001）**：点击按钮改排版/开合侧栏等引发内容收缩时，浏览器把贴底 scrollTop 压回新上限（幅度可达数百 px），是「不得不滚动」的合理钳制。现按确定性签名判定（同帧收缩 + 旧位置越过新上限 + 恰停在新上限 ±1px）——该组合只可能由 clamping 产生，任意幅度都归 layout:clamp 不计 ghost；停在其余位置的位移照旧判 ghost，灵敏度不降
- **用户意图信号扩展**：pointerdown 从编辑器内部提升到窗口级——点工具栏/侧栏/设置面板的按钮同样算用户操作；按住拖拽（resizer 调宽）全程有效（e.buttons 窗外松开兜底，防「卡按住」长期压制告警）；Ctrl/Alt/Meta 快捷键计入。普通打字键不算：打字重排由钳制分类兜底
- **用户改布局后的重排告警降级**：点击/快捷键/拖拽后 500ms 内的视口大幅位移（MD-1002）与文档高度突变（MD-1004）降为仅记录——日志与诊断面板照常可见，不再弹告警卡；分析器侧 userInitiated 标记双保险

### 版本

- 4.2.0 → 4.2.1（package.json / tauri.conf.json / Cargo.toml / Cargo.lock）

## 4.2.0 (2026-08-23)

美学大版本：全局圆角圆润化 + 窗口框架「浮岛化」重构；同时收录开发者模式诊断告警体系。

### 美学：圆角浮岛重构

- **圆角三档 token 4/6/10 → 6/10/16px**（--radius-s/m/l，全局约 110 处引用一键圆润化），新增 `--frame-pad: 8px` 画布留白 token
- **窗口框架浮岛化**：`.app` 变画布（新增 `--frame-bg` 五主题各配色：比面板深一档），标题栏/标签栏/侧边栏/主区/AI 面板/状态栏六卡片化——全边框 + 16px 圆角 + 柔和阴影；纵向间距用卡片 margin（避免空 tabbar 行塌缩出现双缝）、横向间距由 resizer 沟槽承担（宽 6→12px，透明即间距、hover 圆角高亮）
- **最大化智能回退**：TitleBar 把最大化状态落到 `<html class="is-maximized">`，画布留白/圆角/阴影归零并恢复 v4.1 单侧细线（避免相邻卡片双边框叠 2px）；**焦点模式**画布归零全屏沉浸
- **直角元素补齐**：文档标签页上圆角（Chrome 式，激活指示条内缩胶囊化）；编辑器/AI 消息/诊断面板三处表格改 separate 边框 + 表级圆角容器（末列/末行清线）；文件树/大纲/设置导航指示条 999px 胶囊；mark/diff-mark 圆角化；AI 聊天气泡 12→16px、尾角 2→4px；ErrorBoundary 内联圆角同步（10→16、6→10）
- 保持不动：Windows 关窗键矩形惯例（已被标题栏卡片裁切）、胶囊 999px/圆 50% 特形、blockquote 左线不对称圆角

### 开发者：诊断告警体系

- **开发者模式总开关**（设置 → 性能与诊断）：分级混合告警——普通异常右上角浮动警告卡（按错误代码 60s 冷却合并），error 级/内存自愈额外原生弹窗（每代码每会话一次）；只接现有诊断源零新埋点
- 新增模块：`lib/devAnomaly.ts`（MD-XXXX 错误代码表 + AnomalyTracker 冷却合并）、`lib/logBatcher.ts`（满 50 行或每秒合并 append_log，队列 500 溢出丢最旧）、`lib/devMode.ts`（订阅 scroll/anno/op 三总线 + window error/unhandledrejection + 30s 心跳 → dev-events.log / dev-anomalies.log，2MB 轮转）
- **修复 append_log 路径囚禁检查写反**（v3.9.1 引入，memory.log 自 8/19 静默停写）：抽 `is_log_path_confined` 纯函数 + Rust 回归测试
- AnnoDiagnostics 加异常小节 +「日志」按钮（plugin-shell 打开 logs 目录）；ErrorBoundary componentDidCatch 接入 noteRenderError

### 版本

- 4.1.2 → 4.2.0（package.json / tauri.conf.json / Cargo.toml / Cargo.lock）

### 验证

- 静态复刻页（真实 global.css + 五主题）计算样式硬校验 12 项全过：画布 8px/#e9ebf0、六卡片 16px、标签页 10/10/0/0、表格 separate+10px、气泡 16/16/4/16、resizer 沟槽 12px；浮岛布局经视觉模型确认
- `npm test` 258 例全过（新增 devAnomaly 12 + logBatcher 6 + opDebug 订阅 1 + 徽章盖章 7）；cargo test 回归通过；`npm run build`（tsc + vite）全绿

## 4.1.2 (2026-08-22)

「代码块振荡 + ghost 滚动」根修（v4.1.1 后复发案）。依据用户导出的三份滚动诊断定罪：**元凶是 Milkdown 代码块组件（@milkdown/components CodeMirrorBlock）的懒生命周期**——共享 IntersectionObserver（viewport±200px）进带挂载完整 CodeMirror、离带 5 秒拆除为裸 `<pre>` 占位符且不保留高度。用户文档中代码块在 110↔157 / 163↔224 / 233↔313px 两种形态间随滚动反复横跳：块高度振荡、文档高度 ±134~1114px 波动、视口内容位移（scrollTop 未变而内容自己动）；贴底时上方块拆除使文档收缩 830px，浏览器钳制 scrollTop 产生「↑230px 无来源滚动」（atBottom+heightDelta:-830 实锤）；AI 流式/整篇回写改到代码块内容时，组件 `update()` 的 `cm.dispatch({scrollIntoView: this.view.editable})` 借 CodeMirror scrollRectIntoView 逐级爬祖先直接写主容器 scrollTop，产生「↓55px ghost」（案发时 AI 流式活跃 + 70ms longtask + 滚后新块进带变高三细节吻合）。

### 修复

- **patch-package 补丁 @milkdown/components@7.22.1**（patch 机制 + postinstall 固化，重装/CI 不丢）：
  - **拆除高度冻结**：`teardownCodeMirror()` 量取 wrapper 实测高并冻结在 wrapper 上（`height+overflow:hidden`，盖 wrapper 而非占位符——pre 的外边距会漏进 wrapper 高度），重新挂载时清除——拆/挂对布局完全中性，振荡/贴底钳制/视口位移三类症状同根根除
  - **拔掉程序化滚动劫持**：`update()` 的 `scrollIntoView: this.view.editable` → `this.cm.hasFocus`——外部内容写入（AI 流式、整篇回退、查找替换）不再移动视口，用户正编辑的块行为不变
  - **TEARDOWN_DELAY 5s→30s**：减少滚动中 CM 反复重建造成的 50-70ms longtask 卡顿
- **滚动打点补漏**：`Editor.insertAtCursor` 补 `noteScrollWrite("pm-insert")`（milkdown insert() 事务带 scrollIntoView，图片上传异步回调落地时已无用户输入，此前会被误判 ghost）；`svCodeMirror.jumpToLine` 打点提至入口覆盖瞬时分支
- **scrollDebug v3.9.6 换行波定罪探针**：诊断数据中另有「32 块同身份 ±1 行（+24~52px）、总高瞬变 ±1114px、约 7 秒后整体回退」的全文换行波，与 pm:rebuild 无关（计数未涨）、静态穷尽无周期性样式写入者。新增三个只读探针下次导出即可定罪：`layout:width`（.ProseMirror 内容宽度 ResizeObserver）、`font:loaded`（webfont 上屏）、`host:attr`（html/body/host 的 style/class 翻转带旧值）

### 验证

- `scrolltest.html`（新增，dev server 专属验证页，不进 dist）：真 Crepe 实例 + 16 个代码块长文档，可控 IO 桩驱动完整生命周期，5 项断言全过——离带拆除后块高 335→335 精确不变、文档高度仅 1px 亚像素漂移、贴底 scrollTop 稳定、程序化写入（未聚焦 CM + 光标在视口外下方，即 ghost 触发条件）delta=0、无组件异常
- `npm run build`（tsc + vite）与 `npm test`（228 例）全绿

## 4.1.1 (2026-08-22)

「ghost 滚动」四连修：大文档下「页面自己动」（内容自己位移 / 跳转落点漂移 / ±N 高度震荡 / ghost 误报）全链路根修。核心成果：首次为该问题族拿到运行时定罪证据（新增块级归因 + PM 重建检测诊断），**推翻「PM 重渲替换」假设（全程 pm.childlist=0），实锤 Chromium 对 content-visibility remembered size 的距离驱逐机制**，并以「内容寻址高度记忆（PM decoration 承载）+ 加载后分块预热」根除。

### 根因与修复（按任务）

- **任务 0 · 诊断补强（scrollDebug v3.9.5）**：layout:height 只报文档总高 delta，无法定位哪个块、为何变化，-N 塌缩触发源无法定罪。修复：`layout:block` 块级归因（ghost/位移/高度突变触发后 2s 窗口内 100ms 步频逐块比对，报块索引+tagName+首行摘要+delta；平时休眠，big 模式至多 1s 一次基线刷新，常驻每帧仍为常数次属性读取）；`pm:rebuild`/`pm:shape`（对 .ProseMirror 挂只读 MutationObserver 顶层 childList，同批 -3/+3 以上同位替换报 rebuild——H1「DOM 替换」与 H2「图片高度往返」的一锤定音证据）；PM 根整体替换报 `pm:root-swap`；ghost 事件附同帧 scrollHeight 变化量与是否贴底；layout:shift 与 layout:height 同帧合并输出；watch:attach 携带挂载序号，并核实复现中 attach=2/ready=1 实为观察器 effect 依赖 [handle.ready] 的卸载重挂（非宿主重建），改挂载一次
- **任务 1 · ghost 误归因修复**：outline-jump 平滑滚动尾段被 longtask 阻断，会话以「单帧静止即复位」关闭，恢复后 1px 尾段超 250ms 归因窗被误标 ghost（复现证据 lastWrite@1494ms 前）。修复：会话判定抽为纯状态机 `stepSession`（可单测）——连续 5 帧静止确认才关闭会话（longtask 阻断后的尾段恢复延续原会话）；平滑跳转类 tag（outline-jump/anno-jump/sv-jump）归因窗与 App 侧 smoothJump 抑制窗口对齐（标志在位或写入后 1250ms 内均归属写入方）；|delta|<2px 且同帧有高度变化的微位移单独计 `layout:clamp` 不计 ghost（clamp 会话立即关闭，不吞后续真 ghost）
- **任务 2+3 · c-v 高度重估位移与 ±N 震荡（同根同修）**：浏览器自动化复现实锤（Edge headless + 3894 行文档）——全部 -N 塌缩发生在**身份不变**的块上（H2 112→48 恰为 3em 占位），全程 pm.childlist=0，「PM 重渲替换 / park Selection / stamp 循环」全部无罪；真凶是 Chromium 对 content-visibility:auto 块 remembered size 的**距离驱逐**：块离开视口相关区回落 3em 占位、接近时再变现，同一块反复横跳（用户复现 92 次 ±N 成对震荡的来源）；大纲平滑跳转沿路成批变现（单次 123 个 layout:height）使飞行中文档涨 15k+ px，动画目的地按起跳时占位高度计算 → 落点差 14633px、落定后内容再位移 15389px；静置期亦有 41 块/波的批量塌缩。修复（任务书方案 a，PM plugin/decoration 承载，绝不事后直写 PM DOM）：新增 `lib/cvMemory.ts` 内容寻址高度记忆——FNV-1a(节点类型+全文) 会话级高度表（跨编辑器重建存活、20000 条按插入序淘汰），每个顶层块装饰 `contain-intrinsic-size:<w>px <h>px`（占位=真实高度，变现/塌缩 delta≈0）；视口学习（二分定位 O(log n+k)、300ms 节流、学新才防抖重建装饰）持续修正；加载后分块预热（每 100 块临时 content-visibility:visible 强制渲染→量高→换块，双 rAF+让出主线程、覆盖率 ≥95% 跳过、编辑/销毁/新预热代际令牌即中止）——冷启动首跳即按真实高度计算目的地；块本体映射一律经 `view.nodeDOM(pos)`（DOM 子元素与 doc 顶层块因 Crepe 顶层 widget/nodeview 包裹**不可按索引对齐**，首版索引错位曾把图片块量成邻居段落 56px）；c-v 规则排除 .ProseMirror-widget（高 0 的 widget 被命中后跳过态虚占 48px）；useMilkdown 在 big 实例注册插件，并在 build 就绪（有 seed）/整篇载入（big→big 换文档）后调度预热
- **任务 2 补偿层 · anchor-comp 自研锚定补偿**：主修复之外的残余位移兜底（编辑导致的高度变化、表未覆盖的首见块、量测误差）——data-big 下连续静止帧确认的持续视口位移同步补偿（内容下移 S → scrollTop += S，写入打点 write:anchor-comp、单次限幅 8000px、不重新启用 overflow-anchor）；smoothJump 动画期间绝不补偿（longtask 阻断帧造成的「静止」会让补偿掐断动画，实测曾把跳转拦在半途）；哨兵失效自愈（>500px 位移帧作废哨兵 + 比对前校验 |docTop−scrollTop|≤3000）消灭跳转点击瞬间 ↓17 万 px 位移伪影

### 防回归

- 13 处滚动写入打点一个不少；新增写入（anchor-comp）已打点；overflow-anchor 保持关闭、不引入虚拟滚动、data-big 阈值与大文档性能收益不变（c-v:auto 照旧生效，视口外 layout/paint 仍被跳过，预热为一次性空闲分块摊销）；大纲/批注跳转（平滑+瞬时两路径、动效三档）与 smoothJump 抑制打字机机制不回归；诊断面板（体检/复制/清空）与 Ctrl+Alt+D 开关不回归
- 诊断纪律不变：MutationObserver 只读、全入口 try/catch、常驻每帧亚毫秒；预热分块可中止不泄漏；会话状态机 / 高度表 / 块比对 / PM 批次分类均有纯逻辑单测
- 任务 0 的诊断工具常驻保留（下次复现「复制」即出定罪证据）

### 验证

- vitest **228/228**（+24：scrollDebug 事件总线/块比对/PM 批次分类/会话状态机 19 例 + cvMemory 哈希/容量淘汰/style 合成 5 例）；tsc / eslint 0 错；vite build 过
- 浏览器自动化复现验收（3894 行大文档，修复前后同流程对照）：跳转 `session.ghost` 1→**0**（尾段正确归属 session.write.outline-jump）；`layout:shift` 累计 1250px（用户基线）→**0px**；跳转落点偏差 14633px→**48px**（目标标题精确对齐视口顶，全程目标文档坐标零漂移）；跳转期高度事件 123→**0**；3 轮往返滚动 ±N 震荡高度事件 28→**1**（余 1 为噪音）；静置 15s 塌缩波 41 块→**0**；全程 pm:rebuild=0（H1 无罪的反证留档）；watch:attach=1（观察器挂载正常）

## 4.1.0 (2026-08-22)

UI 与动效美学全面升级（9 项）：动效强度三档制（无/平衡/生动）落地为正式设置并贯穿 CSS/JS 两层；设置弹窗改左导航双栏；claude 主题 hover 隐形根修；AI 快捷卡片主题化；批注跳转平滑滚动；弹窗与 AI 面板补退场动效；约 30 处 hover/focus 过渡补齐；设计 token 统一（圆角三档/语义色变量化/失效变量修复/字号阶梯）；点位动效 + 生动档专属动效集。设置项由 34 增至 35（新增 motionLevel，默认 balanced），旧 mditor.json 经既有默认值合并机制自然兼容。

### 根因与修复

- **动效三档基础设施（任务 1）**：全应用动效此前只有 prefers-reduced-motion 一档开关，用户无法调节强度，「生动」层微动效也没有承载机制。修复：Settings 新增 `motionLevel`（none/balanced/lively，默认 balanced），`useSettings.applyToDom` 与 data-theme 同机制直写 `<html data-motion>`（切换即时生效、无闪烁、不依赖重挂载）；CSS 侧 `html[data-motion="none"]` 与 prefers-reduced-motion 并列同一套全局 kill switch，「生动」档增强规则一律 `html[data-motion="lively"]` 前缀惰性承载（平衡/无档零额外样式计算）；JS 侧 `lib/motion.ts motionEnabled`（OS reduce 优先级最高，选中 lively 也按「无」处理），大纲跳转（富文本 smooth 分支 + sv jumpToSourceLine）经 settingsRef 镜像在事件回调内读取生效档位
- **设置弹窗双栏化（任务 2）**：540px 单列长滚动、7 个分区仅靠 accent 小标题分层，层级弱且低频分区藏在折叠组里。修复：弹窗加宽至 720px（保留 max-width 92vw），左列竖排 7 个分区导航、右列仅渲染当前分区（切换只重渲染右列、滚动只发生在右列）；「性能与诊断」升为正式导航分区；「外观」新增动效强度三段式选择；签名点睛——左导航激活指示条随切换平滑滑动（等距 translateY 纯 transform 过渡）
- **claude 主题菜单栏 hover 隐形（任务 3）**：claude.css 的 `--hover` 与 `--titlebar-bg` 同为 #f0ede5，hover 底色与标题栏底色完全同值，反馈不可见（侧栏图标钮等同病）。修复：`--hover` 加深为 #e6e0d2 拉开可辨差距；`.mb-btn` hover/open 改 accent 轻染底（color-mix 12%/14%），与下拉菜单项（accent-soft 底 + accent 字）形成同族暖色语言，五主题各自成色均清晰可见
- **AI 快捷卡片主题化（任务 4）**：快捷操作胶囊用 `--bg` 底放在 `--sidebar-bg` 面板上无层次、hover 瞬切。修复：`--card-bg` 底 + 1px 边框 + 微阴影；hover 微抬（translateY(-1px)）+ 暖色染色；disabled 平滑过渡；AI 面板内模型选择/发送/追问/清除等按钮统一补 0.13s 颜色过渡
- **批注跳转平滑滚动（任务 5）**：侧栏批注点击瞬时跳转，与大纲体验割裂（瞬跳是历史有意为之——弹层需按滚动前 marker 位置定位）。修复：改为「先平滑滚到位，落定后再定位并打开弹层」——scrollend 为主信号、两帧未起滚（目标已在视口）直接视为落定、1200ms 上限兜底，落定后才派发合成 mousedown，弹层按滚动后 rect 精确落位；代码行批注优先滚到被批注的代码行本身（提前高亮，滚动途中即见落点）；打字机抑制窗口统一为大纲同款；sv 模式传 smooth=true 复用 svCodeMirror 现成平滑分支；跳转序号防快速连点串扰
- **弹窗与 AI 面板退场动效（任务 6）**：4 个弹窗与 AI 面板只有入场动画，关闭时 `if (!open) return null` 瞬消——全应用最大动效一致性缺口。修复：新增 `useDelayedUnmount`（关闭后保持挂载约 240ms 播 `.closing` 退场动画再卸载，重开立即恢复不叠加）；退场只动 transform/opacity（卡片 scale(0.96)+translateY(8px)+opacity 淡出、遮罩同步淡出、AI 面板向右收回），退场期间禁指针
- **hover/focus 过渡补齐（任务 7）**：约 30 处按钮 hover 背景瞬跳、输入框 focus 边框瞬变。修复：集中一条组规则统一补 background-color/color/border-color 0.13s 过渡（只过渡颜色不引入位移，白名单属性）；输入类控件 focus 边框同曲线；高频交互件补 focus-visible 描绘环（accent 2px、offset 1px）
- **设计 token 统一（任务 8）**：圆角 4/5/6/8/9/10/12/14px 多套并行、danger/success/diff 语义色硬编码散落 18 处、`--mono-font`/`--muted` 两处失效变量、claude 缺 `--mark-bg` 回落黄色 fallback、chrome 层 13 种字号。修复：8a 圆角三档 `--radius-s 4 / -m 6 / -l 10`（映射 3/4/5→s、6→m、8/9/10/12→l；胶囊 999px、圆 50%、聊天气泡尾角等特形保留）；8b 建主题变量 `--danger*/--success*/--diff-add-*/--diff-del-*` 五主题各自调值（深色两主题借此消除浅粉/浅绿亮块，`.ai-notice` 底色由误用的 accent-soft 修正为 success-soft）；8c `--mono-font`→`--font-mono`、`--muted`→`--fg-muted` 共 8 处修复，claude 补暖琥珀 `--mark-bg`；8d 字号四档 `--font-size-xs 11 / -s 12 / -m 13 / -l 14`（正文 `--font-size` 与源码模式固定 14px 不动）
- **点位动效 + 生动档（任务 9）**：平衡档基线补 Tab 增删淡入/淡出缩收（关闭经 TabsBar 180ms 残影，保存/确认逻辑不等动画）、编辑器模式切换 0.2s 入场淡入（宿主直接子级，内容更新不重放）、设置分区切换淡入上移；生动档专属集（`html[data-motion="lively"]` 惰性前缀）——侧栏面板/设置分区 Field 级联入场（25ms/项、整组 ≤300ms 封顶）、弹窗与下拉弹性入场曲线（cubic-bezier(0.34,1.4,0.5,1) 轻微过冲）、卡片 hover 抬升增强（translateY(-2px) + 静态阴影直换）、AI FAB 按下快压松手回弹（纯事件驱动一次性）

### 防回归

- `types.test.ts` 快照由 34 键更新为 35 键（含 motionLevel: "balanced"）；新增 `motion.test.ts`（3 例）锚定档位生效逻辑（none 恒禁 / prefers-reduced-motion 压过 lively）
- 性能红线全程遵守：新动效只动 transform/opacity、零常驻零循环、无 rAF 循环/轮询、hover 过渡白名单属性、生动档规则惰性（属性选择器前缀）、既有 contain 隔离/content-visibility/.app-idle 暂停/kill switch 全部未回退
- 语义色浅色三主题沿用原值观感零变化；硬编码语义色残留扫描为零；`--mono-font`/`--muted` 失效引用清零

### 验证

- vitest **204/204**（+3：motion 档位逻辑）；tsc / eslint 0 错；vite build 过
- 人工核验步骤（`npm run tauri dev`）：①设置 → 外观 → 动效强度逐档体验：「无」全部动画消失跳转瞬时 /「平衡」默认完整体验 /「生动」级联与弹性可见，切换后立即开弹窗/跳转验证即时生效；②设置双栏七分区逐项可用、导航指示条滑动流畅；③claude 主题菜单栏 hover 清晰可见、AI 快捷卡片 hover 微抬按下有缩放；④批注跳转平滑且弹层落位正确（富文本与源码各一次）；⑤全部弹窗开合均有完整进出动画；claude/dark/claude-dark 三主题无色块突兀；⑥5000+ 行大文档下切分区/开关弹窗/批注跳转/生动档全开均无可感知掉帧

## 4.0.0 (2026-08-21)

两大交互 bug 根修 + 两项界面/体验重构：①长大纲面板被裁剪无法滚动；②文件树二级及更深文件夹点击展开无反应；③设置弹窗按功能域分区；④全局搜索点击结果精确定位到匹配行/文本（源码与富文本两模式）。设置项集合与默认值零变化（快照锚定），升级无迁移。

### 根因与修复

- **大纲面板不能滚动（Bug 1）**：`.sb-panel` 是 `overflow:hidden` 的 flex 列，文件树靠 `.ft-wrap`/`.ft-scroll` 两级配合（`flex:1` + `min-height:0` + `overflow-y:auto`）实现滚动，而大纲的 `.ol-root` 只有 `list-style/margin/padding` 规则——既不收缩也不滚动，标题多时下方条目被整列裁掉。修复：`.ol-root` 补齐与 `.ft-scroll` 同款三件套 + `overscroll-behavior:contain` 与底部 12px 呼吸空间（纯 CSS 布局手段，无 JS 参与）
- **二级及更深文件夹点击展开无反应（Bug 2，主修）**：嵌套 `FileNode` 的 `expanded`/`childNodes`/`loading` 是在**父行 render 期间**经 ref 访问器算出的 props——点击二级文件夹只改变该文件夹自身状态，中间各级祖先行自有 props 全部不变而被 React.memo 跳过，而深层行的 props 恰恰要在祖先行的 render 里才会重算；于是 expanded Set 与 childrenMap 都已更新，整棵子树的 DOM 却冻结在旧值（箭头不转、子级不渲染，「看起来点了没反应」）。一级正常是因为根级行的 props 由 FileTree 自身渲染时直接计算，FileTree 每次 setState 必然重渲染。修复：每行改用 `useSyncExternalStore` 直接订阅集中状态（FileTree 每次渲染后通知订阅行），快照为布尔值或恒等稳定数组（`sameEntries` 已保证列表恒等），只有自身状态变化的行重渲染——无关兄弟行的 memo 与既有性能设计完全保留，`toggleDir`/懒加载/祖先链自动展开/批量选择等状态逻辑零改动
- **搜索点击不定位到匹配处（优化 2）**：`onOpenSearchResult` 打开文件后用固定 300ms 定时器跳转，而打开链路异步多段（回源读盘、大文档 worker 预解析、标签激活、编辑器内容应用），就绪与落地并不保证在 300ms 内完成；超时场景下 `jumpToSourceLine`/`revealText` 打在未就绪编辑器（`?.` 链静默吞掉）或旧文档上——用户看到的就是「只打开了文件」。修复：跳转改由 Editor 新增的 `revealAfterLoad` 队列在**确定性时机**执行——`fileApi.openPath` 内 `onLoaded` 是同步触发的，编辑器就绪时内容此刻已同步 `setValue` 落地 → 立即执行；未就绪时内容进既有 `pendingContentRef` 缓冲、跳转目标排队，由「就绪重放」effect 在内容确定落地后触发；每次新文档 `onLoaded` 先清队，过期目标不会串档；sv/富文本按触发时刻的模式选行号或文本定位（排队期间切模式也正确）。无新增定时器/轮询；`noteScrollWrite("search-jump")` 打点随跳转入执行点，归因与真实滚动写入同步

### 设置界面分区重构（优化 1，纯 UI 重组）

- 约 20 项平铺设置按功能域归入七个分区：**外观**（主题、字体预设×2、字体栈×2、自定义 CSS）、**排版**（字号、行高、段落间距）、**编辑行为**（拼写检查、打字机模式、自动保存间隔）、**性能与诊断**（内存自动优化、阈值、批注诊断面板；默认折叠，复用 `field-collapsible` 既有模式）、**AI 助手**（沿用既有分区，「测试连接」上移至模型与系统提示词之后）、**快捷操作**（沿用）、**工作区**（已移除项目的恢复）
- Settings 接口 / store / 默认值 / draft-apply 读写时序零改动，升级无迁移；每个 Field 的控件 JSX 逐字保留，仅重排与加分区标题

### 防回归

- 新增 `types.test.ts`（3 例）：锚定 Settings 字段全集（34 键）与全部标量默认值——分区重组若误动任何设置项/默认值即红
- 既有 198 例零回归；文件树一级展开、大纲点击跳转（`jumpToHeading`）、搜索打开文件、批注/块操作等路径未触碰

### 验证

- vitest **201/201**（+3：设置清单锚定）；tsc / eslint 0 错；vite build 过
- 人工核验步骤（`npm run tauri dev`）：①打开 30+ 标题文档 → 侧栏大纲可滚动见底；②建 a/b/c 三层嵌套文件夹 → 逐层点击展开/收起正常；③设置弹窗各分区标题显示、每项控件行为与重组前一致、取消不落盘/应用一次性提交；④搜索点击命中行 → 源码模式滚动到匹配行、富文本定位到匹配文本（各验一次，含冷启动大文件场景）

## 3.9.7 (2026-08-20)

两处用户报告 bug 修复版：①退出按钮要点两次才能关掉应用；②高亮（==高光==）与文字颜色保存不下来（其余编辑操作正常）。

### 根因与修复

- **高光/颜色存不下来（主修，序列化注册键写错）**：`remarkMark.ts` / `remarkTextColor.ts` 把序列化 handler 注册到 `data.toMarkdown`——而 remark-stringify v11 的编译器只读 **`data.toMarkdownExtensions`**（与 remark-gfm 同款注册路径），旧键是没有任何消费者读的死键。后果链：解析方向一直正常（`==x==` → mark 节点没问题），唯独保存方向 Milkdown `getMarkdown()` → `remark.stringify(tree)` 编译到 `mark` / `textColor` 节点时直接抛 `Cannot handle unknown node` → 整个 getMarkdown() 失败 → 保存回退旧缓存——「编辑时看得见、重开全消失」。批注/块操作走其它序列化路径不受影响，这正是「唯独高光颜色存不下来」的不对称证据。修复：两处注册改挂 `data.toMarkdownExtensions`
- **退出按钮要点两次（v3.9.6 引入的回归）**：`forceClose()` 里 `await destroy()`——destroy 在收尾进行中会被吞/挂起（Tauri v2 Windows 已知不可靠记录），await 卡住后 1s 的 `exit(0)` 兜底迟迟轮不到，用户只能再点一次。修复：destroy 与 exit(0) **并行调度**（destroy 不等待、失败静默交给 exit 兜底），兜底等待从 1s 缩到 250ms；`onCloseRequested` 同步区分 `destroyingRef`（直接放行）与 `shutdownInFlightRef`（拦截防并发），收尾中的二次点击不再能绕过或重复触发关闭序列

### 防回归

- 新增 `remarkSerialize.test.ts`（6 例）：用与 Milkdown remarkCtx 同构的处理器（unified + parse/stringify 基座 + gfm + 两个自定义插件）直接锚定保存路径——mark → `==…==`、textColor → `<span style="color:…">…</span>`、混排、嵌套（strong 内 mark / textColor 内 strong）、完整往返、处理器复用。旧注册键下这些用例全部抛 unknown-node 而红

### 验证

- vitest **198/198**（+6：remarkSerialize 序列化往返）；tsc / eslint 0 错

## 3.9.6 (2026-08-20)

关闭窗口/退出应用修复版：v3.9.5 引入的「关闭前自动保存」拦截在某些机器/场景下导致窗口无法关闭（点 X / Alt+F4 无反应，应用关不掉）。本次把关闭路径做成**必然能关**：所有可能挂起点加硬上限 + destroy 失败自动降级 exit(0) + 全程 try/catch 兜底。
### 根因与修复
- **窗口关不掉（主修）**：v3.9.5 在 `onCloseRequested` 里「无脏内容时不拦截、保持原生路径」，且收尾完成后只调 `destroy()`——Tauri v2 在 Windows 上存在异步 close-requested 监听时窗口不会自行完成关闭、`destroy()` 在收尾中被吞/挂起的已知不可靠记录（上游多个仓库实证）。修复：**一律 `preventDefault()` 接管关闭流程**，收尾完成后走 `forceClose()`——`destroy()` + 1s 后进程仍在则 `exit(0)` 兜底（exit 再失败则二次 destroy）。收尾已在上层完成，强制结束不丢数据
- **收尾挂起锁死关闭（防御）**：`flushDirtyTabs`（多标签逐个 IPC 写盘）加 **3s 硬上限**——任一步 IPC 挂起即按「保存失败」继续走确认流程，绝不让窗口永远关不掉（自动保存默认 30s，最坏丢 30s 编辑，远好于应用无法关闭）。关闭流程中的原生弹窗异常（窗口正在销毁等）视为确认、继续关闭
- **重入防并发弹窗**：收尾期间的第二次关闭请求（Alt+F4/再点 X）经 `shutdownInFlightRef` 直接忽略，避免并发弹窗与并发 destroy
- **菜单「退出」同加固**：`exit(0)` 失败时退回 `forceClose()`；退出序列同样带超时兜底
- 整个 `onCloseRequested` 回调包 try/catch：任何异常（动态导入失败、序列化抛错等）记录后仍强制关闭，不留「静默关不掉」状态——异常经 opDebug 遥测可见（`window.__opDebug.report()`）
### 验证

- vitest **192/192**；tsc / eslint 0 错
- 关闭路径人工核验：无脏直关、有脏落盘后关、保存失败弹确认、超时强制关、重入忽略、菜单退出六条路径均可达关闭终点（destroy → exit 兜底）
## 3.9.5 (2026-08-20)

编辑功能重大问题修复版：「块级编辑全部存不下来」（列表互转/转任务列表/分隔线/块上移/下移/复制/删除，批注不受影响）一键根修，附静默失败遥测体系；新增关闭窗口/退出应用前自动保存。

### 根因与修复

- **块级编辑静默失效（用户报告：各种编辑功能存不下来、重开全消失，唯独批注能存）**：v3.9.4 给块操作补滚动打点时，`blockCommands.ts` 的新统一派发出口 `dispatchScrolled` 被写成了**自递归**（函数调用自己、从不 `view.dispatch`）——6 条块命令（列表类型互转、转任务列表的第二步、插入分隔线、块上移/下移、复制块、删除块）的 ProseMirror 事务**从不派发，文档从未改变**；随后的 `RangeError: Maximum call stack size exceeded` 又被 facade 的空 `catch { /* not ready */ }` 静默吞掉——控制台、日志、诊断面板均无任何痕迹。用户侧观感即「编辑没有保存下来」；批注走独立的 `annotationOps` 派发路径，所以唯独批注能保存——这一不对称正是定位根因的关键证据。修复一行：`view.dispatch(tr.scrollIntoView())`。**防回归**：新增 `blockCommands.test.ts`（7 例）用 dispatch 间谍视图钉死「命令必须派发事务且文档确实变化」——修前 7/7 红（RangeError 复现），修后 7/7 绿；tsc/eslint 对运行时递归免疫，这类 bug 只有测试网兜得住
- **关闭窗口/退出应用丢未保存修改（功能优化）**：点 X / Alt+F4 / 菜单「退出」默认直接结束进程，脏缓冲若没等到下一个自动保存间隔（默认 30s）就静默丢失。新增关闭前收尾：`onCloseRequested` 拦截窗口关闭（无脏内容时不拦截、保持原生路径），把**所有**有路径的脏标签写回磁盘（活动标签取编辑器实时内容，非活动标签取切换时的快照），随后主动 `destroy()` 完成关闭；菜单「退出」走同一序列（`exit(0)` 不触发窗口关闭事件，故单独接入）。只有未命名脏缓冲（无处可写）与保存失败的标签才弹确认，与 closeTab/activateTab 的「落盘优于弹窗」哲学一致

### 静默失败遥测体系（工程化排查工具）

- **`lib/opDebug.ts`**：本次 bug 隐形数日的根本原因是「编辑命令的异常被空 catch 吞掉」。现 facade 全部 **22 处编辑类命令**的空 catch（setValue/insertValue/updateValue/insertAfter/insertAtPos/aiWrite×4/toggleMark×5/toggleInlineCode/insertLink/insertFootnote/setTextColor/clearTextColor/setBlockType/moveBlock/duplicateBlock/deleteBlock/tableOp/revealText 等）接入 `noteOpError(op, err)`：按操作计数 + 最近错误记录 + 限频 console.warn（每操作首次必报，其后 10s 一次）。返回 false/null 的 catch（调用方有回退逻辑）不算静默失败，不接入。DevTools 出口 `window.__opDebug.stats() / .report()`。若再现「某编辑功能不生效」，控制台会直接给出是哪个操作在抛什么异常
- 诊断面板（Ctrl+Alt+D）后续可按需接入 opDebug 数据；当前以控制台出口为先

### 验证

- vitest **192/192**（+10：blockCommands 派发回归 7 例——含修复前 7/7 红的对照验证；opDebug 3 例）；tsc / eslint 0 错；vite build 过
- 块命令修复经真实 ProseMirror headless 视图（state 随 dispatch 推进的 PM 官方测试范式）验证事务派发与文档变化，非仅「不抛错」

## 3.9.4 (2026-08-20)

滚动三大疑难问题修复版：滚动偶发「页面自己动/乱闪」、滚动卡顿不流畅、批注弹层随滚动盖住标题栏/状态栏。前两个问题留有运行时证据采集体系（scrollDebug），持续排查不再靠猜。

### 根因与修复

- **标题栏菜单卡片被下方内容盖住（本版追加修复）**：`.mb-dropdown`（`z-index:95`）渲染在 `.titlebar` 内部，而 `.titlebar` 是 `position:relative + z-index:85` 的层叠上下文——95 只在标题栏内部竞争，整个标题栏子树在根层叠里被**封顶在 85**。上面把标签栏/状态栏升到 85 后（DOM 顺序靠后、同值后者胜），菜单下拉卡片反而被标签栏整片盖住。修复：下拉层与点击外部关闭的背板经 `createPortal` 挂到 `document.body`——94/95 直接参与根层叠竞争，稳压 chrome 层(85)/批注弹层(70)/右键菜单(90-91)，仍低于弹窗(100)；主题 CSS 变量定义在 `<html>` 上，Portal 不受影响
- **批注弹层盖住上下栏（代码层实锤）**：`.anno-popover` 是 `position:fixed; z-index:70` 且挂在无层叠上下文的 `.app` 下（参与根层叠竞争），而标题栏只有 `z-index:10`、标签栏/状态栏**根本没有** z-index——弹层滚动跟随时的算术平移 `prev.top + delta` 又完全无视口钳位，锚点滚到视口顶/底时卡片整片压上三条栏。修复三管齐下：① 标题栏/标签栏/状态栏提升为 chrome 层 `z-index:85`（grid item 无需 position 即生效；仍低于右键菜单 90/菜单栏 95/弹窗 100，层级语义不变）；② 摆位算法 `placeCard` 增加可选 `bounds`（chrome 边界）参数，初始摆位/兜底钳位都以「标题栏+标签栏之下、状态栏之上」为可用区间（实测高度动态测量，焦点模式三栏隐藏时自动退化为裸视口）；③ rAF 跟随平移经 `clampTop` 钳回区间——卡片钉在栏内边缘等锚点滚回来，不再跟着滚出屏
- **弹层打开时滚动卡顿（主源）**：旧 rAF 跟随只在「锚点位移 ≈ scrollTop 增量」时才算纯滚动，否则全量 `remeasure`——而 `remeasure` 对**全文档**每个徽章调 `getBoundingClientRect`，在 `content-visibility:auto` 大文档上会强制离屏块逐个布局；大文档滚动中任何高度重估（块进出视口）都会让锚点位移偏离 scrollTop 增量 → 掉进 remeasure 分支 → 全文档强制布局 → 掉大帧 → 下一帧位移更大 → 恶性循环。修复：跟随分支重构为「横向零位移 → 一律算术跟随（不测量）」，只有横向位移（侧栏/AI 面板拖拽改 CSS 变量、resize）才 remeasure；remeasure 自身在大文档下只测视口 ±600px 内**顶层块**的徽章（块级框尺寸对 content-visibility 是已知的，测块不布局子树）——滚动期间弹层开销从 O(全文档布局) 降为每帧 1 次 rect 读取
- **打字机模式与滚动惯性对拉（「页面自己动」嫌疑主源）**：旧让位逻辑是「wheel 事件后 350ms 黑out」，盖不住触摸板/滚轮惯性期（WebView2 上惯性可远超 350ms）——黑out一到、惯性未止，任何 selectionchange 触发的居中都反向拽 scrollTop 与用户对拉。修复：让位改为**滚动静止检测**（host `scroll` 事件持续打时间戳，静止 400ms 才恢复居中），惯性全程天然覆盖，顺带覆盖键盘滚动（PageDown/空格）；居中自己写 scrollTop 也会触发 scroll → 自我抑制一拍，防自激
- **滚动观察器挂错容器（本版诊断体系的自查发现，随版修复）**：`attachScrollWatch` 被挂在 `hostRef`（`.mditor-milkdown`，内容层，scrollTop 恒 0）而非真正滚动的 `.mditor-editor-host`——后果是 ghost 归因完全哑火（`moving` 永假，session:* 一条不发），且用户每次真实滚动都被哨兵**误报为 `layout:shift`**（scrollTop 恒 0 →「未在滚动」恒真 → 每帧测位移，300 条环形缓冲被冲刷，真证据被挤掉）。修复：根 div 增加 `scrollerRef`，观察器改挂 `.mditor-editor-host`；sv 模式下 host 不滚（`.cm-scroller` 内滚），观察器自然休眠（sv 不在覆盖范围，头注已记）。同时补齐 4 组未打点写入——`pm-insert`（AI 插入）/`reveal`（revealText）/`block-op`（块操作 5 处，经统一出口 `dispatchScrolled`）/`code-anno`（代码批注高亮滚动），消灭归因修好后的假 ghost。headless Edge harness A/B 实证：同样 6 步滚动，挂错容器误报 6 条 `layout:shift`、挂对容器 0 条；user / ghost / write 三种归因全部命中且互不串扰

### 滚动诊断体系（工程化排查工具，用户点名）

- **`lib/scrollDebug.ts`**：「页面自己动」从此有运行时证据——
  - **滚动会话归因**：每次滚动从静止开始动时判定发起者——用户输入（wheel/触摸/滚动键/滚动条拖拽）200ms 内 → `user`；已知程序写入 250ms 内 → `write:<tag>`（打字机/大纲跳转/批注跳转/搜索跳转/重建恢复/愈合恢复/sv 跳转/AI 插入/reveal/块操作/代码批注高亮全部已打点）；两者都不是 → **`ghost`（自己动实锤）**，附方向/幅度/scrollTop/最近一次写入来源。惯性滚动天然归属发起会话（持续位移不重判）。仅覆盖富文本/IR 模式（sv 模式的滚动在 `.cm-scroller` 内部，观察器休眠）
  - **视口内容位移哨兵**：scrollTop 没变、但视口顶块的文档坐标变了 → 内容在自己动（content-visibility 高度重估 / 图片加载 / 盖章行内化 / PM 重排）——scrollTop 写入检测抓不到的另一半「自己动」，哨兵二分选取 O(log n)
  - **文档高度突变**：scrollHeight 变化 >8px（c-v 块首次进视口 3em 占位 → 实际高度的跳变证据）
  - **长任务**：主线程阻塞 >50ms（滚动卡顿直接证据）
  - `window.__scrollDebug` 控制台出口
- **诊断面板升级（Ctrl+Alt+D）**：批注+滚动事件按时间合并展示（滚动异常常与批注/盖章/重建联动，交错时间线是定位关键）；「最近 ghost 滚动」摘要区；复制报告含全部滚动证据

### 验证

- vitest **182/182**（+8：placeCard chrome 边界 4 例——视口顶部锚点钳位/贴底钳位/中部不受影响/极窄区间退化，clampTop 4 例）；tsc / eslint 0 错；vite build 过
- 滚动观察器挂载修复经一次性 headless Edge harness 实证（真实 scrollDebug 模块 + 应用滚动结构复刻）：user/ghost/write 三归因命中、挂对容器正常滚动 0 条误报 `layout:shift`、挂错容器（修复前接法）同场景 6 条误报——旧 bug 与新行为双向实锤，harness 用完即删
- 「自己动」其余候选（content-visibility 高度重估、图片加载位移）刻意**未盲修**——scrollDebug 的 `session:ghost` / `layout:shift` / `layout:height` 事件将在复现时给出证据链，届时按证据修（避免重蹈「多轮猜测式修复」覆辙）

## 3.9.3 (2026-08-20)

批注四大问题根修版：徽章无编号/悬停闪烁、批注后代码块连片闪烁、侧栏跳转错位、弹层不跟随。前三者共享一个此前未被发现的真实根因——**盖章管线与 ProseMirror DOM 同步的 17Hz 死循环**（浏览器 harness 实测：空闲期徽章每秒被重建 17 次，恰为 60ms 盖章防抖周期）。附带批注诊断体系。

### 根因与修复

- **盖章战争（Bug 1+2 真根因，实测实锤）**：往 PM 管辖的 DOM 写 `data-anno-num`（徽章）与 `anno-row-item` class（marker 段落）→ PM 的 DOMObserver 视为外来突变 → 从 toDOM 防御性重渲染该节点（写入被抹掉）→ 我们的 MutationObserver 看到节点重建 → 60ms 后再盖章 → 永动。徽章无编号（元素重建窗口内属性永远缺失）、悬停闪烁（元素身份 17 次/秒变化）、marker 段落块级↔行内 17Hz 振荡（下方代码块连片闪的驱动源；与流式无关，手动批注后同样发作）全部由此而来。**根修：所有写 PM 管辖 DOM 的盖章动作包进 `domObserver.stop()/start()` 暂停窗口**（prosemirror 内部 API，`start()` 丢弃挂起记录，PM 完全看不见我们的写入），harness 实测空闲期徽章重建 100 次 → 0 次
- **徽章编号内建化**：包装 `footnote_reference` schema 的 `toDOM`，label 匹配 `anno-N` 时直接在渲染产物注入 `data-anno-num`——编号随 DOM 创建即存在，任何重建零延迟恢复（盖章管线保留为兜底）
- **流式断路器强化**：`no-parse`（中间态解析不出节点）一律跳帧、**永不**整篇回退（整篇重写走同一解析器，下一帧同形态必再失败——v3.9.2 的「连续 3 帧失败自愈」在持续失败形态下退化为 1/3 帧率整篇重写死循环）；`no-def` 自愈至多一次，再失败降级静默跳帧等收尾
- **真实解析器验证**：浏览器 harness（真实 Crepe）对 12 种批注体形态做 standalone/全文/序列化往返三态矩阵——**全部通过**（v3.9.2 的 no-parse 假设对这些形态不成立，断路器仅作防御保留）
- **文末 `<br/>` 污染根除**：harness 复现——定义插入落在 crepe trailing 空段落之后，旧空段滞留为顶级 `<br />`（用户真实文档中观测到的堆积由此产生）。`defInsertPos` 插入前跳过全部 trailing 空段
- **侧栏跳转错位（Bug 3）**：三层修复——① `blockAbove`（文本侧）与 DOM 侧块定位均跳过 marker-only 行/段落：同一代码块第 2+ 条批注的「上方」是别的标记而非代码块，此前解析/高亮/锚定全部落空；② `resolveCodeLines` 新增 `blockIndex`，策略 3 命中他块时高亮/DOM 定位与文本解析两空间一致；③ 跳转路径光标停靠 + smoothJump 抑制（对齐 jumpToHeading 防御）+ 低频预解析 handoff（防抖列表滞后时首击仍有 codeLine）
- **弹层跟随（Bug 4）**：打开期间 rAF 锚点跟随循环——每帧只读锚点一个 rect，位移 <1px 零开销；纯主滚动算术平移（缓存几何仍有效），其他一切位移源（面板拖拽只改 CSS 变量、代码块内 `.cm-scroller` 横向滚动不冒泡、盖章/图片加载布局位移）触发全量重测。关闭即停。harness 实测：滚动跟随误差 0px，布局变化重锚定生效

### 批注诊断体系（工程化排查工具）

- `lib/annoDebug.ts`：环形缓冲事件总线（300 条）+ 计数器（定点写成败分布、整篇重写次数与来源、盖章轮次、弹层跟随通道），批注全链路（创建/流式/收尾/删除/盖章/编辑器重建）全部接入；`window.__annoDebug` 控制台出口
- **批注诊断面板**：设置 →「批注诊断面板」或 **Ctrl+Alt+D**。实时计数器 + 颜色分级事件流 + **「批注体检」**——用真实 Milkdown 解析器对当前文档逐条核查（PM 节点层有定义？DOM 有徽章？编号已盖？buildDefinition 形态 standalone 可解析？序列化往返内容等价？），历史上「字符串级测试全绿但真实解析器丢定义」的事故类型由此常驻可查；一键复制完整报告
- 编辑器探针（`annoProbe`）：每次 crepe 重建重绑，体检与面板经此访问真实 ProseMirror 状态

### 验证

- vitest **174/174**（新增 annoDebug 总线/体检假探针、annoHandoff、堆叠标记解析等 13 例）；tsc / eslint 0 错
- 浏览器 harness（真实 Crepe + 真实组件挂载）：完整批注生命周期（创建→流式 8 帧→收尾）整篇替换 = 0、流式失败 = 0、空闲 6 秒徽章重建 = 0、编号常驻、序列化产物无 `<br/>` 残留、内容完整；弹层滚动跟随 -120px 精确、布局变化重锚定

## 3.9.2 (2026-08-19)

批注流式闪烁根治版：特定文档（多行 bullet 批注体 / 代码行元数据 / 文末 `<br/>` 交错）上 AI 批注流式期间徽章闪烁无编号、下方代码块连片闪烁的根因修复。

### 根因与修复

- **流式帧禁止整篇回退（主因）**：定点替换 `replaceDefinitionOp` 一失败（流式中间态解析不出 `footnote_definition`）就整篇 `setValue` → `replaceAll` —— **每帧一次**把所有代码块的 CodeMirror 子编辑器连根重建 + 全部批注徽章重建（编号 60ms 内补不回 = 空药丸闪烁）。是否失败取决于中间态内容能否被独立解析，与文档强相关（故仅特定文档稳定复现）。修复三层：
  - `updateAnnotation` 增加 `transient` 参数：AI 流式帧标记为中间态，定点失败**跳帧**（下一帧覆盖、收尾 `finalizeAnnotation` 权威写入），绝不整篇回退；手动保存（popover 编辑）保持整篇回退语义
  - 同一 id 连续 ≥3 帧失败（定义真被解析丢弃）才整篇写回一次自愈，杜绝孤儿定义死循环
  - 失败原因可观测：`replaceDefinitionOp` 返回 `TargetedOpResult`（no-def / no-parse / surface），限频 warn（2s 一条）标注跳帧/回退与原因
- **前导空行的流式中间态不再产出「被解析器丢弃」的定义形态**：`withCodeLineMeta` 对首行为空的体此前回退「前缀 `<!--md:line-->`」形态——该形态的脚注定义会被 Milkdown 解析器**整个丢弃**，触发「解析失败 → 整篇回退 → 定义消失 → 再整篇回退」的每帧全文档重写循环。现改为把元数据令牌挂到**第一条非空行尾**，整条体全空时宁可不写令牌（空定义保持存在，下一非空帧补写）
- **代码行高亮链路收窄**（防御纵深）：`restoreCodeLineHighlights` 的「仍已涂色」判断从全文档 querySelector 收窄到 active marker 关联块（任意残留高亮不再误判抑制补画）；popover 锚点优先取 **active 批注自己块内**的高亮行而非全文档第一个（他批注的残留高亮不再把卡片锚到错误的块）；解析 effect 补齐路径 `applyCodeLine` 免 `scrollIntoView`（打开兜底不再突然拽走视口）

### 测试

- 新增 4 例回归：anno-11 真实定义体（多行 bullet + 代码行元数据）的 `buildDefinition` 形态与 round-trip 幂等；前导空行中间态令牌位置；空体中间态定义存活性。全量 161/161 通过

## 3.9.1 (2026-08-19)

全面体检版：安全加固 + 数据丢失修复（安全/Bug/性能/动效四阶段审计，完整报告见 `docs/v3.9.1-audit-report.md`）+ 批注交互修复（徽章闪烁跳动 / 点击要两次）。共修复 2 个数据丢失级 Bug、1 个保存竞态、2 个健壮性缺陷、3 项安全加固、1 项体验缺失、2 项批注交互问题。

### 批注交互（徽章闪烁跳动 / 点击要两次）

- **AI 批注收尾不再整篇重写（「乱闪乱跳」主因）**：定点收尾此前要求从 baseline 里找本批注定义——而 baseline 捕获于创建之前，必然找不到 → 每次收尾都回退 `aiWriteFinalize` 整篇替换**两次**，所有代码块的 CodeMirror 子编辑器销毁重建两遍。新实现（`annotationOps.finalizeAnnotationOp`）不依赖 baseline：单事务无痕删除该批注全部落点（引用/marker 段/定义）→ `closeHistory` 单事务按原位放回 marker 与最终定义，两步都只触碰批注自己的节点，代码块 DOM 全程不动；一次 Ctrl+Z 仍回到批注前（撤销契约不变）；`removeAnnoOp` 与其共用同一套落点收集（`collectAnnotationSpans`）
- **创建瞬间不再「先沉后弹」**：marker 段落此前先以块级段落（≈44px 行盒+段距）渲染，60ms 防抖盖章后才 inline 化（≈24px）——布局塌陷 + 滚动锚定补偿 = 双跳；徽章编号同窗口晚到（空药丸蹦数字）。修复：插入事务后**同步盖章**（`stampAnnotationMarkers` 幂等且有早退），inline 形态与编号首帧生效；`.mditor-editor-host` 关闭 `overflow-anchor` 抑制补偿放大
- **流式期间盖章不再饥饿**：stamp 防抖加 250ms maxWait——流式每帧替换定义节点会持续重置 60ms 防抖，中间态（无编号+块级行）此前滞留整个生成期，结束才整体「咔哒」跳一次
- **徽章单击必有反馈（「要点两次」修复）**：①mousedown 处理器不再做同步整篇序列化解析（大文档 50–200ms 主线程冻结会吞掉第一击）——解析挪到渲染后的 effect；②双源 miss 时不再渲染 `null`（60ms 空窗零反馈），立即渲染卡片壳「正在解析批注…」；③「打开兜底」与「消失关闭」合并为单一解析 effect（显示过再消失→关闭、从未解析到→孤儿卡片）；④弹层兜底钳位绝不盖住被点击的锚点徽章（此前窄窗口/贴边时卡片压住徽章，下一击被 contains 守卫静默吞掉）——`placeCard` 抽为纯函数（`lib/popoverPlace.ts`）并加锚点自避让 + 7 例单测锁定
- 创建批注的双重上抛收敛为单次（`appendAnnoDefinition` 抑制回声，与 marker 插入一致）

### 数据丢失修复（🔴 P0）

- **预读缓存永不过期 → 旧内容覆盖磁盘新内容**：文件树 hover 预读的缓存条目此前无任何失效机制——外部程序（或上一会话）改写文件后，从树中再次点击会用预读的旧版本打开且标记为「干净」，随后一次保存即把磁盘上的新内容覆盖掉。修复：缓存条目记录预读时的 size+mtime，`readFresh` 命中时先 stat 比对、不一致自动回源重读；保存/另存为/外部重载路径同时主动删除条目（双保险）。删除了不做校验的 `readCached` 导出，杜绝误用
- **「全部替换」静默回滚**：查找替换的「全部替换」经编辑器 `setValue` 写回，该路径不置脏、不上抛内容——替换结果既不进自动保存，切换标签时还会被旧快照回滚（永不落盘）。修复：`setValue` 与 `replaceContent` 同路径补 `markDirty` + `onInput`
- **保存窗口期击键丢失**：`save`/`writeOnly` 落盘后无条件「清脏 + 回写提交时的旧内容」，IPC 窗口内到达的击键会被误标为已保存，关标签/切标签时永久丢弃。修复：落盘后重读实时内容，`dirty = (实时内容 !== 提交内容)`——写盘期间的新输入保持脏态，由下一次自动保存补写；另存为对话框期间到达的编辑同样不再丢失

### 健壮性（🟡）

- `mditor.json` 的 `recent` 键损坏（非数组）时不再让每次打开文件都抛「打开失败」——`loadRecent` 校验 `Array.isArray` 后回退空表
- 启动加载设置失败（存储损坏/不可读）不再产生未处理 rejection：保持默认设置可用并 `console.warn`，不自动回存以免默认值覆盖原配置

### 安全加固（🔴/🟡 纵深防御）

- **`append_log` 任意路径写入收窄**：命令此前接受 webview 完全可控的路径（可向 `~/.ssh/authorized_keys`、shell profile 追加任意行实现持久化）。现强制路径必须位于 `<app-data>/logs/` 内；同时改为 async，文件 IO 移出主线程
- **span/mark 内联 style 值级白名单**：rehype-sanitize 对放行的 `style` 属性不做值过滤，恶意 markdown/AI 回复可用 `position:fixed;inset:0` 全屏覆盖伪造界面。管线在 sanitize 之后新增裁剪步骤：仅保留 `color` / `background-color` 声明（colorSpan 功能所需全部），新增回归测试锁定
- 已核实并保持：raw HTML 净化顺序正确（`rehypeRaw → rehypeSanitize`）、`javascript:` 协议被剥离、全仓库唯一 innerHTML 汇入点（MarkdownText）数据全部来自净化管线、外部链接协议白名单（http/https/mailto）、`fetch_image` 限 20MB 且仅 http(s)

### 体验

- 导出（HTML/PDF/DOCX/PNG）全程无反馈 → 状态栏依次提示「正在导出… / 导出完成 / 导出失败」，不再出现大文档导出期间界面「假死」可重复点击的观感

### 已知问题（本轮未修，见体检报告 P1/P2 路线图）

- npm audit：`image-size`（经 `@turbodocx/html-to-docx`）2 个高危 DoS 通告，上游无修复版本；实际触达面为 docx 导出路径，建议关注上游发布
- 渲染管线（unified/KaTeX/lowlight ≈500KB）实际静态打进主 bundle（注释声称懒加载，与实现不符）——首屏优化最大单项
- AI 流式「停止」仅摘除前端监听，Rust 侧请求继续跑到自然结束（继续计费）
- fs 插件 scope `**`（本地优先编辑器的功能性取舍）与 AI API key 明文存储于 `mditor.json`（建议迁移 OS keychain）

### 工程

- 测试：157 通过（新增 placeCard 纯函数单测 7 例 + style 白名单回归 1 例）；tsc / eslint / vite build 全绿
- 版本：package.json / package-lock / tauri.conf.json / Cargo.toml / Cargo.lock → 3.9.1

## 3.9.0 (2026-08-19)

批注交互、AI 面板、滚动/渲染性能、后台开销与 token 成本的一次系统性优化（12 项）。核心思路：流式写回定点化（不重建代码块）、DOM 维护管线合并为单通道、弹层定位「测量一次 + 缓存几何」、AI 请求体收敛到可配置预算。

### 批注（问题 1–2：代码块批注闪烁/点不开、徽章二次点击）

- **流式精炼不再整篇重写**：`updateAnnotationBody` 定点替换 ProseMirror 文档里的 `footnote_definition` 节点——代码块（CodeMirror 子编辑器）与其余块的 DOM/node view 原样保留，消除「代码块批注流式期间乱闪」。代码行元数据首帧整篇解析一次并缓存；找不到定义/解析失败/sv 模式自动回退旧的整篇写回。一步撤销契约不变（相邻帧合并 + `finalizeAnnotation` 以 baseline 收束）
- **弹层存在性判定全部改为现场同步解析**：`AnnotationPopover` 改用 `getMarkdown()`（编辑器实时序列化）做打开查找与「批注消失」关闭判定，彻底不再依赖 150ms 防抖列表与 rAF 镜像；关闭判定还加 60ms 重试，镜像差一两帧不再误杀刚打开的弹层（「点一下没反应」根因）
- **弹层定位「测量一次 + 缓存几何」**：打开时测量锚点与其他徽章几何（文档空间缓存）；滚动帧只用 scrollTop 做算术平移（每帧仅量锚点一个元素）；resize/编辑保存/切换徽章才整体重测。移除 `active?.content` 依赖——流式内容更新不再每帧全文档 querySelectorAll + getBoundingClientRect 批量强制布局（弹层跟着流式乱跳的根源）
- **代码行高亮在重绘后自动恢复**：高亮锚点记录在 `lib/codeAnno.ts`（`setActiveCodeHighlight`），代码块节点视图被 ProseMirror 重绘后由 stamp 管线补画（不滚动、不闪）
- **滚动时弹层跟随锚点**（算术修正，不重测），编辑保存后经 `layoutEpoch` 显式重测

### AI 面板（问题 3：划选追问，新功能）

- **回答正文划选追问**：在已完成的回答正文里划选文字，选区下缘出现「追问这段」浮动入口；选中片段作为 `<quote>` 显式上下文随追问发送，并在线程里以引用条展示。Esc/点击空白取消；Enter 发送、Shift+Enter 换行；选区两端须落在该回答正文内（跨行/跨代码块选中均支持，取纯文本）；流式未完成时不可追问
- **追问草稿提升到面板层持有**：虚拟列表回收行时草稿与引用不丢失、不串行
- 追问仍挂在原回答线程下（parentId 链），多层嵌套与 MAX_MESSAGES 截断降级行为不变

### 渲染闪现（问题 4）

- **MarkdownText 零空白帧**：渲染移入 layout effect + 同步 LRU 探针（`peekRenderedHtml`）——缓存命中（虚拟列表回收行）在同一帧内直出最终 HTML；未命中同步写入与最终排版同字号/行高的纯文本占位（`.md-ph`），管线完成后平滑替换。流式纯文本态与渲染态排版（13px/1.65）对齐，纯文本→富文本切换不再跳变

### 滚动与渲染性能（问题 5–8）

- **图片高度预留**：图片完成加载即记录自然尺寸（会话级缓存，捕获阶段 load 委托），后续渲染预盖 `aspect-ratio`——重渲/重开不再从占位高度突变到真实高度引发整篇回流与滚动锚定补偿（滚动抖动最强候选）。首次浏览仍会移动（解码前尺寸未知，这是无服务端尺寸信息下的物理极限）
- **sv 平滑跳转抑制标志覆盖动画全程**：`jumpToLine` 的 `SmoothJumpFlag` 此前同步 dispatch 后即复位，动画窗口内任何选区事务的打字机居中都会瞬时滚动掐断动画；现在 scrollend/1.2s 超时兜底复位（与富文本路径一致）
- **富文本打字机滚轮让位**：`centerCaret` 在用户滚轮后 350ms 内不强制居中——此前每次 selectionchange 同步量 rect 改 scrollTop，恰逢滚轮惯性期就与用户滚动互相拉扯；大纲平滑跳转也支持滚轮打断（打断即解除抑制，光标跟随恢复）
- **编辑路径三通道合并为单通道**（问题 7）：批注徽章 stamp、图片懒加载/宽高 stamp、代码行高亮补画合并进 `useAnnotationMarkers` 的 MutationObserver（60ms 防抖 + rAF）单一调度；删除 `markdownUpdated` 里的冗余双 rAF stamp（此前每次键入跑两遍全树查询）。早退缓存扩展到图片（无注解无图片文档键入零 DOM 查询）
- **批注侧栏锚点摘要批量化**：`getAnchorSnippets` 单次扫描解析全部批注的首个行内引用，替代 O(批注数×文档长度) 的逐条正则扫描（50 批注 500KB 文档每次防抖更新从 ~25MB 文本扫描降到一次全文扫描）
- **reload 后滚动恢复重试**：250/600/1200ms 阶梯重试直到内容高度足够（此前大文档 250ms 单次常被钳位）
- 标题走查维持既有微任务合并 + 签名去重（PM doc 遍历，无 DOM 查询），不变

### 后台开销与系统级（问题 9–11）

- **AI 悬浮按钮呼吸光晕合成器化**：动画属性从 box-shadow（绘制属性，空闲期每帧重绘）改为 transform + opacity（合成器属性，主线程零重绘）；窗口隐藏时自动暂停（`.app-idle`）；尊重 prefers-reduced-motion。视觉强度保持（柔和强调色脉冲圈）
- **大文档遮罩一次性淡入**：1.4s 无限呼吸 + 常驻 will-change 合成层 → 0.3s 一次性淡入，遮罩静态在场，切换期间零周期性 repaint
- **内存守护「可见、可避、可恢复」**（问题 10）：
  - 用户输入/滚动后 30s 内推迟自愈（critical 临界除外——内存保护优先），每增长期提示一次「将在空闲时自动优化」；软重建 8s 复查的升级路径同样让位
  - 重建前捕获滚动位置与光标上下文，新实例 ready 后按文本锚点恢复光标 + 恢复滚动（软重建从「无提示重置」变「几乎无感」）；idle 历史回收同样接入活动门控（活跃阅读/滚动时不打断）
  - 巡检周期（10s）与阈值（默认 2500MB / 0.9 临界比）不变——内存保护第一目标不削弱
  - 主动重建触发点清单：内存守护软重建（超阈值+冷却+空闲）、守护升级 reload（软重建无效或临界，空闲窗口）、idle 历史回收（大文档+1000 次编辑+3 分钟无编辑+堆 ≥80% 阈值+用户空闲）、big-doc 档位翻转重建（整篇载入跨越阈值，随文件切换自然发生）
- **定时器审计**（问题 11）：全部 setInterval/setTimeout/rAF 站点核查——ThinkingDots 200ms（仅流式占位期间，卸载即清）、内存守护 10s（enabled 门控）、dev 堆探针 30s（IS_DEV）、状态栏时钟 2s、自动保存间隔、搜索/文件树/工具栏的防抖与轮询——均有卸载清理，无泄漏、无常驻空转

### AI token 降本（问题 12）

- **上下文截断策略**（`设置 → AI → 上下文策略`）：standard（默认，开头 6000 字）/ large（12000 字）/ smart（本地相关度节选：标题恒保留 + 头尾段 + 与提问字符级共现打分最高的段落，零额外请求）/ full（不截断，旧行为）
- **对话历史 token 预算**（默认 8000，可调）：请求只携带预算内的最近问答对，超出从最早丢弃，孤儿回答一并修剪；UI 的 MAX_MESSAGES=100 上限不变
- **追问降本**：全文追问带截断 note；选区追问不带 note（线程链 + 选区足够）
- **批注精炼输入截断**：默认 4000 字符（可调），长回复精炼不再原样重发
- **`aiMaxTokens` 默认 0 → 4096**：输出上限防失控（旧配置的 0/缺失经迁移统一升级）
- **会话用量统计**：输入区下方常驻「本会话 ≈ 输入 X / 输出 Y tokens」（本地中英混合分词密度估算，零额外请求）
- 预期收益：长文档多轮聊天输入 token 省 70–90%；长对话省 50%+；批注精炼省 60%+

### 工程

- 测试：149 通过（新增 `ai.test.ts` 17 例：估算/四策略/预算裁剪/孤儿修剪/精炼截断；新增 `annotations.test.ts` 6 例：批量锚点摘要等价性）
- 版本：package.json / package-lock / tauri.conf.json / Cargo.toml / Cargo.lock → 3.9.0

## 3.6.7 (2026-08-19)

批注修复第二轮：代码行批注元数据在富文本往返中丢失（徽章孤儿化）、代码块批注横向排列在真实编辑器首次生效、弹窗遮挡相邻徽章、孤儿徽章点击静默无反应。

### 功能正确性（批注）

- **代码行批注元数据不再被解析丢弃（主根因）**：旧形态 `[^id]: <!--md:line…-->内容`（元数据令牌在正文开头）经 Milkdown/Crepe 解析往返后定义整个消失——徽章渲染成孤儿（可见但点不开），且 `nextAnnotationId` 还会复用该 id。修复：新写入把令牌挪到首行行尾（`内容 <!--…-->`），该形态可稳定往返；`stripCodeLineMeta` 兼容读取旧前缀形态。遗留：旧文档前缀形态在富文本模式保存时定义仍会丢——编辑该批注会自动迁移为新形态
- **代码块批注横向排列在真实编辑器首次生效**：ProseMirror 给「只含标记」的段落自动塞 `<img.ProseMirror-separator>` 与 `<br.ProseMirror-trailingBreak>` 辅助节点，导致上轮打的 `anno-row-item` 类从未命中（横向排版实际未生效过）。修复：`isMarkerOnlyParagraph` 忽略这两类辅助节点后再判定
- **弹窗卡片不再遮挡相邻徽章（「要点两次」主因）**：弹窗按固定方位（右侧）摆放时盖住相邻徽章，点击命中卡片被忽略，看起来像"要点两次"。修复：`placeCard` 按 右/左/右下/左下 候选择优——每个候选做视口钳位 + 与其他徽章矩形的碰撞检测，全部冲突才退回原钳位逻辑
- **孤儿徽章不再静默失败**：点击的徽章在实时文档中找不到定义时，先等 60ms 重试一拍（覆盖 rAF 实时镜像滞后），仍缺失则渲染「内容缺失」卡片并给出「删除该标记」入口，而不是什么都不显示
- **sv 模式连续批注行锚不丢**：`resolveCodeLines` 容忍标记同行前置的其他 `[^anno-*]` 标记（sv 插入在 fence 后同行堆叠多个标记时不再误判为散文锚定）
- **「精炼中…」不再永久禁用**：AI 面板关闭/重开时复位 `annotatingId`，防止精炼流挂起时「批注」按钮停在禁用态

### 工程

- 版本：package.json / package-lock / tauri.conf.json / Cargo.toml / Cargo.lock → 3.6.7

## 3.6.6 (2026-08-18)

批注交互修复（点击无反应 / 代码块批注竖向堆叠）+ 大纲跳转平滑滚动（富文本与 sv 双路径）。

### 功能正确性（批注）

- **修复批注徽章点击无反应**：根因是 `useAnnotations` 的 150ms 防抖列表过期——文档刚变化（新建批注、切文件、AI 写回）后点徽章，popover 在防抖列表里查不到 id 就立即关闭。修复：点击时刻用 `parseAnnotations(markdownRef.current)` 对实时文档现场解析兜底（fallback state）；「批注消失」的关闭逻辑也改为现场解析确认后才关，避免误关。次因：徽章 16×16 命中区过小，CSS `::after` 外扩 4px 扩大点击区
- **代码块批注竖向堆叠改为横向排列**：每个标记独占一段（`insertAnnoMarker` 代码块分支），修复为纯渲染层方案——`stampAnnotationMarkers` 给「只含标记」的段落打 `anno-row-item` 类，CSS `display:inline` 使连续标记段流入同一行、满行自动换行。不动 markdown 源（`resolveCodeLines` 的代码块锚定依赖「标记独占一行源文本」的约束，经用户确认仅改渲染层）；标记被删除或段落被输入文本时自动摘除该类

### 体验（大纲跳转平滑滚动）

- **富文本 + sv 双路径平滑滚动**：大纲跳转从瞬时滚动改为平滑滚动；打字机模式下对齐到视口中部（与 sv 路径一致）。富文本路径 focus 先行、平滑滚动后发，scrollend/1.2s 超时兜底清除 `host[data-smooth-jump]` 标记，期间 Editor 的打字机选区居中（瞬时 scrollTop）看到标记即跳过，不再一帧掐断动画
- **sv 路径**：`jumpToLine(line, smooth)` 新增平滑参数——落光标事务置 `SmoothJumpFlag` 抑制打字机居中，再对 scrollDOM 平滑 scrollTo 到与瞬时路径相同的对齐目标（focus 先行的光标滚动发生在量坐标之前，后发的平滑滚动为最后一次滚动指令，不会被覆盖）
- **尊重系统「减少动态效果」**：`prefers-reduced-motion: reduce` 时富文本与 sv 路径均退回瞬时滚动

### 工程

- 版本：package.json / package-lock / tauri.conf.json / Cargo.toml / Cargo.lock → 3.6.6

## 3.6.5 (2026-08-17)

大文档性能三阶段优化的前两阶段落地（解析缓存 + 后台线程解析）+ 富文本视口化中间态，工程治理（巨型文件拆分、lint 清零、测试补强、安全文档）。

### 性能：阶段 1 —— 标签级解析缓存 + 空闲预解析

- **切回看过的标签零解析**：新增内容寻址的解析结果缓存（`lib/docCache`），按 `长度:FNV-1a` 指纹缓存「markdown → ProseMirror 文档 JSON」，LRU + 字节预算（总量 ~16MB 源文本 / 至多 6 条 / 单条 ≤4MB），只缓存大文档。`useMilkdown.setValue` 整篇载入时命中缓存即 `Node.fromJSON + EditorState.create` 直装，完全不跑 remark 解析；未命中的原地解析结果自动回填，下次切回同一份内容即命中
- **失效策略**：内容被编辑 → 指纹自然变化（无显式失效协议）；编辑器重建换 Schema → schema 签名不符即弃用（同名 schema 可跨重建互换，缓存因此能在 recreate 后存活）；缓存淘汰接入内存守护——10s tick 堆超阈值先清缓存、停预解析（比重建编辑器廉价一个数量级），回落自动恢复
- **空闲预解析**：切换收尾后的 idle 窗口（requestIdleCallback）预解析「下一个最可能的目标」——文件树 hover 预读的大文档优先（复用 `filePrefetch`，新增 `peekHoverContent`），其次相邻标签快照；预算严格 1 个目标、新切换开始即取消、内存压力自动停
- **脏大标签切换免序列化**：`getCurrentContent` 富文本模式改走 rAF 镜像（每次输入同步更新，快照至多滞后一帧且不丢字；镜像为空才兜底序列化一次），sv 模式仍直读表面值——把 O(n) 的 `getMarkdown()` 全量序列化从切换热路径上拿掉

### 性能：阶段 2 —— 后台线程解析

- **首次打开的解析阻塞移出主线程**：新增 `parseWorker`（Vite module worker），大文档打开/切回在遮罩上屏后、setValue 之前 `await prepareDoc`——worker 用与编辑器 remarkCtx **同插件集**的管线（`lib/remarkPipeline`：remark-parse + inline-links + preserve-empty-line（按 preset-commonmark 逐行复刻）+ gfm + math（按 Crepe latex 复刻，大文档档位自动关闭）+ 本应用 mark/textColor）产出 mdast 树，原文 UTF-8 ArrayBuffer 走 Transferable 零拷贝；主线程经 `ParserState.next/toDoc`（@milkdown/transformer 公开 API）轻量映射为 PM 文档入缓存
- **一致性哨兵**：`bindEditor` 读取 remarkPluginsCtx 与预期插件数（小文档 7 / 大文档 5）比对，数量不符（未来注册了新 remark 插件）→ worker 自动禁用、回退主线程路径，绝不静默分叉；`remarkPipeline.test.ts` 锚定各插件行为（mark/gfm/脚注/链接归一/br 清理/颜色 span/math 块化/处理器复用）
- **失败兜底**：worker 加载失败/解析异常/超时（按体量缩放，上限 10s，超时终止重建）→ 静默回退现状同步解析，遮罩机制不变；沿用切换 token 语义，过期结果直接丢弃
- **顺带受益**：sv 模式下大文档源码文本即刻上屏、预解析后台进行；sv ⇄ 富文本切换、sv 导出 HTML 的隐藏解析改走同一缓存路径

### 性能：阶段 3（中间态）—— 富文本大文档视口化

- big 模式（>3000 行 / >500KB）对 ProseMirror 顶层块启用 `content-visibility: auto`：浏览器跳过视口外子树的 layout/paint，DOM 仍在文档中——跨视口选区、查找、批注 marker、大纲跳转全部不受影响，以零交互回归风险拿到视口化的主要收益（1MB+ 文档数千块的滚动/输入不再为离屏块付布局）。完整分区渲染/通用视口化（跨视口选区、拖拽等难题）按计划作为独立攻坚项目，见 `docs/performance.md`

### 工程

- **巨型文件渐进拆分**：切换动画状态机抽为 `hooks/useSwitchFlow`（token/最短可见时长/等帧判定，纯时序逻辑入 `lib/switchTiming` 供单测）；sv 表面辅助函数（~305 行）抽为 `lib/svTextarea`；块级命令（~330 行）抽为 `lib/blockCommands`；导出主题 CSS 收集抽为 `lib/themeCss`。useMilkdown 2480 → ~1970 行，App 卸下状态机与工具函数
- **lint 清零（4 → 0）**：`Editor.tsx` useImperativeHandle 工厂体统一走 `fileApiRef.current.markDirty()`（消除「当前安全仅因 markDirty 是稳定回调」的隐患，未来加入任何 fileApi 依赖不会静默过期）；App 两处 settingsApi 依赖改走 `settingsRef`；SelectionToolbar 的 `getActiveMarks` 改 ref 镜像
- **测试补强**：新增 28 个（`docCache.test` 9：指纹命中/内容失效/签名失效/LRU 淘汰与刷新/字节预算/压力清空；`switchTiming.test` 7：最短可见剩余时长/等帧判定；`remarkPipeline.test` 10：worker 管线行为锚定；`parseShared.test` 4：指纹性质），全套 **118 个通过**；tsc / eslint（0 error 0 warning）通过
- **安全文档**：新增 `docs/security.md`（`dangerousDisableAssetCspModification` 的取舍与 CSP 手动放行说明、fs 全盘权限的攻击面收敛、AI API key 明文存储的边界与建议）与 `docs/performance.md`（三阶段架构、缓存/worker 一致性契约、验证方式）；README 增加入口链接
- 版本：package.json / tauri.conf.json / Cargo.toml / Cargo.lock → 3.6.5

## 3.6.3 (2026-08-17)

大纲/批注跳转正确性修复 + 大文件打开/切换性能与动效。

### 功能正确性（大纲 / 批注跳转）

- **点击时用 live 内容解析跳转目标**：大纲树与批注列表来自防抖（150ms）+defer 的 markdown 镜像，点击瞬间的行号/id 可能是旧快照的（打字后、AI 回写、切标签后 150~350ms 窗口内）——跳转不再信任快照数据：
  - sv 模式大纲：按 (标题文本, 同文本出现序数) 在 **live** 源码上重解析定位（`lib/outline.ts` 新增 `findHeadingLine`，`OutlineNode.occurrence` 由构树时单遍标注），过期的 `node.line` 不再驱动跳转
  - 富文本大纲：点击的 id 先对照 **live** `docHeadings` 校验，失效时按 (文本, 序数) 找回正确 id；选择器从全局 `getElementById` 收窄到 Milkdown 宿主内；跳转前把光标停到标题文本上，杜绝 ProseMirror 恢复选区后把视口拽回原光标处
  - sv 模式批注：代码行批注现在跳到**被批注的代码行本身**（`resolveCodeLines` 新增返回 `blockStartLine` 绝对行号，与富文本 popover 同一套重解析逻辑），不再落在代码块下方数百行之外的 marker 行；正文批注跳 marker 行为不变
  - `findAnnotationRefLine` 从裸正则首命中改为逐行扫描：跳过围栏代码块内的形似 token（写"关于脚注的文档"不再被误伤）与批注定义块内的引用（批注内容里引用另一条批注不再误导定位）
- **切换期间侧边栏门禁**：切换动画期间大纲/批注面板 `pointer-events: none`（批注 id 每篇文档都从 `anno-1` 重新编号，点了旧文档的列表项会跳到新文档同号批注）；文件树不门禁（openPath 的 supersede token 本就为快速连点设计）

### 性能（大文件打开 / 切换）

- **修复标签切换动画顺序 bug**：旧 `activateTab` 把 `showDoc`（整篇重解析，大文档秒级阻塞主线程）跑在 `setDocSwitching(true)` 之前且无 rAF yield——动画在重活结束后才绘制，完全没起作用，200ms 盲定时器反而白等。现统一为 openPath 的「先响应」模式：`beginSwitch`（立即亮动画 + token 作废旧切换）→ 双 rAF 等动画绘制 → 保存/读取/重解析 → `finishSwitch`（MIN_SWITCH_MS 最短可见 + 仅最新 token 有权收尾）
- **干净标签切走免序列化**：`snapshotActiveTab`/`activateTab` 在标签未脏时直接用 `doc.content`，省掉大文档每次切换一次 O(n) 的 `getMarkdown()` 全量序列化（外部重载路径新增 `useFile.noteExternalReload` 保证 clean 态下 `doc.content` 始终权威）
- 动效严格不拖慢打开：纯 CSS、只动 transform/opacity（合成器驱动，主线程被解析阻塞期间动画仍在跑）、在双 rAF yield 窗口内先绘制

### 动效

- **大文档切换遮罩**：切入大文档（>3000 行 / >500KB）时编辑区叠加半透明遮罩 +「正在载入大文档…」呼吸动效（`<main data-heavy>`），掩盖整篇重解析的等待；小文档保持 2px 顶栏 + 内容即刻可见（不被 300ms 最短可见时长拖慢）；`prefers-reduced-motion` 降级为静态遮罩

### 工程

- 新增测试 7 个（`outline.test.ts` 的 `findHeadingLine`/`stampHeadingOccurrences`、`codeAnno.test.ts` 的围栏/定义块跳过 + `blockStartLine` 期望值更新 + sv 绝对行号换算），全套 **90 个通过**；tsc / eslint（0 error，4 个存量 warning 与主干一致）通过
- 版本：package.json / tauri.conf.json / Cargo.toml / Cargo.lock → 3.6.3

## 3.6.1 (2026-08-16)

3.6.0 发布后的热修复：源码模式批注跳转、CSP 收紧、移除浏览器调试残留。

### 功能正确性

- **sv 模式批注跳转修复**：点击批注列表/大纲跳转时，隐藏的 Milkdown DOM 仍在文档里——`querySelector` 能找到其 marker（无布局盒），`scrollIntoView` 空转、popover 弹到屏幕左上角。现在 sv 模式改走源码面（`jumpToSourceLine`）滚动到行内 `[^id]` 引用所在行（新增 `lib/annotations.ts` 的 `findAnnotationRefLine`，排除 `[^id]:` 定义行，CRLF 兼容，含测试）

### 安全

- **CSP 收紧**：`index.html` 的 `script-src` 移除 `'unsafe-inline'`（与 tauri.conf.json 一致，全仓库无内联脚本/无 eval）
- **移除浏览器调试残留**：删掉 index.html 里的 TEMP-DEBUG Tauri API mock（仅手动测试用，无真实权限模拟价值且扩大攻击面）

### 工程

- 新增测试 5 个（`codeAnno.test.ts` 的 `findAnnotationRefLine` 用例），全套 **83 个通过**；tsc / eslint（0 error）通过
- 版本：package.json / tauri.conf.json / Cargo.toml / Cargo.lock → 3.6.1

## 3.6.0 (2026-08-16)

V3.6 文档管理与编辑体验大版本：多标签页、跨文件搜索、文件拖放、源码模式 CodeMirror 化、格式工具补全、打字机模式、选区字数、导出质量（图片内联/降采样）、从模板新建。

### 一、多标签页

- 一次可打开任意多个文档，标签栏在 ≥2 个标签时出现（单文档形态与旧版完全一致，不占空间）：图标 + 文件名 + 关闭键，未保存显示圆点（hover 变 ×，浏览器惯例），中键关闭，溢出横向滚动
- 快捷键：**Ctrl+Tab / Ctrl+Shift+Tab** 轮换标签、**Ctrl+W** 关闭当前标签
- 只有活动标签住在编辑器里；切走时快照 live 内容进标签记录 —— **未命名的脏缓冲随标签往返保留**；有路径的标签切走前静默自动保存（与 autosave 同一哲学：落盘优于弹窗），未命名脏标签关闭前确认
- 切回干净标签时**重读磁盘**（捕捉外部修改），脏标签恢复内存快照；重复打开同一文件 = 激活既有标签（路径按 Windows 大小写不敏感归一匹配），不再重复占位
- 「新建」不再打断当前文档（新开标签，无需确认丢字）；外部打开（双击 .md / 命令行参数）同样进新标签，旧的「未保存确认」随之移除
- 文件树删除/重命名同步标签：删掉的文件标签自动关闭（活动标签被删则落到相邻标签），重命名更新标签路径与名称；另存为后标签名跟随新路径
- 首个文件打开时原位替换空白未命名标签，不凭空多出一个标签

### 二、文件拖放

- 把 .md/.markdown/.mdx/.mdown 文件**拖进窗口**即在新标签页打开（多文件逐个打开）；拖拽期间显示虚线高亮提示层
- 走 Tauri 原生 drag-drop 事件拿绝对路径（webview 默认启用 dragDropEnabled，HTML5 drop 反而收不到）

### 三、跨文件搜索（在工作区中搜索）

- 侧边栏新「搜索」标签页 + **Ctrl+Shift+F**：在工作区递归扫描全部 Markdown 文件，按行匹配（可区分大小写），按文件分组展示命中（行号 + 内容），点击**打开文件并跳到命中处**（sv 按行号、富文本按整行内容定位）
- 输入 300ms 防抖自动搜索；统计条显示「N 处命中 · M 个文件 · 扫描 K 个文件」
- 边界（`lib/workspaceSearch.ts`，含测试）：跳过 `.`-隐藏/node_modules/dist/target/out/build 与「从工作区移除」项；最多 500 文件、单文件 >2MB 跳过、每文件 50 处、全局 2000 处命中，超限提示截断

### 四、源码模式 CodeMirror 化

- sv 模式从裸 `<textarea>` 升级为 **CodeMirror 6**：Markdown 语法高亮（标题/强调/删除线/行内代码/链接/引用/围栏元信息各按主题配色，复用 `--tok-*` 变量，五个主题下与代码块高亮同源同色）、**行号**、**代码折叠**（foldGutter）、**活动行高亮**、软换行、占位符、原生撤销栈
- 架构：`lib/svCodeMirror.ts` 导出一个「textarea 形状」的适配器（value / 可写 selectionStart/End / setSelectionRange / focus / 单事务 undoableReplace），`useMilkdown` 全部 sv 分支经适配器读写 —— **既有行为（AI 写回一步撤销、批注锚定、大纲跳转、Tab 缩进、Ctrl+B/高光包裹）原样保留**；CM 创建失败自动回退旧 textarea
- 文件载入 / 进入 sv 用 `setState` 整体重置（清撤销历史，对齐 replaceAll flush 语义）；AI 写回经单事务 dispatch，CM 的 Ctrl+Z 恰好退一步，对齐富文本的 closeHistory 契约
- 打字机模式在 sv 下由 CM 的 `scrollIntoView(center)` 实现；Ctrl+F 查找、选区工具栏、拼写检查、选区字数统计均覆盖 CM 表面

### 五、格式与插入能力补全

- **格式菜单**从 2 项扩到 8 项：加粗 / 斜体 / 删除线 / 行内代码 / 高光 + 插入链接… / 插入图片… / 插入脚注（macOS 原生菜单同步）
- 浮动选区工具栏新增 **斜体 I / 删除线 S / 行内代码 { }** 按钮（带激活态回显，富文本读 mark/节点，源码模式读包裹定界符）
- **插入链接**：迷你弹窗（显示文字预填当前选区 + 地址），选区文字自动成为链接文字，方括号自动转义；两种模式均可用
- **插入图片**：文件选择 → 按既有规则持久化到 `assets/` → 在光标处插入可移植引用（文件名作 alt）
- **插入脚注**：光标处插入 `[^fn-N]`（与批注的 `anno-N` 命名空间隔离）并在文末追加空定义；落在代码块内时自动移出到围栏外（复用批注的锚定规则）

### 六、打字机模式与选区字数

- **打字机模式**（视图菜单 + 设置开关）：光标行始终保持在视口中部 —— 富文本经选区矩形 + 半行高死区平滑滚动（rAF 合并，无抖动），源码模式由 CodeMirror 居中滚动
- **选区字数统计**：状态栏显示「已选 N 字」（150ms 防抖、自包含监听，打字路径零开销），两种模式均生效

### 七、导出质量

- **HTML 导出可选内联图片**：导出前二选一（内联图片 / 保留引用）—— 本地图片读盘转 base64 data URL，生成单文件自包含 HTML（单图 ≤10MB、总量 ≤64MB 预算，超限自动保留引用）
- **DOCX 导出图片修复**：转换前先把本地图片内联为 data URL —— 浏览器构建无 sharp，此前相对引用的图片被转换器静默丢弃（V3.5 已知 TODO），现在文本格式与图片都能进 docx
- **PNG 导出不再硬拒绝**：超过 120MP 画布预算时按 0.01 步进**分数降采样**（最低 0.2），拿到缩小但完整的整页图；只有连 0.2 都放不下（单边 >16k×5）才报错

### 八、从模板新建

- 文件 → 从模板新建…：内置 5 个模板（空白 / 会议纪要 / 周报 / 阅读笔记 / 技术文档），`{date}` 占位自动替换为当天，选择即在新标签页创建

### 工程

- 新增测试 7 个（`lib/workspaceSearch.test.ts`），全套 **78 个通过**；tsc / eslint（0 error，警告数较 3.5.5 下降）通过
- 显式化直接依赖 `@codemirror/state / view / commands / lang-markdown`（此前为 Crepe 代码块功能的传递依赖，与 `@codemirror/language` 同批）
- Rust 菜单 id 与前端菜单栏保持镜像同步（新增 10 个 id；非 Windows 平台菜单同步）
- 版本：package.json / tauri.conf.json / Cargo.toml → 3.6.0

### 已知边界（沿袭或有意不改）

- PDF 静默导出仍受 wry#707 限制，走系统打印对话框
- 表格列对齐（`|:---|`）写入受 Milkdown 表格 schema 限制（不携带对齐 attr），未在本版强行模拟
- i18n / 键位自定义 / 插件系统 / 版本历史 / 拼写词典管理未包含在本版

## 3.5.5 (2026-08-15)

V3.5 AI 协作四件套：对 AI 回答追问（多层线程）、代码行级批注、改动预览与逐处接受/拒绝、AI 写回一步撤销。

### 一、对 AI 回答追问（多层线程）

- 每条 AI 回答新增「追问」按钮：点击在该回答正下方展开行内输入框，Enter 发送、Esc 取消
- 追问与它的回答以层级线程挂在原回答下方（缩进 + 连接线 + 「追问」标签），**可连续追问多层**，同一回答可挂多条并行追问；虚拟列表按 DFS 展开渲染，消息数组保持追加序（流式更新仍只碰末尾）
- 追问的请求历史是该线程的链路（`lib/aiThread.ts`，含测试）：沿 parentId×repliedUser 回溯到线程根，只携带这条线上的问答对 + 新问题，不掺入其它对话；MAX_MESSAGES 截断掉的祖先优雅降级（链从最近存在的祖先开始）
- 追问继承被追问回答的选区上下文（选区模式的追问仍针对同一选区）；追问产生的回答与普通回答完全同权：支持插入 / 审查替换 / 批注 / 复制 / 继续追问
- 流式期间自动跟随滚动到「正在输出的那一行」（可能是缩进线程里的回答而非列表底部，仅在用户贴近底部时跟随）

### 二、代码行级批注

- 锚定在**代码块内选区**上的批注（AI「批注」或选区工具栏）现在精确到块内的一行或几行：`Editor.addAnnotation` 在写入前捕获 `{起始行, 结束行, 首行内容指纹}`（富文本走 ProseMirror code_block 解析，源码模式走围栏扫描，`useMilkdown.getCodeAnchorAt`）
- 行锚持久化在批注定义开头的 HTML 注释元数据里（`[^anno-7]: <!--md:line 2-3 …-->批注内容`，`lib/codeAnno.ts`，含测试）：`parseAnnotations` 解析后剥离（ popover / 列表只见干净正文），`updateAnnotationInMd` 在批注编辑/流式精炼时保留元数据；往返若丢失注释仅降级回块级批注，不损坏内容
- 打开批注时按**当前文档内容重新解析行位**并高亮对应代码行（CodeMirror 的 `.cm-line` 逐行高亮；大文档降级时整块 `<pre>` 高亮），popover 紧贴第一个高亮行显示；批注列表与 popover 标题显示「代码 第 X–Y 行」
- **内容跟随**：代码被改动后按首行内容指纹在块内（及邻近块）重找锚定行——行上方插入行会正确下移，行内容移动会跟着内容走；行内容彻底消失时回退块级锚定（不指错行）
- 关闭 popover / 切换批注时清除行高亮

### 三、改动预览与逐处接受/拒绝

- AI 的**修改类写回**（润色、改写、纠错等「替换全文/替换选区」）不再直接替换文档：点击后进入「改动预览」视图（`lib/diff.ts` 行级 LCS diff + `DiffReview` 组件），逐处展示「原内容（红）→ 新内容（绿）」对照，单行对单行的改动附带字符级强调（`charDiffRange`）
- 每处可单独**接受 / 拒绝**，也可**全部接受 / 全部拒绝**；统计条实时显示「共 N 处 · 已接受 M 处」，底部「应用 M 处改动」一次性合并写回
- 点击某处改动卡片**跳回编辑器原文位置**查看上下文（`revealText`，选区/纯文本两模式）
- diff 算法：先裁剪公共前后缀行再对差异内部做 LCS（超预算退化为单一大 hunk），CRLF 归一；整体被 ``` 围栏包裹的回复自动去围栏（`unwrapWholeFence`）避免假差异
- 应用时选区模式先校验捕获区间仍持有原文，失效则按内容在文档中回退定位（`findTextRange`），仍找不到才提示重新选中
- 「插入到光标 / 插入到选区下方」等**不修改既有内容**的操作与解释、问答类回答不受影响，仍直接可用

### 四、AI 写回一步撤销

- AI 的**任何一次写回都恰好是一个撤销步骤**（包括一次接受的很多处改动）：富文本模式每个写回都是带 `closeHistory` 标记的单事务（强制开启新撤销组，绝不与用户此前的输入合并）；源码模式经 select-all/range + `execCommand("insertText")` 写入，textarea 原生撤销把整次写回当作一步
- 新增 facade 写入原语（`useMilkdown`）：`aiWriteDoc` / `aiWriteRange` / `aiWriteInsert` / `aiWriteFinalize`；插入、审查应用、批注创建等全部改走这些原语，并停止此前「写回即清空撤销历史」的行为（`replaceAll(md, true)` 仅保留给文件载入）
- 批注流式精炼的收尾（`Editor.finalizeAnnotation` + `App.onAnnotateReply`）：先无痕恢复 baseline（不记入历史），再把最终内容作为唯一被记录的事务写入——无论流式期间产生过多少帧，**按一次 Ctrl+Z 即完全回到点「批注」之前**；流式期间定义被删除时不动文档（避免卷回其他编辑）

### 工程

- 新增测试 44 个（`diff.test.ts` / `aiThread.test.ts` / `codeAnno.test.ts`），全套 71 个通过；tsc / eslint（0 error）通过
- `anchorSearch` 抽出共享文档展平器并新增 `findAnchorRange`（返回可替换的 [from,to] 区间）
- AI 面板移除未使用的 `getSelection` 透传；`确认替换全文` 对话框被改动预览取代

## 3.5.1 (2026-08-15)

3.5.0 发布后的热修复与外观打磨：注解锚点定位重构、编辑器代码高亮按主题渲染、远程图片 URL 粘贴落盘。

### 功能正确性

- **注解锚点定位重构**（新增 `lib/anchorSearch.ts`，含测试）：旧逻辑对 DOM 选区文本与 ProseMirror 文档做逐字 `===` 比对且只在单个文本节点内查找——跨段落/跨行内标记的选区必然失配，标记被追加到文档尾部；重复措辞时还总是锚到最早（错误）的一处。现在两侧统一按空白折叠后比对，全文按「字符→PM 位置」映射展平后搜索，任意位置（跨段落、跨 hard_break、跨标记边界）都能映射回精确插入点；捕获选区（即使已被编辑改旧）作为消歧提示，重复措辞取距其最近的一处；无匹配时回退到选区位置，再退到光标处
- **右键菜单边界定位**：右键落在 `.ProseMirror` padding（页首/页末 40vh、左右 gutter）时 `posAtCoords` 落空导致菜单无法弹出——按纵向位置回退到文档首/末；解析到 doc 顶层（depth 0）时用 `TextSelection.near` 规范进最近文本块
- **大纲跳转遮挡修复**：标题加 `scroll-margin-top: 48px`，跳转不再被 sticky 工具栏（~41px）遮住

### 外观（代码高亮按主题渲染）

- **编辑器 CodeMirror 注册 `classHighlighter`**（非 fallback，优先级更高）：basicSetup 自带的 `defaultHighlightStyle` 用 style-mod 注入与主题无关的硬编码浅色，且类名运行时随机、外层 CSS 无法接管。现在 token 输出稳定的 `tok-*` 类，颜色交由 global.css 的 `--tok-*` 变量按主题渲染，与静态渲染（hljs-*）同源同色
- **claude / claude-dark 代码配色重做**：7 个色相清晰分离（赭红/橄榄绿/梅紫/青绿/琥珀金/岩蓝/暖灰），数字独立于关键字取梅紫，注释/标点/元信息为弱化层；正文类 token 对各自 `--code-bg` 达 WCAG AA（≥4.5:1）
- 补充 token 映射：`tok-url/inserted/deleted/literal/labelName/className/macroName/invalid` 等归位；定义位复合类（`tok-variableName.tok-definition` 等）显式固定（变量定义名取函数色、属性定义名保持属性色）

### 功能

- **远程图片 URL 粘贴下载落盘**（Typora 行为）：wysiwyg 模式下粘贴纯文本恰好是远程图片 URL 时，经 Rust `fetch_image` 下载并落盘到 `assets/`，插入本地引用；下载失败退回插入原始 URL。文件/图片粘贴不受影响（仍走 ImageBlock onUpload）；sv 模式保留原生粘贴

### 工程

- 显式化直接依赖 `@codemirror/language`、`@lezer/highlight`（此前为间接传递依赖）

## 3.5.0 (2026-08-15)

全面优化版本：功能正确性修复、编辑器热路径性能、安全收窄、工程清理。基于 60 项深度审计（功能/性能/安全/工程四类）系统性落地。

### 功能正确性

- **文件树重命名修复**：重命名目录时 `renaming` 状态不再透传给全部后代（此前 200 个子文件会同时挂起 200 个 autoFocus 输入框）
- **外部修改监听权限补全**：capability 增加 `fs:allow-watch(-recursive)/unwatch`——此前 `fs:default` 不含 watch 权限，监听被拒后被静默吞掉，外部修改检测可能从未生效
- **Windows 路径比较**：文件树统一大小写不敏感比较 + 分隔符边界（`C:\a` 不再误匹配 `C:\ab`；dialog/watcher 大小写漂移不再丢失高亮与祖先展开）
- **保存判定精确化**：`isSaving` 标志随写入完成即时复位（不再固定 600ms），外部真修改不会被自己的写事件误吞
- **图片粘贴防撞名**：`时间戳+自增计数+UUID 片段`，同毫秒多图不再覆盖丢数据
- **内存守护 recheck 定时器**：可清理、带 cancelled 标记，卸载/禁用后不再可能触发 reload
- **设置更新竞态**：`useSettings.update` 支持函数式补丁，连续快速更新不再丢补丁；「从工作区移除」同步迁移
- **设置弹窗草稿**：仅在打开时同步一次，外部改动（AI 面板切模型）不再覆盖编辑中的草稿；「测试连接」不再顺手持久化草稿
- **另存为建议文件名**：清洗 Windows 非法字符（`<>:"/\|?*` 及控制字符、尾部点/空格）
- **大纲 slug 缓存**：超限逐条淘汰最旧而非整体清空（超大文档不再反复全清重建）
- **拖拽分隔条**：补 `pointercancel` 清理，触摸中断不再残留 document 监听器
- **导出 PNG 防护**：画布尺寸/像素预算门控，超大文档自动降 scale，避免 OOM；导出打印定时器句柄可清理

### 性能（编辑器热路径）

- **Editor 包裹 `React.memo`**：打字期间 App 每帧重渲染不再 reconcile 整个 Milkdown 子树（单点最大收益）
- **heading 提取合并**：每键 2 次 O(文档) 全树遍历 → 微任务合并至多 1 次 + 文档引用未变跳过
- **大文档加载单次解析**：big-doc 阈值翻转时不再"先 replaceAll 再重建 seed"双解析
- **sv 模式 getHTML 签名缓存**：导出/复制富文本重复调用不再每次全量 parse+serialize（也不清空 undo 栈）
- **模式切换空转跳过**：重选当前模式不再整篇 getMarkdown 序列化
- **sv 输入防抖**：textarea 每键通知防抖 200ms（镜像 ref 即时，保存/切模式不受影响）
- **Ctrl+S 冗余写消除**：`pushRecent` 已在首位时跳过 + 最近列表会话内缓存（每次保存少 2-3 次 IPC 与全量序列化）
- **字数统计单遍化**：`lib/textStats.ts` 零分配单遍计数替代双正则大数组 + 整篇拷贝（含测试）
- **文件树**：多选改为稳定布尔 + 访问器（不再整 Set 拷贝打穿全部行 memo）；目录刷新未变化时复用 Map 引用；↻ 刷新并行化 + 取消令牌；超大目录分块挂载（每 300 项「显示更多」）
- **搜索防抖**（SearchBar 200ms）、**选区工具栏 document 级监听**（内存守护重建后不再失效）、**AI 面板仅近底部自动跟随**、**无注解轮次早退**、**MenuBar 菜单结构 useMemo**、**静态渲染 LRU 字节上限 8MiB**（均含测试/验证）
- **Rust AI 通道**：共享 reqwest Client（复用连接池，fetch_image 同步受益）；SSE 缓冲游标化消除 O(n²)；前端断开即停止拉流；长流不再被 120s 总超时掐断；错误体截断 300 字符（隐私）

### 安全

- **CSP 移除 `unsafe-eval`**（tauri.conf.json + index.html meta 同步，含 font-src 对齐；全仓库无 eval/Function）
- **移除自动更新器**：占位端点永不工作，整体移除插件/依赖/权限/UI 入口（恢复步骤见 README）
- **AI 渲染消毒复核**：确认全部 `dangerouslySetInnerHTML` 路径走 rehype-sanitize 管线，无旁路

### 工程

- **README 重写**（原 0 字节）；新增 CHANGELOG；实施计划归档 `docs/superpowers/plans/`
- **构建**：minify 换 esbuild（等效 drop console，构建提速）；CI 加 `Swatinem/rust-cache`；打包目标收敛为 NSIS
- **严格化**：`noUnusedLocals/noUnusedParameters` 开启并清理暴露死代码
- **依赖清理**：移除未使用的直接依赖 `tokio`（Rust）与 `@tauri-apps/plugin-updater`（npm）
- **颜色 span 正则统一**：`lib/colorSpan.ts` 单一来源（编辑器/remark 往返不再漂移）
- 清理泄漏调试残留（根目录 HeapSnapshot、探针体系于 3.4.x 已移除）

### 评估后有意不改（附理由）

- `dispatchMenu` 保持 switch：已是单一来源 + 稳定引用，表驱动无行为收益
- `useImperativeHandle` 依赖 `[handle]`：重建仅赋值 ref.current，不会触发父级重渲染，重写 40 方法风险大于收益
- `execCommand`/`window.find`（3 处）：WebView2 下可用且已有回退结构，替换收益低风险高
- App.tsx 拆分 hooks：现有结构已按稳定引用组织，机械拆分回归风险大于维护收益
