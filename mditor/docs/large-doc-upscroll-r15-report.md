# R15 结题报告：大文档「初次向上滚动抖动」残留根修（R14 之后第二轮）

> 任务口：R14（5.3.5）已修一轮但未根治——「修复大文档初次向上滚动页面抖动
> 的问题（下滑不会），已经修了一轮但是没修好，先探明根因，再修复；修复后
> 审查代码质量，全面优化后打包最新版本」。
> 探针与测量产物：`perf/tmp-r15/probe-attrib.mjs`（逐帧归因探针：哨兵 +
> 视觉双口径、带内逐块 height/deco/katex 跟踪、计数器差分、克隆对照实验）、
> `perf/results/r15-attrib-*.json`（12 份，含 fix1-fix9 迭代链）。

## ① 归因（r15 归因探针，1MB 档 11629 块跳 90% 慢滚上 40×120px@160ms）

R14 修复开启下的残留跳变全部实锤归因（run1/run2，同场景三次复跑）：

| # | 机制 | 证据指纹 |
|---|---|---|
| RC-A | **行内公式占位↔渲染态高度差**：克隆量测尺量的是「源码占位态」高，变现时公式已渲染（±1 行 ≈24px） | `dh=-24/-23.6 decoP=true @dist≈1200` 成族；反向 `katex dh=+24 @dist≈890`；滚动中 ±16-49px 每秒多次 |
| RC-B | **prewarm 干扰**：开档预热仍按开档视口的「先下后上」序推进，1MB 档 1-2 分钟跑不完；滚动一停（G6 500ms）批次恢复，强制 visible 批把上方数十块一次性变现，位移 -90~-800px（补偿不足/哨兵换块），与 prewarm.comp 同帧出现 | 停滚尾段 -320/-415/-119 三连跳；开场首帧 -799 |
| RC-C | **装饰派发无限顺延**：warmDecoTick 把超预算簇拆回单块，下一拍相邻单块又合并成同一个超预算簇 → 永远派不动 | settle 期末带内装饰覆盖仅 12/37（稀疏孤立）；未装饰块 3em↔真高变现 +168/+197 |
| RC-D | 双重补偿回路（本轮实施中发现）：cvdeco-comp 同步补偿后，scrollDebug anchor-comp 下一静止帧对同一位移再补一次 → scrollTop 漂移 + 补偿写被 warm/math 泵的 scroll 监听误读为用户滚动（方向翻转/误触大跳转重排序/预热重启风暴） | anchor.comp 44 次/cvdeco.comp 写入被消费式登记吞掉后另一监听污染；诊断轮 endY 漂到 0 |
| RC-E | **量测尺克隆被 c-v:auto 跳过（隐蔽根因，r15-exp2 克隆对照实验实锤）**：`.cv-warm-ruler > *` 的 `content-visibility:visible` 覆盖特异性 (0,1,0) 斗不过基础规则 `.mditor-editor-host[data-big] .ProseMirror > *` 的 (0,3,0)——尺锚在文档流顶部，深滚动位必然在浏览器渲染窗外 → **克隆全部被跳过，量出来的永远是 3em=48 占位高**（任意候选宽度下克隆恒 48，真实块 32/56）→ R14 以来尺输出的 pin 大面积失真 | 克隆对照实验：`atContentW=48/atBlockW=48/atContentPlus2=48` vs `realH=32/56` |

## ② 修复（fix1→fix9 迭代链，每步有探针编号）

### cvMemory.ts
- **量测尺公式终态化**（`finalizeCloneMath`）：克隆内未渲染公式逐个写缓存/冷算
  真身 HTML（同 `applyRenderedHtml` DOM 形态）或会话盒锁盒复刻——pin = 变现
  时刻高度；KaTeX 失败时占位即真态（与 lazyInlineMath 失败语义一致）。
  v1 只认缓存命中（拒量冷区）被 fix1 否决（measured=5/覆盖 0/36，裸变现更糟）
  → v2 冷算 + 每块 ≤6 条预算（超预算退盒/拒量，防滚动帧冻结）。
- **量测尺宽度根修**：尺宽从「候选块宽」改为「真实 .ProseMirror 的
  clientWidth」——尺继承 PM 水平 padding（64px×2），按块宽设尺会让克隆内容
  宽窄 128px，临界段落多折一行。
- **RC-E CSS 特异性根修**（global.css）：强制克隆 visible 的选择器写足
  `(0,4,0)`（`.mditor-editor-host[data-big] .ProseMirror.cv-warm-ruler > *`）。
- **warmDecoTick 重写**：拆平去重 → 按「距当前视口锚块文档距离」升序分段
  （落地序=变现序；fix8 教训：warmDir 全局 ASC/DESC 会把静止期大批量 pin 派
  到文档顶，当前带反而最后）→ 每段一次 rebuild-slice + **段级同步补偿**
  （decoAnchorComp：死区 1px / 限幅 8000 / 哨兵防护 12000）→ 时间预算 8ms
  自适应（超时减半）→ 未派发原样回队（单块粒度，根除无限顺延）。
- **prewarm 全面迁移克隆尺**：废除「rebuild 派发强制 visible → 原位量高 →
  哨兵补偿」链（三宗罪见 runPrewarm 头注）——只填表 + 经装饰队列落地；
  保留 G6 让路/webfont 门/代际顶替；**大跳转（≥max(480,半视口)）400ms 去抖
  后以新视口带重启预热序**（reseq 跳过 95% 快路径）。
