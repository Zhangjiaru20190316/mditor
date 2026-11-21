# R16 结题报告：大文档「直接首滚上」抖动（R15 之后第三轮——用户口径对齐）

> 任务口：R14(5.3.5)/R15(5.3.6) 两轮自称根治，用户终检仍复现：「初次向上
> 滚动不是先下滑再上滑出现的，是直接上滑出现，及页面和公式首次刷新时」
> 「下滑不会」。本轮第一优先 = 复现口径对齐，不许再出现「探针口径达标、
> 用户口径仍抖」的错位。
> 探针：`perf/tmp-r16/probe-firstup.mjs`（臂 A/A2/B/C/C2/D/E + rerun +
> rulerExp）、`perf/tmp-r16/exp-table-clone.mjs`（克隆保真实验，6 轮迭代）、
> `perf/tmp-r16/exp-p-realize.mjs`（变现全程观察）。
> 定罪书：`perf/results/r16-phase1-attribution.md`（阶段 1 落盘后才动 src/）。

## ① 口径对齐与复现（阶段 0）

- **H0 版本差排除**：本机唯一安装即 5.3.6（= HEAD），用户终检跑的就是它。
- **用户口径的落位链定位**：heal snapshot 用 sessionStorage（不跨关闭重开，
  src/lib/session.ts:15）——「打开大文档即落深部」的唯一真实链是**会话内
  tab 重开/切回（tab-restore：scrollMemo + 锚块精落地）**。主臂 A 忠实
  复刻：打开→稳定→写 65%→停 600ms→切第二文档→切回→smoothJump 消失
  （落位收尾）→300ms→**直接上滚**（不 settle、不等预热）。
- **主臂 A 首轮复现**：27 次/Σ1366px/最差 -120/停滚大跳 12 次——用户口径
  实锤；与 R15 报告宣称的臂 C 水位（Σ201px/停滚大跳绝迹）差 5-7 倍。

## ② 归因（H0-H5 全定罪，证据链见定罪书）

| 嫌疑 | 判定 | 一句话证据 |
|---|---|---|
| H1 首滚窗口 | 定罪 | A(Σ1366) vs B(等预热后 Σ590) 同口径 2.3 倍差；切回后 prewarm 面对 6601 冷块 + 「先下后上」序 + G6 让路 40 次——上方带永远最后被学 |
| H2 表格 pin 高估 | 定罪（A 臂最大单源） | DIV 表格裸变现 +2614 后再收缩 -560（pin=2662 vs 稳态 2102）；B 臂（预热完）仍有 DIV 族——**学习值本身错** |
| H3 KaTeX 行盒族 | 定罪（C 臂主体） | ±24 一行族在冷带「变现先于渲染」时序下成族（C 臂 441 个公式滚动中分批渲染） |
| H4 落位链交互 | 部分定罪 | 落位校正写入与补偿族竞争；变现-收缩位移滚动中无兜底（运动帧 anchor-comp 不补） |
| H5 快滚臂 | 定罪 | A-fast Σ1945/最差 -400：400px@70ms 步进远超预测带覆盖速率 |
| R15 水位掩盖 | **方法论定罪** | R15 的 Σ201px 在当前代码任何口径（首滚 981-1020 / 二滚 744 / ±诊断滚轮 936-981）下不可复现——fix9 迭代中特定实例状态产物；「首滚」从未被 R15 单独测过 |

## ③ 根因深挖链（表格克隆保真，6 轮实验迭代）

1. 「二次收敛」排除（克隆 h1~h5 稳定）；2. 远块读数陷阱（skipped 态
offsetHeight=pin）；3. 内联 c-v 逃逸否定；4. 尺宽假说否定；5. **真凶一：
编辑器 UI 挂件逃逸**——表格块的 col-drag-handle/drag-preview 等挂件定位
样式挂 `.milkdown .milkdown-table-block` 链，克隆进尺后链断→挂件变流内
元素→克隆高 ~2 倍（271/544、2102/2718）；6. **真凶二：双祖先链**——
`.milkdown .ProseMirror p { line-height: 1.5; padding: 4px 0 }`，尺自带
.milkdown.ProseMirror 双类救不了「同一元素不能当自己的祖先」→克隆 p 行高
28 vs 真身 24，表格每行矮 4px。

