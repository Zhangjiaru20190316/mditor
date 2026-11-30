// R1 行内公式视口懒渲染（大文档打开墙的行内侧）。
//
// 背景：math_inline 的 toDOM 对每个节点同步跑 katex.render——1MB 压测副本
// 2.5 万个行内公式 ≈ 3.5~4s 纯 JS，且这些 DOM（每个公式数十节点）参与首屏
// 布局（默认档）与序列化外的所有遍历。content-visibility 只跳过布局，不跳过
// DOM 构建。块级公式已随 code-block 组件的 IntersectionObserver 懒挂载，行内
// 是唯一全量渲染的公式形态。
//
// 机制：nodeview 占位（span 内放公式源码文本）+ IntersectionObserver（余量
// 800px）临近渲染 KaTeX、远离延迟降级回占位（TEARDOWN_DELAY，与 code-block
// teardown 同款思想）。仅 cv 档大文档启用（isBigDocCv：体量/密度判据；
// 开关 v5.0.6 起锁定开启。默认档急切渲染——无 content-visibility 时懒渲染
// 的块高变化是全文档回流，scroll-abab 实测默认档滚动 p50 4.2→41.7ms，
// 得不偿失）。
//
// 渲染泵（R1b，公式密集文档滚动回归修复；R3 接缓存 + 滚动中小额渲染）：
// IO 回调只入队，不同步渲染。滚动进行中（SCROLL_QUIET_MS 内有滚动事件）
// 不再「占位即终态」——那会让 LaTeX 密集文档滚动时整屏行内公式停在源码
// 态、静止后才批量补绘，形成「先源码占位、后公式」的闪烁；现在滚动中
// 每帧按 SCROLL_RENDER_BUDGET_MS 小额预算渲染已进入真实视口的条目（探测
// 仅限 IO 余量带内的条目——带外条目几何上不可能进真实视口或方向带，免
// 探测，探测窗口不被滚动历史里的旧条目占满；另有封顶兜底），katexCache
// 命中的视口内条目直绘成本 <0.1ms，绕过滚动门与预算但受单帧条数软上限
// 约束（暖缓存快速回滚也不掉帧）。滚动中出队优先级：视口内 > 滚动方向
// （wheel deltaY / touch 相邻位移符号；键盘滚动无方向可推断，复位为无
// 偏好）前方 800px 带内 > 其余。离屏降级回占位前记录渲染态高度，占位以
// minHeight 撑住原行高（回滚时命中缓存直绘，无重跑 KaTeX 的二次闪烁）。
// 静止后维持每帧 PUMP_FRAME_BUDGET_MS 预算的全量补渲染。初版在 IO 回调
// 里同步渲染整批 entries，公式密集文档（1MB 副本 katex≈1.6 万）快速滚动
// 时形成 300-700ms 长任务风暴：scroll-abab 实测滚动帧 p50 94-150ms，比
// 关闭懒渲染（A 臂）还差 41%（on 档）~23 倍（off 档）——教训是别回退成
// 同步渲染，不是别在滚动中渲染。选中（NodeSelection）与编辑重渲染仍立
// 即执行。
//
// R4 两项叠加：
//  ① 滚动帧预算富余时顺带渲染方向前方带内条目：视口内组处理完后，若同一
//    t0 时钟仍有富余（< SCROLL_RENDER_BUDGET_MS），band 组继续用该时钟
//    渲染——命中走直绘（hitPaints 软上限与视口内共用计数），未命中在剩余
//    预算内冷算 KaTeX；预算耗尽或软上限打满即停，band 剩余回插队首（出队
//    优先级维持 视口内未绘完 > band 剩余 > 其余）。富余是 band 专属的补充
//    预算，视口内 5ms 语义不变，band 绝不挤占视口内。向下滚动：band 在
//    视口下方，首渲高度变化（冷算与命中直绘同）只向下生长、不影响视口
//    内容。向上滚动时 band 在视口上方——R15 起上方带渲染放开（原「维持
//    留队走静止补渲染」策略废除）：泵每帧渲染批挂 mathpump-comp 同步补偿
//    （rAF 内 render → flush → 补 scrollTop → paint，零帧可见窗口），上向
//    激活带扩到渲染窗（≈1250px）外——公式在块变现**前**渲染完，变现即终
//    高，与 cvMemory 终态化 pin 对齐（上滚 ±24px 成族跳变的根治位）。编辑
//    器滚动容器仍关闭 overflow-anchor（Chromium 锚定放大位移的历史教训
//    不变）。
//  ② 空闲后台预热（lib/mathCachePrewarm.ts）在载入后把整篇公式源码算进
//    katexCache，冷路径在滚到之前已被消灭。本模块导出 msSinceUserInput
//    作为输入时间戳的单一来源（渲染泵静止门与预热让路窗口共用，预热模块
//    不得另挂一份监听）。
//
// R13 输入盲区同修：wheel/touch 打点覆盖不了滚动条拖拽、键盘滚动
// （PgDn/End/方向键）与程序化滚动（目录跳转/查找定位/恢复梯子）——这些
// 剖面只有宿主 scroll 事件。新增 scroll 监听（capture/passive，只认宿主滚
// 动体）做补充驱动：方向由差分符号推、步进记 noteScrollStep、预测扫描
// scheduleProactiveSweep(true) 绕过静止门（scroll 本身即"位置在变"），大
// 位移（≥max(480, 半视口)，跳落点剖面）复用 Fix-A' 同步直绘带。纪律不
// 变：scroll 驱动绝不 mark()（程序化补偿写也会触发 scroll，误记会把补偿
// 窗判成滚动中——R1b ready 23→10 回落教训）；渲染仍全部经泵的帧预算。
//
// 等价性（红线判定，R1 反向判据）：
//  * Ctrl+F 计数走 markdown 源串（SearchBar regex），与 DOM 无关——恒等价；
//    window.find 侧占位文本=公式源码，与 KaTeX MathML annotation 同样可命中。
//  * 跨视口选区/全选：占位 span 保留完整源码文本，selection/Ctrl+A 语义不变；
//    复制走 PM 文档序列化（不经 DOM）。
//  * 批注 marker 盖章与 math_inline 无交集。
//  * 选中公式（NodeSelection）立即渲染真身（selectNode），LatexInlineTooltip
//    的 shouldShow 读 selection.node——与渲染状态无关。
//  * KaTeX 单实例：渲染经 katexCache 走被 overrides 钉住的同一 katex
//    0.18.4（renderToString 与原 katex.render 同 options 同输出）。

import { Plugin, PluginKey } from "@milkdown/prose/state";
import type { NodeView, EditorView } from "@milkdown/prose/view";
import type { Node as PMNode } from "@milkdown/prose/model";
import { $prose } from "@milkdown/utils";
import { peekCached, renderToStringCached } from "./katexCache";
import { isBigDocCv } from "./memory";
import {
  scrollCount,
  noteScrollWrite,
  noteExpectedScrollWrite,
  matchExpectedScrollWrite,
} from "./scrollDebug";
import { span } from "./frameTrace";

/** 视口观察余量：提前 800px 渲染（慢速滚动不闪占位）。 */
const IO_MARGIN = "800px";
/** 离开视口后延迟降级回占位（ms）——快速来回滚动不做抖动式重建。 */
const DEMOTE_DELAY = 2500;
/** 滚动静止判定窗口（ms）：窗口内出现过滚动事件则全量渲染暂缓。
 *  取 400ms：基准滚轮节奏 ~190ms/格仍在滚动中；慢速阅读式滚动（>400ms/格）
 *  不受影响，公式照常提前渲染。 */
const SCROLL_QUIET_MS = 400;
/** 渲染泵单帧预算（ms）：静止后每帧最多花这么多时间补渲染。 */
const PUMP_FRAME_BUDGET_MS = 10;
/** R17 fix-7：恢复覆盖窗内的泵帧预算（ms）。落位收尾的反应窗（~300ms）内
 *  变现带的公式必须渲染完（r16 终轮 P 族 n=69-117 Σ780-1300 的 ±24 族 =
 *  「变现先于渲染」），10ms/帧在 KaTeX 冷算 + 队列前置条目竞争下追不上。
 *  只作用于静止补渲染路径（scrollQuiet 门），用户一滚即回普通路径；24ms
 *  长帧只出现在交互前，不可见。 */
const PUMP_RESTORE_BUDGET_MS = 24;
/** 恢复覆盖窗的泵加速截止时间戳（performance.now() 时钟；0 = 不在窗内）。 */
let pumpRestoreUntil = 0;
/** 纯函数（单测）：泵帧预算选择——覆盖窗内用恢复档，否则普通档。 */
export function pumpFrameBudget(now: number, restoreUntil: number): number {
  return now < restoreUntil ? PUMP_RESTORE_BUDGET_MS : PUMP_FRAME_BUDGET_MS;
}
/** 滚动中视口内小额渲染预算（ms）：滚动未静止时每帧只花这么多渲染已进入
 *  真实视口的条目（KaTeX 未命中路径）；缓存命中直绘不受此预算约束。取 5ms
 *  与输入事件合并的帧预算同量级——滚动中主诉是不掉帧，不是补齐公式。 */
const SCROLL_RENDER_BUDGET_MS = 5;
/** 滚动中方向性出队的前方带宽（px）：与 IO_MARGIN 同宽——IO 入队的本就是
 *  800px 余量带内的条目，静止补渲染时方向前方（即将滚到的一侧）优先。 */