- **已学未装饰兜底重排**（candidateOf）：表命中而无装饰的块跳过量测直接
  重排装饰（防队列溢出丢派发后永久裸奔）。
- idle 量测吞吐 12→64 块/拍；队列上限 512→4096；补偿/自写抑制全面接入
  scrollDebug 共享期望值登记（seq 去重多消费者）。

### lazyInlineMath.ts
- **渲染批同步补偿**（mathpump-comp）：泵每帧渲染批（滚动带内 + 静止补绘）
  在 rAF 内 render → flush 哨兵差值 → 补 scrollTop → paint，上方块首渲位移
  零帧可见——**上滚带渲染放开**（废除 R4-①「留队走静止」与 R6 Fix-B
  「盒预留+命中才直绘」保守门），命中直绘 + 未命中帧预算内冷算。
- **上向激活带扩到渲染窗外**（UP_BAND_PX=1800 > 渲染窗 ≈1250）：公式在块
  变现前渲染完，变现即终高 = pin。
- scroll 监听自写抑制（seq 去重）+ 吞掉时推进基线。

### scrollDebug.ts
- **共享期望值登记**（noteExpectedScrollWrite/matchExpectedScrollWrite）：
  非消费式 seq 匹配，多监听方各自去重（消费式单槽会让后注册的监听把补偿
  当用户滚动）；anchor-comp 自身写入也登记。
- **双重补偿防线**：补偿族写入（prewarm/premount/cvdeco/mathpump-comp）
  250ms 窗内 anchor-comp 只吸收基线不再补（同一位移补两次 = scrollTop 漂移
  + 可见跳变的 runaway 回路）。

### inlineBoxPrewarm.ts
- **默认开启**（R11 拍板落地）：空闲分批把已缓存公式测盒填 inlineBoxes，
  占位锁盒复刻真身行内布局（render 零高度差 + 尺终态化保真）。

## ③ 复验（同场景探针，视觉口径 = 锚块 rect.top 残差扣除滚轮量、剥离 ±120 滚轮采样伪影）

| 口径 | R14 开启基线（run1/run2） | R15 终版（fix9） |
|---|---|---|
| 真实视觉跳变 | 17-23 次 / Σ~1400-1500px | **20 次 / Σ201px（↓86%）** |
| 单次最差 | -120（整滚轮步长被吃）/ -320 / -415 / -800 | **-24px 一次，其余 ≤17px** |
| 停滚后大跳 | -320/-415/-119 三连 | **绝迹**（prewarm 零派发 + 重排序） |
| settle 期末带内 pin | 0-12/37 | 11/40 且全文档 448→5085（距离排序） |
| 克隆量测保真 | 恒 48（c-v 跳过） | atContentW == realH（56=56） |

残余水位：亚行级（2.5-8px）的 KaTeX 行盒微差族（滚动中不可感知）；首轮
滚动的表格纠错波（48→真值自纠，一次性）。

## ④ 代码审查落地（code-reviewer 全量报告逐条处置）

- **P0-1** 期望值登记单槽消费式 → seq 非消费匹配 + 双监听各自去重 ✅
- **P1-1** warm 吞掉补偿不推基线 → 推进 warmLastScrollTop ✅
- **P1-2** 克隆内冷算无上限 → FINALIZE_COLD_MAX=6 + 超预算退盒/拒量 ✅
- **P1-3** 已学未装饰永久裸奔 → candidateOf learned 兜底重排 ✅
- **P1-4/P1-5** v1 语义残留注释 / R6 Fix-B 残留注释 → 全部改写 ✅
- **P2 全部**：inlineBoxPrewarm readCfg 部分注入关开关、hasReservedBox 死码
  删除、预热遗留导出标注、孤儿注释清理、测试重置钩子补齐（warmDir/
  lastScrollTop/touchY/selfWriteSeq + expectedScrollWrite reset）、reseq 快
  路径盲区、idle 派发自适应减半、pumpCompensate 防护线常量化 ✅
- 审查另实锤的双重补偿回路（anchor-comp × cvdeco-comp）→ 补偿族吸收防线 ✅

## ⑤ 门禁与改动清单

- `npx vitest run`：129 文件 / **1490 全绿**（策略测试随 R15 语义改写 3 例、
  新增 finalizeCloneMath DOM 契约 2 例 + decoAnchorComp 1 例）；
- `npx tsc --noEmit` 0 错；`npx eslint .` 0 error（7 warning 全为存量）。

| 文件 | 内容 |
|---|---|
| `src/lib/cvMemory.ts` | prewarm→克隆尺；finalizeCloneMath；warmDecoTick 重写（距离排序分段+段级补偿+自适应）；reseq；learned 兜底；idle 吞吐 |
| `src/lib/lazyInlineMath.ts` | mathpump-comp；上滚带放开；UP_BAND_PX；自写抑制 seq |
| `src/lib/scrollDebug.ts` | 共享期望值登记（seq）；anchor-comp 双重补偿防线 + 自写登记 |
| `src/lib/inlineBoxPrewarm.ts` | 默认开启 + readCfg 修复 |
| `src/styles/global.css` | 尺克隆 visible 特异性根修 (0,4,0) |
| `perf/tmp-r15/` | 归因探针（双口径 + 克隆对照实验） |

移除路径：各段头注均有说明（cvMemory R14/R15 段、lazyInlineMath R15 段、
scrollDebug 期望值登记段、global.css 尺段）。