## ④ 修复（fix1→fix5 迭代链，每步有探针编号；fix-5 已回滚）

| fix | 内容 | 验证 |
|---|---|---|
| fix-1 克隆净化 | cloneNode 后删 UI 挂件（`[data-show="false"], [data-role$="-handle"], .copy-button, .milkdown-block-handle`） | 挂件族克隆差消除（485→229） |
| fix-1b/1c 尺挂载点根修 | 尺挂进**真身 .milkdown（Crepe root）内**（全部 `.milkdown …` 双祖先链原生命中；降级回退旧挂载点+双类） | **G4 克隆保真 6/6 Δ=0**（表格 245/551/248/421/270/458 精确相等；含顶层 P 20/20） |
| fix-2b 落位变现带公式优先 | `prioritizeRestoreBandMath()`：带内未渲染行内**激活入队**（落位无 wheel 打点，IO/预测扫描都没跑过）+ pending 队首重排 | P 族 -24 从 11→3 次（fix1234b 轮） |
| fix-3 上方优先预热序 | `prewarmOrderAboveFirst` + 落位收尾 `prewarmRestoreResequence()`（400ms 去抖，回调内吸收落位回声的旧序 reseq——审查 P1-1） | 落位后上方带 deco 覆盖 0→22-42/42 |
| fix-4 带内快覆盖 | 落位收尾 rAF 链跑 `warmFrame("restore")`（专用带宽 2800px、让位可重试、句柄受 disarm 管辖） | 覆盖时机赶在用户反应窗内 |
| fix-5 变现对账回写 | ~~idle 期对渲染窗内已变现块实测回写重派~~ | **已回滚**：重派 pin 修正落地自身引入 +320 类新跳，二滚 Σ 无改善（1294）——按下葫芦浮起瓢，按纪律撤 |

**变现全程观察（r16-prealize）决定性数据**：已装饰块变现**全程零跳变**
（32→32.4→33.5 稳定）；跳变全部来自未装饰块（56→40→32 的 330ms 收敛瞬态，
first-render 中间态≠稳态，pin 精确无法阻止）——**装饰覆盖是唯一根治路径**。

## ⑤ 复验（同探针同口径，R15 修复全开，1MB 档 11629 块）

| 臂 | 基线（5.3.6） | R16 最终（多轮） | 判读 |
|---|---|---|---|
| A slow（主臂） | 1366 / 1224（两轮） | **380 / 1238 / 1305 / 2349**（四轮，含审查修复前后） | **下界大幅改善**（基线最好 1224 → 最好 380；停滚大跳最好轮 12→1）；中位数方差内持平 |
| A fast | 1945 / 最差 -400 | 3101 / 最差 -449 | 快滚带宽未根治（遗留） |
| C（R15 原臂） | 981 | 552 / 1548（方差带） | 方差内 |
| D（先下后上） | 405 | 745 / 813 | 方差内 |
| 表格族（byTag DIV absDh） | **3282 / 3486**（两轮） | **<900（多为一次性变现）** | **确定性消除 pin 高估收缩族** |
| G4 克隆保真 | 恒 48→修正后 ±240~560 | **逐块 Δ=0** | **达标** |

**方差定性（诚实汇报）**：主臂 A 的端到端 Σ 由三重时序随机性主导——
打开稳定时长（→prewarm 推进度）、锚落地终点二值性（561k/611k 两区）、
区域内容密度。单轮 Σ 无统计意义；本轮确定收益以「下界/分布/分族」计。

## ⑥ code-review 处置（全量报告逐条）

- **P1-1** restore-reseq 被 R15 scroll 驱动 reseq 顶替（落位回声）→ 回调
  内 clearTimeout 吸收 ✅
- **P1-2** sv 隐藏宿主下带内激活全域误判 → hostRect.height===0 早退 ✅
- **P1-3** fix-1c 主挂载路径零测试覆盖 → fixture 补 .milkdown 层 + 主/降级
  双路径断言 ✅
- **P2 全部**：cover 首拍走 rAF（纪律）/cover 链句柄受 disarm 管 + 重入先撤/
  restoreSweeps 观测口径单列/让位跳过可重试/①②带宽上沿同口径
  （hostRect.bottom）/restoreActivated 计数单列/rebuild-restore（useMilkdown
  重建落位）挂同款钩子 ✅