const FORWARD_BAND_PX = 800;
/** R19 上向激活带（px）：解除 cvMemory ProseMirror DecorationSet 的 O(N×M)
 *  200ms 阻塞后，rAF 不再饥饿，上向带得以对齐并稳定越过 WebView2 154 实测
 *  ~2200px 渲染窗前沿（f13A2 变现位置 1941~2209px）——配合 cvMemory 跳过态
 *  预绘与由近及远出队，公式在块变现前完成渲染，变现即终高 = pin。 */
export const UP_BAND_PX = 2600;
/** 滚动中每帧最多做多少次 getBoundingClientRect 判定：读阶段批量探测后
 *  统一进入写阶段（避免逐条读写交替触发布局抖动）。探测只针对 IO 余量带
 *  内的条目（带内数量有几何上界，与滚动历史无关），此上限仅作兜底——
 *  超出部分按原序视作「其余」留在队尾。 */
const MAX_RECT_PROBES_PER_FRAME = 256;
/** 滚动中单帧缓存命中直绘的条数软上限：命中虽廉价（Map 查找 + innerHTML
 *  ≈0.1ms/条），探测上限内的命中全部直绘在暖缓存快速回滚（本特性主场景）
 *  时单帧可累计十余毫秒仍掉帧；超出部分回插队首下一帧再绘（命中路径不
 *  跑 KaTeX，多等一帧视觉无感）。 */
export const SCROLL_HIT_PAINT_CAP = 64;
/** 键盘滚动键（方向复位用）：这些键驱动滚动但无从推断方向，按下即把
 *  scrollDir 复位为无偏好，避免沿用上一次滚轮的方向把带内优先级指错侧。 */
const KEY_SCROLL_KEYS = new Set([
  "PageUp",
  "PageDown",
  "Home",
  "End",
  " ",
  "ArrowUp",
  "ArrowDown",
]);

/** 大文档才启用（模块级开关由 useMilkdown 在载入/建实例时按体量维护）。 */
let lazyEnabled = false;

export function setLazyInlineMathEnabled(v: boolean): void {
  lazyEnabled = v;
}

export function lazyInlineMathEnabled(): boolean {
  return lazyEnabled;
}

interface LazyMathView extends NodeView {
  dom: HTMLElement;
}

/** 视口观察器共享（math_inline 数量级=万，独立 IO 句柄太重）。 */
const callbacks = new WeakMap<Element, (visible: boolean) => void>();
let sharedIO: IntersectionObserver | null = null;

function getIO(): IntersectionObserver {
  if (!sharedIO) {
    sharedIO = new IntersectionObserver(
      (entries) => {
        for (const e of entries) callbacks.get(e.target)?.(e.isIntersecting);
      },
      { rootMargin: `${IO_MARGIN} 0px ${IO_MARGIN} 0px` }
    );
  }
  return sharedIO;
}

// ---- 渲染泵：IO 只入队；滚动中视口内小额渲染，静止后按帧预算全量补渲染 ----
type PendingRender = {
  /** 目标元素：滚动中按 getBoundingClientRect 判定视口/方向带；探测前用
   *  isConnected 廉价丢弃已销毁的残留条目（disconnected 元素 rect 全 0，
   *  向上滚动时会被误分类进带内长期占位）。 */
  el: HTMLElement;
  /** 入队时刻（performance.now）：泵统计（__mathPumpStats）观测最老条目
   *  等待时长用——只读观测，不参与任何调度决策。 */
  enqueuedAt: number;
  /** IO 余量带内（800px）可见性（活读——条目在队期间元素可能滚出带再滚
   *  回）：带外条目几何上不可能进真实视口或方向带，免探测直接归「其余」，
   *  探测窗口与滚动历史解耦。 */
  ioVisible: () => boolean;
  /** 缓存命中探测（纯查不绘）：命中走 run() 的直绘路径（绕过滚动门与时
   *  钟预算，受单帧条数软上限约束）。 */
  isCached: () => boolean;
  /** R10 Fix-A：预测式激活条目跳过 ioVisible 预过滤（IO 回调对 cv-skip
   *  子树滞后，预测条目激活时 ioVisible 仍为 false——几何归属判定交给
   *  classifyEntry 真判据：实际离带/离视口自动归 rest，无探测滥用）。 */
  probe?: boolean;
  /** R19：所属顶层块引用（预测激活时携带；c-v 跳过态下内联 span 的 gBCR
   *  可能为 0×0，但顶层块框位置准确，供泵帧做距离排序与过带清理）。 */
  block?: Element | null;
  /** 有渲染态盒尺寸预留（元素级 WeakMap 或 R5 Fix-B 会话表）：上滚 band
   *  直绘的安全前提——锁盒占位已复刻真身行内布局，直绘零折行/行框变化
   *  （R6 Fix-B + R7 Fix-A 宽度维度）。 */
  run: () => void;
};

const pendingRenders: PendingRender[] = [];
let pumpScheduled = false;
let lastUserInputAt = -Infinity;
let userInputHooked = false;
/** 最近一次滚动方向：1 向下（内容上移，前方=视口下方）、-1 向上、0 未知
 *  （键盘滚动/初始态——无方向偏好，出队只分视口内/其余）。 */
let scrollDir: 0 | 1 | -1 = 0;
/** 上一次 touchmove 的 Y：touch 无 deltaY，用相邻两次位移符号推方向。 */
let lastTouchY: number | null = null;
/** R13：宿主 scrollTop 差分基线（scroll 驱动预测扫描用；null = 首事件建基线）。 */
let lastScrollY: number | null = null;
/** 最近已吞掉的自写补偿登记序号（seq 去重，R15 P0-1）。 */
let lastSelfWriteSeq = -1;
/** R10 Fix-A：最近滚轮/触摸步进幅度（px，取近 5 次最大值）——快滚步进可
 *  一步穿越整个预测带（1200px 步进 vs 800px 带），带前沿按步进自适应外扩
 *  让元素提前一步入队（泵在进带/进视口帧渲染，几何上仍视口外完成）。 */
const recentSteps: number[] = [];
let stepMargin = 0;

function noteScrollStep(px: number): void {
  if (px <= 0) return;
  recentSteps.push(px);
  if (recentSteps.length > 5) recentSteps.shift();
  stepMargin = Math.min(2400, Math.max(...recentSteps));
}

// ---- 泵统计（R6 观测补点：只计数不改变任何调度行为；探针经 ---------------
// ---- window.__mathPumpStats() 轮询，用于 M2 队列饥饿与 T 组归因取证） -----
const pumpStats = {
  /** 累计入队次数（enqueueRender）。 */
  enqueued: 0,
  /** 累计 run() 执行且真正落绘（含命中直绘与冷算）。 */
  rendered: 0,
  /** 累计 render() 抛异常回退占位（M-c 候选的观测点）。 */
  renderFailed: 0,
  /** 累计 run() 时元素已销毁被静默丢弃。 */
  dropped: 0,
  /** 累计预算耗尽/软上限打满回插队首次数（M-b 饥饿观测）。 */
  deferred: 0,
  /** 累计缓存命中直绘条数（绕时钟预算路径）。 */
  hitPaints: 0,
  /** 累计冷算渲染条数（KaTeX renderToString 未命中）。 */
  coldRenders: 0,
  /** 滚动中帧数（pumpScrollFrame 执行次数）。 */
  scrollFrames: 0,
  /** 静止补绘帧数（全量补渲染路径执行次数）。 */
  quietFrames: 0,
  /** 观测史内最老活条目等待时长的峰值（ms，会话累计）。 */
  oldestWaitPeakMs: 0,
  /** R10 观测：IO 回调进带累计（与 ioLeave 对读区分回调到达 vs 泵消费）。 */
  ioEnter: 0,
  /** R10 观测：IO 回调离带累计。 */
  ioLeave: 0,
  /** R10 观测：最近一次进带回调时刻（performance.now，探针对齐换装触发链）。 */
  lastIoEnterAt: 0,
  /** R10 Fix-A 观测：预测式扫描执行次数。 */
  proactiveSweeps: 0,
  /** R10 Fix-A 观测：预测式扫描激活（入队）的行内条数。 */
  proactiveActivated: 0,
  /** R10 Fix-A' 观测：jump 组同步直绘成功次数。 */
  syncNow: 0,
  /** R10 Fix-A' 观测：jump 组命中但降级（未命中缓存/上滚无盒/超上限）。 */
  syncDefer: 0,
  /** R13 观测：scroll 事件驱动的预测扫描排程次数（滚动条拖拽/键滚/程序化滚动剖面）。 */
  scrollDriven: 0,
  /** R16 fix-2 观测：恢复落位收尾重排到队首的变现带条目数（累计）。 */
  restorePrioritized: 0,
  /** R16 fix-2b 观测：恢复落位带内激活入队的行内条数（与 wheel 驱动的
   *  proactiveActivated 口径分开——审查 P2-6）。 */
  restoreActivated: 0,
  /** R19 观测：c-v 跳过态块内直接预绘的已缓存行内公式条数（零布局开销）。 */
  skippedPrePainted: 0,
};

/** 泵统计快照（按需 O(队列长度)；探针轮询用，泵帧内不调用）。 */
export function getMathPumpStats(): {
  enqueued: number;
  rendered: number;
  renderFailed: number;
  dropped: number;
  deferred: number;
  hitPaints: number;
  coldRenders: number;
  scrollFrames: number;
  quietFrames: number;
  queueDepth: number;
  liveQueued: number;
  oldestWaitMs: number;
  oldestWaitPeakMs: number;
  ioEnter: number;
  ioLeave: number;
  lastIoEnterAt: number;
  proactiveSweeps: number;
  proactiveActivated: number;
  scrollDriven: number;
  restorePrioritized: number;
  restoreActivated: number;
  skippedPrePainted: number;
} {
  const now = performance.now();
  let live = 0;
  let oldest = -1;
  for (const e of pendingRenders) {
    if (!e.el.isConnected) continue;
    live++;
    const wait = now - e.enqueuedAt;
    if (wait > oldest) oldest = wait;
    if (wait > pumpStats.oldestWaitPeakMs) pumpStats.oldestWaitPeakMs = wait;
  }
  return {
    ...pumpStats,
    queueDepth: pendingRenders.length,
    liveQueued: live,
    oldestWaitMs: oldest >= 0 ? Math.round(oldest) : 0,
  };
}

/** 控制台出口：window.__mathPumpStats（main.tsx 调用挂载；只读观测）。 */
export function attachMathPumpStatsGlobal(): void {
  try {
    (window as unknown as Record<string, unknown>).__mathPumpStats = getMathPumpStats;
  } catch {
    /* never throw */
  }
}

// ---- R21：demote 波次合批（读/写分离）----------------------------------------
// 每个公式各自 setTimeout 降级：离开 IO 带的公式在滚轮串间隙（>400ms 无输入）集中
// 到期，逐个执行时「读盒尺寸 → 写占位 → 下一个读盒尺寸」，每次读都触发一次强制布局。
// LoAF 实锤（perf/results/r21-phase1-attribution.md）：271KB 档 20 次 demote 合计
// 261ms（单次 52.5ms）、强制布局 21.8ms/条，造成 39~73ms 的掉帧；1MB 档 66ms/12 条。
// 合批：各自到期的降级先进共享队列，由一个 0 延时定时器统一执行——先把全部盒尺寸
// 读完（一次强制布局），再统一写占位。只涉及带外元素，晚不到一帧；执行时若用户
// 又在滚动，整批顺延一个 DEMOTE_DELAY（与单条的静止门语义一致）。DEMOTE_DELAY 不变。
interface DemoteJob {
  measure: () => void;
  apply: () => void;
}
const demoteQueue: DemoteJob[] = [];
let demoteFlushTimer: number | null = null;

/** 仅供测试：重置渲染泵共享态（队列/输入时间戳/帧调度位/滚动方向/统计）。 */
export function __resetRenderPumpForTest(): void {
  pendingRenders.length = 0;
  pumpScheduled = false;
  demoteQueue.length = 0;
  if (demoteFlushTimer != null) {
    window.clearTimeout(demoteFlushTimer);
    demoteFlushTimer = null;
  }
  lastUserInputAt = -Infinity;
  scrollDir = 0;
  lastTouchY = null;
  lastScrollY = null;
  lastSelfWriteSeq = -1;
  recentSteps.length = 0;
  stepMargin = 0;
  pumpRestoreUntil = 0; // R17 fix-7：覆盖窗一并复位
  for (const k of Object.keys(pumpStats) as (keyof typeof pumpStats)[]) pumpStats[k] = 0;
}

/** 用户输入源（wheel/touch/键）标记静止窗口。不监听 scroll 事件：程序化
 *  scrollTop 写入（prewarm-comp 高度补偿、ghost 锚定、恢复落位）也会触发
 *  scroll，会把整个预热补偿期误判成"滚动中"，公式一直被门在占位态
 *  （实测滚到公式带后 ready 23→10 回落）。wheel/touchmove 打点处顺带记录
 *  滚动方向（deltaY 符号 / 相邻 touch 位移符号）供方向性出队；键盘滚动
 *  无方向可推断，翻页/首末/空格/方向键复位方向为无偏好。 */
function hookUserInputOnce(): void {
  if (userInputHooked) return;
  userInputHooked = true;
  const mark = (): void => {
    lastUserInputAt = performance.now();
  };
  window.addEventListener(
    "wheel",
    (e: WheelEvent) => {
      mark();
      const step = Math.abs(e.deltaY);
      if (e.deltaY > 0) scrollDir = 1;
      else if (e.deltaY < 0) scrollDir = -1;
      noteScrollStep(step);
      // R10 Fix-A'：滚动应用前同步微扫（jump 组同步直绘）+ rAF 兜底扫描。
      proactiveSweepSync(step);
      scheduleProactiveSweep();
    },
    { capture: true, passive: true }
  );
  window.addEventListener(
    "touchmove",
    (e: TouchEvent) => {
      mark();
      const y = e.touches[0]?.clientY;
      if (y === undefined) return;
      if (lastTouchY !== null && y !== lastTouchY) scrollDir = lastTouchY > y ? 1 : -1;
      if (lastTouchY !== null) {
        const step = Math.abs(y - lastTouchY);
        noteScrollStep(step);
        proactiveSweepSync(step);
      }
      lastTouchY = y;
      scheduleProactiveSweep();
    },
    { capture: true, passive: true }
  );
  // 手势结束/取消重锚：下一次 touchmove 的首帧不做方向判定（无基准，
  // touchcancel 不重锚会跨手势用陈旧锚点判向）。
  const resetTouchAnchor = (): void => {
    lastTouchY = null;
  };
  window.addEventListener("touchend", resetTouchAnchor, { capture: true, passive: true });
  window.addEventListener("touchcancel", resetTouchAnchor, { capture: true, passive: true });
  window.addEventListener(
    "keydown",
    (e: KeyboardEvent) => {
      mark();
      if (KEY_SCROLL_KEYS.has(e.key)) scrollDir = 0;
    },
    { capture: true, passive: true }
  );
  // R13：滚动条拖拽 / 键盘滚动 / 程序化滚动（目录跳转、查找定位、恢复梯
  // 子）都不产生 wheel/touch——宿主 scroll 事件是这些输入剖面的公共信号，
  // 作为预测式扫描的补充驱动源。只做方向差分 + 扫描排程，**绝不 mark()**：
  // 程序化 scrollTop 写入（prewarm-comp/premount-comp 高度补偿、恢复梯子）
  // 同样触发 scroll，把它记成"用户输入"会把整个补偿窗误判成滚动中，公式
  // 被门回占位态（R1b 实测 ready 23→10 回落，头注纪律）。scrollDir 由差分
  // 符号推（键滚 keydown 无方向 → 此处补上真实方向）。大位移（跳落点，
  // ≥max(480, 半视口)）复用 Fix-A' 同步直绘带：缓存命中的视口沿条目当帧
  // 画完，冷条目入队走泵帧预算。
  window.addEventListener(
    "scroll",
    (e: Event) => {
      if (!lazyEnabled) return;
      const host = document.querySelector<HTMLElement>(".mditor-editor-host");
      if (!host) return;
      const t = e.target;
      if (t !== host && t !== document && t !== document.scrollingElement) return;
      const y = host.scrollTop;
      // R15：自写补偿（mathpump-comp / cvdeco-comp / anchor-comp，经共享
      // 期望值登记）的 scroll 事件按 seq 去重吞掉（非消费式匹配：单槽消费
      // 式会让 warm 侧抢走登记、本侧把补偿当用户滚动）——不驱动扫描、不
      // 污染方向/步进推断；吞掉同时推进基线。
      const selfWriteSeq = matchExpectedScrollWrite(y);
      if (selfWriteSeq >= 0) {
        if (selfWriteSeq !== lastSelfWriteSeq) {
          lastSelfWriteSeq = selfWriteSeq;
          lastScrollY = y;
        }
        return;
      }
      if (lastScrollY === null || y === lastScrollY) {
        lastScrollY = y;
        return;
      }
      const dy = y - lastScrollY;
      lastScrollY = y;
      scrollDir = dy > 0 ? 1 : -1;
      noteScrollStep(Math.abs(dy));
      pumpStats.scrollDriven++;
      if (Math.abs(dy) >= Math.max(480, host.clientHeight * 0.5)) {
        proactiveSweepSync(Math.abs(dy));
      }
      scheduleProactiveSweep(true);
    },
    { capture: true, passive: true }
  );
}

function scrollQuiet(now: number): boolean {
  return now - lastUserInputAt >= SCROLL_QUIET_MS;
}

/** R21：统一执行到期的降级——读阶段（全部盒尺寸）与写阶段（全部占位）分离。 */
function flushDemotes(): void {
  demoteFlushTimer = null;
  // 排队后用户又开始滚动：整批顺延（对齐单条 demote 的静止门）。
  if (!scrollQuiet(performance.now())) {
    demoteFlushTimer = window.setTimeout(flushDemotes, DEMOTE_DELAY);
    return;
  }
  const jobs = demoteQueue.splice(0, demoteQueue.length);
  // 读阶段：此前没有 DOM 写 → 至多一次强制布局。
  span("pump.demote.read", () => {
    for (const j of jobs) {
      try {
        j.measure();
      } catch {
        /* 单条失败跳过 */
      }
    }
  });
  // 写阶段：统一落占位，写后不再读布局。
  span("pump.demote.write", () => {
    for (const j of jobs) {
      try {
        j.apply();
      } catch {
        /* 单条失败跳过 */
      }
    }
  });
}

/** R21：到期的降级进共享队列，由一个 0 延时定时器统一执行。 */
function enqueueDemote(job: DemoteJob): void {
  demoteQueue.push(job);
  if (demoteFlushTimer != null) return;
  demoteFlushTimer = window.setTimeout(flushDemotes, 0);
}