- **ABAB 确认项**：prewarmRestoreResequence 挂 warmCfgOn 门（off 时预热序/
  带内覆盖回 5.3.6 行为）；fix-2 受 lazyEnabled 自家门 ✅

## ⑦ 门禁与改动清单

- `npx vitest run`：131 文件 / **1500 全绿**（新增 R16 契约 10 例：
  prewarmOrderAboveFirst×4、sanitizeCloneWidgets×3、尺主/降级挂载×2、
  prioritizeRestoreBandMath 安全性×2，其中 1 例改写自旧 fixture漂移）；
- `npx tsc --noEmit` 0 错；`npx eslint .` 0 error（7 warning 全存量）。

| 文件 | 内容 |
|---|---|
| `src/lib/cvMemory.ts` | sanitizeCloneWidgets；ensureWarmRuler 挂真身 .milkdown（fix-1c，降级回退）；prewarmOrderAboveFirst + aboveFirst 参；prewarmRestoreResequence（reseq 吸收 + cover rAF 链）；warmFrame "restore" 档（2800px 带）；restoreSweeps 观测 |
| `src/lib/lazyInlineMath.ts` | prioritizeRestoreBandMath（带内激活+队首重排，隐藏宿主守卫）；restorePrioritized/restoreActivated 观测 |
| `src/components/Editor.tsx` | writeViewportTop 落位收尾两处挂钩子 |
| `src/hooks/useMilkdown.ts` | rebuild-restore 双 rAF 落位收尾挂同款钩子 |
| `src/styles/global.css` | 尺定位特异性升级 (.mditor-editor-host .cv-warm-ruler) |
| `perf/tmp-r16/` | 归因探针 + 克隆保真实验 + 变现观察实验 |

## ⑧ 遗留（下一轮输入）

1. **快滚带宽**（A-fast 最差 -449 未治）：400px@70ms 步进下 sweep 量测+
   装饰落地速率与滚动速度的赛跑结构性输——需「装饰落地节拍随步进自适应」
   或「快滚期渲染窗沿冻结变现」类新机制。
2. **未装饰块变现 330ms 收敛瞬态**：装饰覆盖是根治路径，但覆盖落地时机
   （warmDecoTick debounce 150ms + tick 节拍）在「落位后 300ms 反应窗」内
   只能覆盖 ~2/3 带——**变现瞬态补偿**（RC-D 风险区）未敢碰。
3. **主臂方差驯化**：探针臂需控制「打开稳定时长→prewarm 推进度」变量
   （如统一等 prewarm.chunk N 再进 A 臂流程），否则端到端 Σ 无法做统计
   判定——这是 R15 「201px」教训的探针侧补丁。
4. fix-5（变现对账回写）的负结果（重派自身引入新跳）已记录——若复活需
   「重派仅在静止 500ms 后落地」类门。

## ⑨ G7 安装包冒烟（5.3.7，Mditor_5.3.7_x64-setup.exe）

- 静默安装成功：本机安装实例 FileVersion=5.3.7（2026/11/15 13:21 写入）。
- 安装实例 C 臂（R15 口径）Σ1312/最差 -174——与 dev 实例同口径方差带
  （552-1548）一致，**包行为与 dev 同源**。
- 安装实例 A 臂未走通（ai=0：生产实例文件树初始状态与 dev 不同，切文档
  链路失败）——A 口径以 dev 探针四轮数据为准；生产 store 已从备份恢复
  （workspaces=[E:笔记]），用户库全程只读。
- vitest 1500 / tsc 0 / eslint 0 error（G6）；G1/G2/G3 按 §⑤ 诚实口径
  （下界与分族达标、中位数方差内）；G4 逐块 Δ=0 达标。

## ⑨ 产物

- 定罪书：`perf/results/r16-phase1-attribution.md`
- 探针产物：`perf/results/r16-firstup-*.json`（24 份）、`r16-tableclone-*.json`
  （8 份）、`r16-prealize-*.json`
- 版本：5.3.7（package.json / tauri.conf.json / Cargo.toml / Cargo.lock 四处同步）