/** 距最近一次用户输入（wheel/touchmove/keydown）的毫秒数；从未有过输入
 *  为 Infinity。渲染泵静止门（scrollQuiet）与公式缓存预热的让路窗口
 *  （mathCachePrewarm）共用——输入时间戳单一来源，预热模块不得另挂监听。
 *  首次调用确保监听已挂（hookUserInputOnce 幂等）。 */
export function msSinceUserInput(): number {
  hookUserInputOnce();
  return performance.now() - lastUserInputAt;
}

/** R19：块框距离分类（读阶段，每条目一次 rect）。对 c-v 跳过态块内激活的
 *  probe 条目优先读所属顶层块框（跳过态内联 span 的 gBCR 可能为 0×0，但顶层
 *  块框坐标准确），返回 { cls, dist }：
 *   - cls=2：真实视口内（无论上滚/下滚均最高优先级，修复 probe 在 scrollDir=-1
 *     时被降为 band 的问题）；
 *   - cls=1：滚动方向前方预测带内（含 stepMargin 余量）；dist 越小越靠近视口；
 *   - cls=0：已离开视口与当前预测带（probe 条目自动清标回 rest，防陈旧条目
 *     占满 MAX_RECT_PROBES_PER_FRAME=256 饿死新进带条目）。 */
function classifyForPump(entry: PendingRender): { cls: 0 | 1 | 2; dist: number } {
  const vh = window.innerHeight;
  const target =
    entry.probe && entry.block && entry.block.isConnected ? entry.block : entry.el;
  const r = target.getBoundingClientRect();
  if (r.top < vh && r.bottom > 0) return { cls: 2, dist: 0 };
  if (scrollDir === 1) {
    const limit = vh + (entry.probe ? FORWARD_BAND_PX + stepMargin + 600 : FORWARD_BAND_PX);
    if (r.top >= vh && r.top < limit) return { cls: 1, dist: r.top - vh };
    return { cls: 0, dist: Infinity };
  }
  if (scrollDir === -1) {
    const limit = entry.probe ? UP_BAND_PX + stepMargin + 600 : UP_BAND_PX;
    if (r.bottom <= 0 && r.bottom > -limit) return { cls: 1, dist: -r.bottom };
    return { cls: 0, dist: Infinity };
  }
  if (entry.probe) {
    // 键盘滚动/初始无方向（scrollDir===0）：双侧近带保留在 band 组，不误清标
    const downLim = vh + FORWARD_BAND_PX + stepMargin + 600;
    const upLim = UP_BAND_PX + stepMargin + 600;
    if (r.top >= vh && r.top < downLim) return { cls: 1, dist: r.top - vh };
    if (r.bottom <= 0 && r.bottom > -upLim) return { cls: 1, dist: -r.bottom };
  }
  return { cls: 0, dist: Infinity };
}

/** 滚动中帧：视口内条目小额渲染（缓存命中直绘受单帧软上限），预算仍有
 *  富余时方向前方带内条目也顺带渲染（上滚按距视口顶由近及远排序，消除远块
 *  饿死近块导致的变现 nk=0 双跳），其余按方向优先级重排留队。读阶段与写阶段
 *  分离，避免逐条读写交替触发布局抖动。 */
function pumpScrollFrame(): void {
  pumpStats.scrollFrames++;
  const viewport: PendingRender[] = [];
  const bandItems: { entry: PendingRender; dist: number }[] = [];
  const rest: PendingRender[] = [];
  let probes = 0;
  for (const entry of pendingRenders) {
    if (!entry.el.isConnected) continue; // 已销毁残留：出队丢弃
    if ((entry.probe || entry.ioVisible()) && probes < MAX_RECT_PROBES_PER_FRAME) {
      probes++;
      const { cls, dist } = classifyForPump(entry);
      if (cls === 2) {
        viewport.push(entry);
        continue;
      }
      if (cls === 1) {
        bandItems.push({ entry, dist });
        continue;
      }
      // R19：已离带的陈旧 probe 条目清标，避免长期占用 probes 预算。
      if (entry.probe) entry.probe = false;
    }
    rest.push(entry);
  }
  // R19：方向带按距视口沿由近及远排序（尤其是上滚：dist 0..1200 即将进入
  // 渲染窗的块必须先于 dist 2400 远块渲染）。
  if (bandItems.length > 1) {
    bandItems.sort((a, b) => a.dist - b.dist);
  }
  const band: PendingRender[] = bandItems.map((x) => x.entry);
  const deferred: PendingRender[] = [];
  const t0 = performance.now();
  let hitPaints = 0;
  for (const entry of viewport) {
    if (entry.isCached()) {
      if (hitPaints >= SCROLL_HIT_PAINT_CAP) {
        pumpStats.deferred++;
        deferred.push(entry); // 命中但超软上限：回插队首，下一滚动帧再绘
        continue;
      }
      hitPaints++;
      entry.run(); // 命中：render 内 peek 直绘（<0.1ms，免时钟预算）
      continue;
    }
    if (performance.now() - t0 < SCROLL_RENDER_BUDGET_MS) entry.run();
    else {
      pumpStats.deferred++;
      deferred.push(entry); // 预算耗尽：回插队首（最紧迫），下一滚动帧再试
    }
  }
  // 方向前方带：视口内处理完后时钟仍有富余才动（同一 t0 时钟——富余是
  // band 专属补充预算，视口内 5ms 语义不变）。向下滚动：band 在视口下
  // 方，首渲高度变化只向下生长、不影响视口内容。向上滚动（R15 起放开，
  // 原 R4-①「留队走静止」与 R6 Fix-B「盒预留+命中才直绘」的保守门废除）：
  // 帧尾渲染批统一挂 mathpump-comp 同步补偿（见 pumpCompensate），上方带
  // 首渲位移 paint 前补齐；命中直绘（hitPaints 软上限），未命中在滚动帧
  // 预算内冷算——公式要在块进浏览器渲染窗变现之前渲染完（变现即终高，
  // 与 cvMemory 终态化 pin 对齐）。
  let bandIdx = 0;
  if (
    scrollDir === 1 &&
    band.length > 0 &&
    performance.now() - t0 < SCROLL_RENDER_BUDGET_MS
  ) {
    for (; bandIdx < band.length; bandIdx++) {
      const entry = band[bandIdx];
      if (entry.isCached()) {
        if (hitPaints >= SCROLL_HIT_PAINT_CAP) break; // 软上限打满：band 止步
        hitPaints++;
        entry.run();
        continue;
      }
      if (performance.now() - t0 < SCROLL_RENDER_BUDGET_MS) entry.run();
      else break; // 剩余预算耗尽
    }
  } else if (scrollDir === -1 && band.length > 0) {
    // R15：上滚带解除「盒预留+命中才直绘」的保守门——渲染批已挂同步补偿
    //（mathpump-comp，rAF 内 paint 前补齐），上方块首渲位移零帧可见；命中
    // 直绘（软上限），未命中在滚动帧预算内冷算。公式要在块进浏览器渲染窗
    //（≈1250px）变现**之前**渲染完——变现即终高，与 cvMemory 终态化 pin
    // 对齐（r15 归因 dh=±24 成族的根治位）。
    const remaining: PendingRender[] = [];
    for (const entry of band) {
      if (entry.isCached()) {
        if (hitPaints >= SCROLL_HIT_PAINT_CAP) {
          remaining.push(entry);
          continue;
        }
        hitPaints++;
        entry.run();
        continue;
      }
      if (performance.now() - t0 < SCROLL_RENDER_BUDGET_MS) {
        entry.run();
      } else {
        remaining.push(entry);
      }
    }
    band.length = 0;
    for (const e of remaining) band.push(e);
  }
  pumpStats.deferred += band.length - bandIdx;
  // 出队优先级：视口内未绘完 > 方向前方带剩余 > 其余（各组内保持原序稳定）。
  const next: PendingRender[] = [];
  for (const e of deferred) next.push(e);
  for (; bandIdx < band.length; bandIdx++) next.push(band[bandIdx]);
  for (const e of rest) next.push(e);
  pendingRenders.length = 0;
  for (const e of next) pendingRenders.push(e);
}

// ---- R15 渲染批同步补偿 -----------------------------------------------------
// r15 归因探针（perf/results/r15-attrib-*.json）实锤：上滚/静止补渲染落在
// 视口**上方**块里的行内公式首渲（±一行高 ≈24px，katex dh=±23-24 成族）
// 直接平移视口内容，anchor-comp 两帧确认迟到 = 「抖一下又弹回」。泵的每帧
// 渲染批在 rAF 内、paint 前完成——批前记哨兵（视口顶块 docTop）、批后差值
// 同帧补写 scrollTop（R7 Fix-B v3 / cvdeco-comp 同款纪律：render → flush →
// 补偿 → paint，零帧可见窗口）。恢复梯子在飞让位（梯子自有锚块精落地）。

/** 视口顶块哨兵（二分；孩子按文档序 rect 单调）。 */
function pumpAnchorDocTop(): { el: Element; docTop: number } | null {
  try {
    const host = document.querySelector<HTMLElement>(".mditor-editor-host");
    const pm = document.querySelector<HTMLElement>(".mditor-milkdown .ProseMirror");
    if (!host || !pm) return null;
    const hostTop = host.getBoundingClientRect().top;
    const kids = pm.children;
    let lo = 0;
    let hi = kids.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (kids[mid].getBoundingClientRect().bottom > hostTop) {
        found = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    if (found < 0) return null;
    const r = kids[found].getBoundingClientRect();
    if (r.height <= 0) return null;
    return { el: kids[found], docTop: r.top + host.scrollTop };
  } catch {
    return null;
  }
}

/** 渲染批补偿的哨兵瞬移防护线（px）：泵批是单帧渲染批，位移量级（若干行
 *  高 × 带内块数）远小于装饰段（cvMemory 侧 12000/8000 体系）；超过即视
 *  为哨兵失效/换块，弃补交 anchor-comp。 */
const PUMP_COMP_GUARD_PX = 4000;

/** 渲染批补偿：批后哨兵差值同帧补写（含共享期望值登记——warm/math 两泵
 *  的 scroll 驱动监听按值吞掉自写事件）。 */
function pumpCompensate(a0: { el: Element; docTop: number } | null): void {
  if (!a0) return;
  try {
    const host = document.querySelector<HTMLElement>(".mditor-editor-host");
    if (!host || host.dataset.smoothJump !== undefined) return;
    if (!a0.el.isConnected) return;
    const r = a0.el.getBoundingClientRect();
    if (r.height <= 0) return;
    const d = r.top + host.scrollTop - a0.docTop;
    if (Math.abs(d) < 1 || Math.abs(d) > PUMP_COMP_GUARD_PX) return; // 死区 / 哨兵瞬移防护
    const target = host.scrollTop + d;
    noteExpectedScrollWrite(target, d);
    noteScrollWrite("mathpump-comp");
    host.scrollTop += d;
    scrollCount("mathpump.comp");
  } catch {
    /* 补偿失败由 anchor-comp 兜底 */
  }
}

function schedulePump(): void {
  if (pumpScheduled) return;
  pumpScheduled = true;
  window.requestAnimationFrame(() => {
    pumpScheduled = false;
    if (!pendingRenders.length) return;
    // R21 观测补点：整帧（锚点读 → 分类探测 → 落绘/冷算 → 同步补偿）耗时。
    span("pump.frame", () => {
      const anchor0 = lazyEnabled ? pumpAnchorDocTop() : null;
      if (scrollQuiet(performance.now())) {
        // 静止：全量补渲染（原 R1b 行为；R17 fix-7：恢复覆盖窗内提速）。
        // 预算选择复用 t0（少一次 performance.now() 调用——逐调用递增时钟
        // 的契约测试按调用次数计费，多一次读数就多耗一份帧预算）。
        pumpStats.quietFrames++;
        const t0 = performance.now();
        const budget = pumpFrameBudget(t0, pumpRestoreUntil);
        while (pendingRenders.length && performance.now() - t0 < budget) {
          pendingRenders.shift()!.run();
        }
      } else {
        // 滚动中：视口内小额渲染 + 方向优先重排，不再空转等待静止窗口。
        pumpScrollFrame();
      }
      pumpCompensate(anchor0); // R15：渲染批位移同帧补齐（静止补渲染同样适用）
    });
    if (pendingRenders.length) schedulePump();
  });
}

function enqueueRender(entry: PendingRender): void {
  pendingRenders.push(entry);
  schedulePump();
}

/** R16 fix-2：恢复落位收尾后的「变现带优先」重排。落位是程序 scrollTop
 *  写入——无 wheel/touch 打点，泵的预测带（proactiveSweep）与方向态不会
 *  为新视口重建；静止补绘路径按入队序 FIFO 消费（10ms/帧），而落位时队列
 *  里排在前面的往往是开档视口（文档顶部）的条目——用户第一个滚动动作发
 *  生时，新视口变现带（浏览器渲染窗 ~1250px + 上向 1800px 渲染放开带）内
 *  的公式还没轮到渲染，块变现先于公式渲染 → 终态化 pin（=渲染态高）与
 *  变现时刻高度一行之差 ±24px 成族（r16-firstup 主臂 A 实锤：fix-1 消掉
 *  表格族后 P 族 -24×37 次成为主残余，全部集中在落位收尾后 ~135ms 内）。
 *
 *  fix-2b：只重排已在队列的条目不够——带内块的行内往往**从未被激活入
 *  队**（skip 块无 IO 回调、预测扫描靠 wheel 打点，落位两者皆无）。
 *  先按块框几何双向扫带（游标二分 + 线性推进，O(带内块数)）把未渲染
 *  行内经 activateFns("probe") 入队，再把带内 pending 重排到队首。
 *  gBCR 对 c-v:auto 未布局块是估算位置（偏差可达 ~2k px）——误入=提前
 *  渲染、漏出=维持原队列语义，幂等无害。 */
export function prioritizeRestoreBandMath(): void {
  span("sweep.restore", prioritizeRestoreBandMathImpl);
}

function prioritizeRestoreBandMathImpl(): void {
  try {
    if (!lazyEnabled) return;
    let hostBottom = window.innerHeight;
    // ① 双侧变现带激活扫描（块框几何，游标增量修正——proactiveSweep 同款）
    const st = getSweepState();
    if (st && st.blocks.length) {
      const hostRect = st.host.getBoundingClientRect();
      // 隐藏宿主守卫（审查 P1-2）：sv 模式 rich 面 display:none、gBCR 全 0，
      // 无守卫会把全文档块误判带内、激活全部未渲染公式（数十秒后台冷算）。
      if (hostRect.height === 0) return;
      // R17 fix-7：打开泵加速窗（900ms）。带内公式渲染完是「变现即终高」
      // 的另一半前提（pin 只能保住布局高度，公式后渲染照样 ±24 移位）；
      // 窗口由每次重扫续期（cvMemory 覆盖链逐帧调用）。放在隐藏守卫之后
      // ——sv 隐藏时不提速（无激活条目，提速无意义且语义干净）。
      pumpRestoreUntil = performance.now() + 900;
      hostBottom = hostRect.bottom;
      const lo = -UP_BAND_PX - 600;
      const hi = hostBottom + 600;
      while (
        st.cursor < st.blocks.length - 1 &&
        st.blocks[st.cursor].getBoundingClientRect().bottom < lo
      )
        st.cursor++;
      while (
        st.cursor > 0 &&
        st.blocks[st.cursor - 1].getBoundingClientRect().bottom >= lo
      )
        st.cursor--;
      // R19：按距视口距离由近及远收集再激活——此前升序遍历会把最远端
      // （dist ~2400px）排到队首、近视口待变现块（dist 0..1200px）排到队尾。
      const hostTop = hostRect.top;
      const bandBlocks: { b: HTMLElement; dist: number }[] = [];
      for (let i = st.cursor; i < st.blocks.length; i++) {
        const b = st.blocks[i];
        const r = b.getBoundingClientRect();
        if (r.top >= hi) break;
        if (r.bottom <= lo) continue;
        const dist =
          r.bottom < hostTop ? hostTop - r.bottom : r.top > hostBottom ? r.top - hostBottom : 0;
        bandBlocks.push({ b, dist });
      }
      if (bandBlocks.length > 1) bandBlocks.sort((a, b) => a.dist - b.dist);
      for (const { b } of bandBlocks) {
        for (const el of b.querySelectorAll<HTMLElement>(
          ".mditor-math-inline-lazy:not(.mditor-math-inline-ready)"
        )) {
          const fn = activateFns.get(el);
          if (fn && fn("probe", b)) pumpStats.restoreActivated++; // 口径单列（审查 P2-6）
        }
      }
    }
    // ② 带内 pending 重排到队首（按距视口距离升序——视口内与近上方块最先出队）。
    if (!pendingRenders.length) return;
    const bandLo = -UP_BAND_PX - 600;
    const bandHi = hostBottom + 600;
    const headItems: { e: PendingRender; dist: number }[] = [];
    const tail: PendingRender[] = [];
    for (const e of pendingRenders) {
      if (!e.el.isConnected) continue; // 已销毁残留：顺手出队（泵同语义）
      let inBand = false;
      let dist = Infinity;
      try {
        const target = e.block && e.block.isConnected ? e.block : e.el;
        const r = target.getBoundingClientRect();
        inBand = r.bottom > bandLo && r.top < bandHi;
        if (inBand) {
          dist = r.bottom < 0 ? -r.bottom : r.top > hostBottom ? r.top - hostBottom : 0;
        }
      } catch {
        /* 读失败保留原序 */
      }
      if (inBand) headItems.push({ e, dist });
      else tail.push(e);
    }
    if (!headItems.length) {
      if (tail.length !== pendingRenders.length) {
        pendingRenders.length = 0;
        pendingRenders.push(...tail);
      }
      return;
    }
    if (headItems.length > 1) headItems.sort((a, b) => a.dist - b.dist);
    pumpStats.restorePrioritized += headItems.length;
    pendingRenders.length = 0;
    for (const h of headItems) pendingRenders.push(h.e);
    for (const t of tail) pendingRenders.push(t);
    schedulePump();
  } catch {
    /* never throw */
  }
}

// ---- R10 Fix-A：预测式主动预渲染（症状 S 根因 S-g 的对冲路径）------------
//
// 机制背景（perf/results/r10-phase4-attribution.md S-g，E-mech slow/E1 定罪）：
// cv 档 content-visibility:auto 跳过视口外块的布局，IntersectionObserver 交叉
// 计算对无布局几何的目标不报进带（与 rootMargin 无关——io1600 原型 S1 一字
// 不差），直到块进入浏览器预渲染窗（实测 ≈视口外 0~400px）被布局，IO 下一
// 帧才派发回调——换装因此系统性落在视口内（底部三桶 99.8%），120ms 过渡
// 放大为可见闪刷。
//
// 对冲思路：不依赖"IO 发现元素进带"，改为滚动输入驱动的**预测式扫描**——
// 每次 wheel/touch 打点在下一 rAF 用块框几何（c-v:auto 块框位置随滚动即时
// 平移，读取不强制子树布局）增量游标定位预测带（滚动方向前方
// FORWARD_BAND_PX），对带内块中未渲染的行内直接 activate 入队。入队后仍由
// 泵按既有规则消费（下滚带内=富余预算渲染；上滚带内=盒预留+命中才直绘的
// R6 Fix-B 安全语义原样保持），IO 回调保留为兜底（先到者幂等）。渲染管线/
// 预算/上限/完整性零改动——只把"发现时机"从浏览器变现帧提前到滚动输入帧。

/** 预测带内未渲染行内的激活句柄（nodeview 闭包 -> 模块可达；元素销毁随
 *  WeakMap 自动回收）。返回是否产生新入队/直绘（幂等：已渲染/已排队返回 false）。
 *  R19 新增 "cached-now" 模式：专供 cvMemory 对 c-v 跳过态块内已命中 katexCache
 *  的公式零布局开销直绘（不触发 KaTeX 冷算、不写布局、状态与 IO/demote 一致）。 */
const activateFns = new WeakMap<
  HTMLElement,
  (mode?: "probe" | "now" | "cached-now", block?: Element | null) => boolean
>();

/** R19：对单个顶层块（通常处于 c-v:auto 跳过态、cvMemory 克隆量测刚刚填充完
 *  katexCache）内所有未渲染且已命中缓存的行内公式立即落绘真身 HTML。
 *  跳过态子树内修改 DOM 零布局开销、零视口位移，保证块进入渲染窗变现时公式
 *  已处于 ready 终态（消灭变现 nk=0 源码态双跳）。返回实际预绘条数。 */
export function paintCachedMathInBlock(blockEl: Element): number {
  try {
    if (!lazyEnabled) return 0;
    let painted = 0;
    for (const el of blockEl.querySelectorAll<HTMLElement>(
      ".mditor-math-inline-lazy:not(.mditor-math-inline-ready)"
    )) {
      const fn = activateFns.get(el);
      if (fn && fn("cached-now", blockEl)) {
        painted++;
        pumpStats.skippedPrePainted++;
      }
    }
    return painted;
  } catch {
    return 0;
  }
}

interface SweepState {
  host: HTMLElement;
  pm: Element;
  blocks: HTMLElement[];
  /** 游标：预测带顶沿所在块的下标（gBCR 增量修正，步进式移动）。 */
  cursor: number;
  /** 下滚已激活前沿的块下标（增量 querySelector 只做新进带块）。 */
  aheadIdx: number;
}

let sweepState: SweepState | null = null;
let sweepScheduled = false;

function getSweepState(): SweepState | null {
  if (sweepState && sweepState.host.isConnected) {
    if (sweepState.pm.childElementCount !== sweepState.blocks.length) {
      sweepState.blocks = [...(sweepState.pm.children as HTMLCollectionOf<HTMLElement>)];
    }
    return sweepState;
  }
  const host = document.querySelector<HTMLElement>(".mditor-editor-host");
  const pm = host?.querySelector(".ProseMirror") ?? null;
  if (!host || !pm) return null;
  sweepState = {
    host,
    pm,
    blocks: [...(pm.children as HTMLCollectionOf<HTMLElement>)],
    cursor: 0,
    aheadIdx: -1,
  };
  return sweepState;
}

/** 仅供测试：重置预测扫描共享态。 */
export function __resetProactiveSweepForTest(): void {
  sweepState = null;
  sweepScheduled = false;
}/** 预测式扫描：激活滚动方向前方预测带（视口沿 + FORWARD_BAND_PX）内块中
 *  未渲染的行内（幂等：IO 先到则 queued/rendered 门跳过）。返回激活条数。
 *  块框 gBCR 随滚动即时平移（c-v:auto 只跳过内容布局，块框位置/估算高一直
 *  有效），游标增量修正使每次扫描 O(步进块数 + 新进带块数)，与文档规模无关。 */
export function proactiveSweep(): number {
  return span("sweep.proactive", proactiveSweepImpl);
}

function proactiveSweepImpl(): number {
  const st = getSweepState();
  if (!st || st.blocks.length === 0) return 0;
  pumpStats.proactiveSweeps++;
  const hostRect = st.host.getBoundingClientRect();
  // 预测带：滚动方向前方（下滚=视口底以下；上滚=视口顶以上）。方向未知
  //（键盘滚动）按向下处理（多数翻页向下；幂等安全）。
  const up = scrollDir === -1;
  const bandNear = up ? hostRect.top + 40 : hostRect.bottom - 40;
  // 带前沿按最近步进自适应外扩（快滚步进可一步穿越基础带——提前一步入队，
  // 泵的 classifyEntry 仍在既有几何带内择机渲染，语义不变）。R15：上向带
  // 扩到 UP_BAND_PX（渲染窗外）——公式须在块变现前渲染完（变现即终高）。
  const bandFar = up
    ? hostRect.top - UP_BAND_PX - stepMargin
    : hostRect.bottom + FORWARD_BAND_PX + stepMargin;
  const lo = Math.min(bandNear, bandFar), hi = Math.max(bandNear, bandFar);
  // 游标修正：带近沿附近的块（步进式，通常每扫描 ≤2~3 步）
  while (
    st.cursor < st.blocks.length - 1 &&
    st.blocks[st.cursor].getBoundingClientRect().bottom < lo
  )
    st.cursor++;
  while (
    st.cursor > 0 &&
    st.blocks[st.cursor - 1].getBoundingClientRect().bottom >= lo
  )
    st.cursor--;
  let activated = 0;
  if (up) {
    // R19：上滚预测带由近及远（从最靠近视口顶的块向远端降序激活），确保
    // dist 0..1200 即将进入渲染窗的块排在队首，不被 dist 2600 远块饿死。
    const hits: HTMLElement[] = [];
    for (let i = st.cursor; i < st.blocks.length; i++) {
      const b = st.blocks[i];
      const r = b.getBoundingClientRect();
      if (r.top > hi) break;
      if (r.bottom <= lo) continue;
      hits.push(b);
    }
    for (let j = hits.length - 1; j >= 0; j--) {
      const b = hits[j];
      for (const el of b.querySelectorAll<HTMLElement>(
        ".mditor-math-inline-lazy:not(.mditor-math-inline-ready)"
      )) {
        const fn = activateFns.get(el);
        if (fn && fn("probe", b)) {
          activated++;
          pumpStats.proactiveActivated++;
        }
      }
    }
  } else {
    for (let i = st.cursor; i < st.blocks.length; i++) {
      const b = st.blocks[i];
      const r = b.getBoundingClientRect();
      if (r.top > hi) break;
      if (r.bottom <= lo) continue;
      if (i <= st.aheadIdx) continue; // 下滚已处理过的新前沿游标
      for (const el of b.querySelectorAll<HTMLElement>(
        ".mditor-math-inline-lazy:not(.mditor-math-inline-ready)"
      )) {
        const fn = activateFns.get(el);
        if (fn && fn("probe", b)) {
          activated++;
          pumpStats.proactiveActivated++;
        }
      }
      if (i > st.aheadIdx) st.aheadIdx = i;
    }
  }
  return activated;
}

/** 滚动输入驱动的扫描排程（rAF 合并；静止门内不扫——静止补绘路径已全量。
 *  R13 force：scroll 事件驱动例外——滚动条拖拽/程序化滚动没有 wheel/touch
 *  打点，scroll 事件本身就是"位置在变"的凭据，静止门对它放行；泵侧消费
 *  纪律不变（IO 入队 + 预测激活的条目按静止/滚动各自的帧预算渲染）。 */
function scheduleProactiveSweep(force = false): void {
  if (sweepScheduled) return;
  sweepScheduled = true;
  window.requestAnimationFrame(() => {
    sweepScheduled = false;
    if (!force && scrollQuiet(performance.now())) return;
    proactiveSweep();
  });
}

/** R10 Fix-A'：wheel/touch 事件同步微扫（滚动应用前的"旧位置"视角）。
 *  快滚单步（如 1200px）可一步穿越整个预测带——事后扫描（rAF，新位置视角）
 *  原理上无法覆盖"本步将跳入视口"的条目（实测 revisit-down/开档快滚的残余
 *  事件全在 wheel 后首帧同刻爆发、十桶均匀分布即此指纹）。同步微扫在滚动
 *  位移发生**前**把 jump 组（视口沿 ~ 沿+stepPx）换装完成：位移后用户看到
 *  的一步已是真身。同步渲染只做缓存命中直绘（innerHTML <0.5ms/条）且限
 *  JUMP_SYNC_CAP 条/事件（输入延迟保护），未命中/超限降级入队走泵帧预算；
 *  上滚方向同步渲染仅限盒预留+缓存命中（wheel 回调内没有渲染批补偿包裹，
 *  只做零高度变化渲染；泵内路径已由 R15 mathpump-comp 放开），fresh 条目
 *  留泵/静止补绘。band 组（stepPx ~ stepPx+band）照常
 *  入队（泵在新位置帧渲染，仍在视口外）。 */
const JUMP_SYNC_CAP = 48;

function proactiveSweepSync(stepPx: number): void {
  // R21 观测补点：wheel/scroll 监听内的同步微扫耗时（输入延迟的直接来源）。
  span("sweep.sync", () => proactiveSweepSyncImpl(stepPx));
}

function proactiveSweepSyncImpl(stepPx: number): void {
  if (stepPx <= 0) return;
  const st = getSweepState();
  if (!st || st.blocks.length === 0) return;
  pumpStats.proactiveSweeps++;
  const hostRect = st.host.getBoundingClientRect();
  const up = scrollDir === -1;
  const edge = up ? hostRect.top : hostRect.bottom;
  // jump 组判定带宽加倍：c-v:auto 未布局块的 gBCR 是估算位置（与 IO 交叉
  // 滞后同源），估算偏差可达一个步进——双倍余量让"真实位置将跳入视口"的
  // 元素在估算视角下仍落进 jump 组（CAP 上限内，多同步的部分只是更早的
  // 带内直绘，无额外风险）。**双侧对称**：反方向遗留带（刚滚过、已被
  // demote 的元素在视口反侧 0~2000px）回访第一步即跳入视口——revisit 场
  // 景 S2 残余实测此带深达一步以上，反方向同样按 jumpSpan 覆盖（对称扫描，
  // 幂等成本）。
  // R19：同步微扫收窄至真正可能一步跳入视口的 jumpSpan（edge ± stepPx*2），
  // 宽带（UP_BAND_PX / FORWARD_BAND_PX）全部交下一帧 rAF 的 proactiveSweep
  // 处理——避免每次 wheel 事件内同步遍历 50-80 块执行 gBCR + querySelectorAll，
  // 显著降低输入延迟，同时完整保留 R10 Fix-A' 跳落点同步直绘契约。
  const jumpSpan = stepPx * 2;
  const lo = edge - jumpSpan;
  const hi = edge + jumpSpan;
  // 两遍法：第一遍纯读（游标修正 + 定位收集，批内共享一次布局），第二遍
  // 统一激活（写）——读写交替会让每次写后的下一次 gBCR 重新强制布局。
  while (
    st.cursor < st.blocks.length - 1 &&
    st.blocks[st.cursor].getBoundingClientRect().bottom < lo
  )
    st.cursor++;
  while (
    st.cursor > 0 &&
    st.blocks[st.cursor - 1].getBoundingClientRect().bottom >= lo
  )
    st.cursor--;
  const hits: { el: HTMLElement; block: HTMLElement }[] = [];
  for (let i = st.cursor; i < st.blocks.length; i++) {
    const b = st.blocks[i];
    const r = b.getBoundingClientRect();
    if (r.top > hi) break;
    if (r.bottom <= lo) continue;
    for (const el of b.querySelectorAll<HTMLElement>(
      ".mditor-math-inline-lazy:not(.mditor-math-inline-ready)"
    )) {
      hits.push({ el, block: b });
    }
    if (!up && i > st.aheadIdx) st.aheadIdx = i;
  }
  let syncN = 0;
  for (const hit of hits) {
    const fn = activateFns.get(hit.el);
    if (!fn) continue;
    if (syncN < JUMP_SYNC_CAP) {
      if (fn("now", hit.block)) {
        syncN++;
        pumpStats.proactiveActivated++;
      }
    } else if (fn("probe", hit.block)) {
      pumpStats.proactiveActivated++;
    }
  }
}

/** 渲染态盒尺寸（border-box 宽高，R7 Fix-A 锁盒占位用）。 */
interface InlineBox {
  w: number;
  h: number;
}

/** demote 前记录的渲染态盒尺寸（border-box）：锁盒占位复刻渲染态的行内
 * 布局角色（原子 inline 盒，同宽同高，bottom 对齐），消除占位（源码文本
 * 宽）↔ 真身（KaTeX 宽）切换的**折行变化**——minHeight 只能撑高，锁不住
 * 水平宽度，demote 潮批量降级时段落重新折行会推移视口内容（R7 D-e 定罪，
 * r7-phase2-drift-down-slow：21 位移帧 4 次 anchor-comp 补偿）。 */
const renderedBoxes = new WeakMap<HTMLElement, InlineBox>();

/** R5 Fix-B（R7 Fix-A 升级为盒尺寸）：内容寻址的渲染态盒尺寸（公式源码 →
 * {w,h}，会话级）。WeakMap 键是 DOM 元素——切标签/整批替换后元素全部重建、
 * 逐元素记忆清零，占位回落即折行跳动。行内公式盒尺寸按内容基本稳定（单行
 * 为主），会话表让已知公式的占位跨重建保持渲染态盒布局。容量与 katexCache
 * 同量级；超限淘汰最旧一半（Map 插入序近似 LRU，同 cvMemory 惯例）。只在
 * demote（本就要量 rect）顺带记录，渲染热路径零新增布局读。 */
const INLINE_BOX_CAP = 8192;
const inlineBoxes = new Map<string, InlineBox>();

export function noteInlineBox(src: string, w: number, h: number): void {
  if (!src || !(w > 0) || !(h > 0)) return;
  if (!inlineBoxes.has(src) && inlineBoxes.size >= INLINE_BOX_CAP) {
    const drop = inlineBoxes.size - (INLINE_BOX_CAP >> 1);
    let i = 0;
    for (const k of inlineBoxes.keys()) {
      if (i++ >= drop) break;
      inlineBoxes.delete(k);
    }
  }
  inlineBoxes.set(src, { w, h });
}

export function inlineBoxFor(src: string): InlineBox | undefined {
  return inlineBoxes.get(src);
}

/** 测试常量出口。 */
export const INLINE_BOX_CAP_FOR_TEST = INLINE_BOX_CAP;

/** 测试钩子。 */
export function clearInlineBoxes(): void {
  inlineBoxes.clear();
}

function createLazyInlineMathView(node: PMNode): LazyMathView {
  const dom = document.createElement("span");
  dom.dataset.type = "math_inline";
  dom.dataset.value = String(node.attrs.value ?? "");
  dom.className = "mditor-math-inline-lazy";

  let current = node.attrs.value as string;
  let rendered = false;
  let queued = false;
  /** 当前在队列中的活条目（jump 组插队消费用）。 */
  let liveEntry: PendingRender | null = null;
  let demoteTimer: number | null = null;
  /** 当前是否在 IO 余量带（800px）内：滚动帧只探测带内条目（见
   *  PendingRender.ioVisible）。 */
  let ioVisible = false;

  /** 清锁盒内联样式（占位 → 真身切换时恢复默认行内布局）。 */
  const clearLockbox = () => {
    dom.style.width = "";
    dom.style.height = "";
    dom.style.minHeight = "";
    dom.style.maxWidth = "";
    dom.style.overflow = "";
    dom.style.verticalAlign = "";
  };

  const paintPlaceholder = () => {
    dom.classList.remove("mditor-math-inline-ready");
    dom.textContent = current;
    clearLockbox();
    // 有渲染态盒记忆则锁盒复刻真身布局（R7 Fix-A）：inline-block 原子盒，
    // 同宽同高 + vertical-align:bottom 对齐——折行与行框计算均与真身一致
    //（原型 r7-phase5-proto-lockbox-C：32/32 样本段落块高零差）。源码文本
    // 保留在 DOM 内（查找/选区语义不变），视觉上被 overflow:hidden 裁剪
    // ——锁盒态只存在于 IO 带外（demote 条件），滚回带内即重渲染真身。
    // max-width 显式放开：基础规则的 max-width:100% 会把长公式盒钳到行宽，
    // 折行随之改变。无记忆时保持源码文本占位（首次渲染前无从预知真身盒）。
    const box = renderedBoxes.get(dom) ?? inlineBoxFor(current);
    if (box && box.w > 0 && box.h > 0) {
      dom.style.width = `${box.w}px`;
      dom.style.height = `${box.h}px`;
      dom.style.maxWidth = "none";
      dom.style.overflow = "hidden";
      dom.style.verticalAlign = "bottom";
    }
  };

  /** 落绘真身 HTML：清占位文本与锁盒样式，写 innerHTML，维护 ready 类名。
   *  缓存命中路径的全部 DOM 成本集中在此（katexCache 直复用 HTML 字符串）。 */
  const applyRenderedHtml = (html: string): void => {
    dom.textContent = "";
    clearLockbox();
    dom.innerHTML = html;
    dom.classList.add("mditor-math-inline-ready");
  };

  const render = () => {
    queued = false;
    if (rendered) return;
    rendered = true;
    if (demoteTimer != null) {
      window.clearTimeout(demoteTimer);
      demoteTimer = null;
    }
    const cached = peekCached(current, false);
    if (cached !== undefined) {
      pumpStats.hitPaints++;
      pumpStats.rendered++;
      applyRenderedHtml(cached);
      return;
    }
    try {
      applyRenderedHtml(renderToStringCached(current, false));
      pumpStats.coldRenders++;
      pumpStats.rendered++;
    } catch {
      pumpStats.renderFailed++;
      /* 渲染失败退回源码占位（与 toDOM throwOnError 同语义）。ready 类
       * 的维护全部在 applyRenderedHtml/paintPlaceholder 内——此处不得
       * 再无条件补加，否则失败占位会带 ready 样式。 */
      paintPlaceholder();
      rendered = false;
    }
  };

  /** R21：降级拆成「量」（读阶段）与「落」（写阶段），由共享队列合批执行（见
   *  flushDemotes）。两段之间不改 rendered 状态：量后回带/被改写/销毁则不落。 */
  let demoteBox: InlineBox | null = null;
  let demoteSrc = "";
  let disposed = false;

  const demoteMeasure = (): void => {
    if (disposed || !rendered) return;
    // R6 Fix-A 双保险：仍在 IO 余量带内不降级——demote 顺延链可能在元素
    // 回带后才到期，带内（尤其视口内）降级会让 IO 因状态无变化不再回调、
    // 无人再入队，形成永久源码占位（漏渲染，M-d'）。
    if (ioVisible) return;
    // 降级前记录渲染态盒尺寸：锁盒复刻真身行内布局（宽+高），回滚重渲染
    // 前折行/行框零变化（R7 Fix-A；此前只记高度的 minHeight 预留锁不住
    // 水平宽度，demote 潮批量折行位移是停滚自漂移的主源）。
    const r = dom.getBoundingClientRect();
    demoteBox = { w: r.width, h: r.height };
    demoteSrc = current;
  };

  const demoteApply = (): void => {
    const box = demoteBox;
    demoteBox = null;
    if (disposed || !box || !rendered) return;
    if (ioVisible) return; // 量后回带（R6 Fix-A 双保险）
    if (demoteSrc !== current) return; // 量后公式被改写（update 已重置状态）
    rendered = false;
    renderedBoxes.set(dom, box);
    noteInlineBox(demoteSrc, box.w, box.h);
    paintPlaceholder();
    // R6 Fix-C：降级后校准 IO 状态记录。unobserve+observe 重置观察，下一次
    // 交叉计算必按元素当前真实位置派发一次回调——兜底 IO 状态记录与实际
    // 位置失同步（快速长滚中带内↔带外跳变合并）导致的「带内占位永不入
    // 队」：1MB 档遍历残余 2 条（超限/密度档 Fix-A 后已零）即此形态。demote
    // 是占位态的起点，起点处校准一次即够；若当前带内会立即重新入队渲染。
    try {
      sharedIO?.unobserve(dom);
      sharedIO?.observe(dom);
    } catch {
      /* IO 异常不阻断降级（占位已落） */
    }
  };

  const queueDemote = (): void => enqueueDemote({ measure: demoteMeasure, apply: demoteApply });

  /** 进带激活（IO 回调与 R10 Fix-A 预测扫描共用；幂等，返回是否新入队）。
   *  mode="now"：同步直绘——仅缓存命中且满足上滚零高度变化安全条件（盒
   *  预留，R6 Fix-B 同语义），否则降级入队走泵帧预算。已入队未渲染的条目
   *  （早前 probe 激活、泵帧因几何带外归 rest）在 jump 组命中时插队消费：
   *  从队列摘除立即 run——等价泵帧 cls=2 直绘路径，避免"入队早、渲染晚于
   *  步进瞬跳"的窗口（快滚真闪残余的来源）。 */
  const activate = (
    mode?: "probe" | "now" | "cached-now",
    block?: Element | null
  ): boolean => {
    if (rendered) return false;
    // R19 "cached-now"：专供 cvMemory 跳过态块内预绘——仅当 katexCache 已命中
    // 时直接落绘（零 KaTeX 计算；跳过态块内修改 DOM 零布局开销），若已在队列
    // 中则一并摘除，保持 rendered/queued 状态一致。
    if (mode === "cached-now") {
      if (peekCached(current, false) === undefined) return false;
      if (queued && liveEntry) {
        const idx = pendingRenders.indexOf(liveEntry);
        if (idx >= 0) pendingRenders.splice(idx, 1);
        queued = false;
        liveEntry = null;
      }
      render();
      return rendered;
    }
    const syncOk = (): boolean =>
      !!peekCached(current, false) &&
      (scrollDir !== -1 ||
        renderedBoxes.has(dom) ||
        inlineBoxFor(current) !== undefined);
    if (queued && liveEntry) {
      if (block && !liveEntry.block) liveEntry.block = block;
      if (mode === "now" && syncOk()) {
        const idx = pendingRenders.indexOf(liveEntry);
        if (idx >= 0) pendingRenders.splice(idx, 1);
        liveEntry.run();
        return true;
      }
      return false;
    }
    queued = true;
    pumpStats.enqueued++;
    const entry: PendingRender = {
      el: dom,
      enqueuedAt: performance.now(),
      ioVisible: () => ioVisible,
      isCached: () => peekCached(current, false) !== undefined,
      probe: mode != null,
      block: block ?? null,
      run: () => {
        queued = false;
        liveEntry = null;
        if (!dom.isConnected) {
          pumpStats.dropped++;
          return; // 已销毁：静默丢弃
        }
        render();
      },
    };
    liveEntry = entry;
    if (mode === "now" && syncOk()) {
      pumpStats.syncNow++;
      entry.run();
      return true;
    }
    if (mode === "now") pumpStats.syncDefer++;
    enqueueRender(entry);
    return true;
  };
  activateFns.set(dom, activate);

  callbacks.set(dom, (visible) => {
    ioVisible = visible;
    if (visible) {
      pumpStats.ioEnter++;
      pumpStats.lastIoEnterAt = performance.now();
    } else {
      pumpStats.ioLeave++;
    }
    if (visible) {
      // R6 Fix-A：回带撤销挂起的降级意图。demote 顺延链（滚动不静止则
      // 嵌套重排）可在元素回带后才到期，把带内/视口内元素降回占位；而
      // IO 因可见性状态无变化不再回调、rendered=false 后无人再入队——
      // 永久源码占位。回带即取消降级（微滚验证定罪：±900px 扰动后残留
      // 归零，IO 入队路径存活）。
      if (demoteTimer != null) {
        window.clearTimeout(demoteTimer);
        demoteTimer = null;
      }
      activate();
    } else if (rendered) {
      // 远离：延迟降级（快速滚动往返不抖动）。降级改变块高会触发回流
      // （无 cv 档是全文档级），滚动进行中不执行，静止后再降。
      if (demoteTimer != null) window.clearTimeout(demoteTimer);
      demoteTimer = window.setTimeout(() => {
        demoteTimer = null;
        if (!scrollQuiet(performance.now())) {
          demoteTimer = window.setTimeout(() => {
            demoteTimer = null;
            queueDemote(); // R21：进共享队列合批执行
          }, DEMOTE_DELAY);
          return;
        }
        queueDemote(); // R21：进共享队列合批执行
      }, DEMOTE_DELAY);
    }
  });
  hookUserInputOnce();
  getIO().observe(dom);

  // 挂载时即不可见（视口外）→ 占位即可，IO 回调稍后接管。
  paintPlaceholder();

  return {
    dom,
    update(n) {
      if (n.type.name !== "math_inline") return false;
      const next = String(n.attrs.value ?? "");
      if (next === current) return true;
      current = next;
      dom.dataset.value = next;
      rendered = false;
      paintPlaceholder();
      // 值变化后若在视口内，下一帧重渲染（IO 不会重复回调同状态）。
      // 编辑路径单公式，直接 rAF 渲染（不过滚动静止门）。
      const r = dom.getBoundingClientRect();
      void r;
      window.requestAnimationFrame(() => render());
      return true;
    },
    selectNode() {
      render(); // 交互选中：立即渲染真身（同步，绕过泵）
      dom.classList.add("PROSE-selected");
    },
    deselectNode() {
      dom.classList.remove("PROSE-selected");
    },
    ignoreMutation() {
      return true;
    },
    destroy() {
      disposed = true; // R21：共享队列里尚未执行的降级作废
      if (demoteTimer != null) window.clearTimeout(demoteTimer);
      sharedIO?.unobserve(dom);
      callbacks.delete(dom);
      // 队列中的残留条目由 run() 的 isConnected 检查静默丢弃
    },
  };
}

export const lazyInlineMathKey = new PluginKey("mditor-lazy-inline-math");

/** nodeViews 工厂（仅 lazyEnabled 时懒化，否则返回 undefined 走 toDOM）。 */
function nodeViewsFor() {
  return {
    math_inline: (node: PMNode, view: EditorView, getPos: () => number | undefined) => {
      void view;
      void getPos;
      if (!lazyEnabled) return undefined;
      try {
        return createLazyInlineMathView(node);
      } catch {
        return undefined; // 任何失败回退 toDOM（crepe 原渲染）
      }
    },
  };
}

/** 工厂导出（$prose 包装，useMilkdown 无条件注册；开关由体量决定）。 */
export function lazyInlineMathPlugin(): Plugin {
  return new Plugin({
    key: lazyInlineMathKey,
    props: {
      nodeViews: nodeViewsFor() as never,
    },
  });
}

export const lazyInlineMath = $prose(() => lazyInlineMathPlugin());

/** useMilkdown 在建实例/载入时按体量+视口档调用。
 *
 * v2 门控（G6 回归修复）：仅 cv 档（content-visibility）懒渲染。默认档无
 * content-visibility，每次懒渲染的块高变化都是全文档级回流——scroll-abab
 * 1MB 副本实测默认档滚动 p50 4.2→41.7ms；默认档恢复急切渲染后打开 12.4s
 * 仍在 G1 ≤18s 门内。减配档（bigDocMode）本就关闭 Latex 特性，无
 * math_inline，门控值对其无实际影响。 */
export function setLazyMathBySize(content: string | null | undefined): void {
  setLazyInlineMathEnabled(isBigDocCv(content));
}
