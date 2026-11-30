// R21 观测补点：滚动期各子系统的每帧主线程耗时（纯观测，不改任何调度行为）。
//
// 背景：R14–R20 的探针只量「位移」（跳动/弹回），没有量「帧节奏」。cvMemory
// 带内预取、行内公式泵、代码块预挂载是三套各自计预算（6 / 5 / 8ms）、各自
// 读写交替的 rAF 子系统，外加两套不让路的 idle 轮询与三套 requestIdleCallback
// 预热——每帧主线程到底被谁占了多少，从未被同窗测过。本模块提供一个零依赖
// 的轻量计时器：
//   * `span(name, fn)` 包住一段同步工作，把耗时累加进「当前帧桶」；
//   * 帧桶的边界由本模块自己的 rAF 回调划分（回调首行先续订自己 → 恒为一帧
//     内第一个 rAF 回调，与 scrollDebug.tick 同款手法）——rAF 之外的调用
//     （wheel/scroll 监听、微任务、IO/定时器回调）记进当时打开的那一桶；
//   * `window.__frameTraceCfg = { on: true }` 打开；默认关。关闭时 `span` 只有
//     一次属性读 + 分支，**不读时钟**（多处契约测试用按调用次数计费的假时钟，
//     多一次 performance.now() 就会改变预算判定）；
//   * `window.__frameTraceStats()` 取快照，`window.__frameTraceReset()` 清零。
// 纪律：只包同步调用；fn 抛错原样上抛（try/finally，不吞异常）；自身不读布局。

export interface FrameTracePhaseTotal {
  /** 累计调用次数。 */
  n: number;
  /** 累计耗时（ms）。 */
  ms: number;
  /** 单次耗时峰值（ms）。 */
  max: number;
}

export interface FrameTraceSnapshot {
  on: boolean;
  /** 相位名表：frames 每行的下标与之对应。 */
  phases: string[];
  /** [桶起始时刻 performance.now(), 各相位耗时 ms（与 phases 同序）]。 */
  frames: Array<[number, number[]]>;
  totals: Record<string, FrameTracePhaseTotal>;
}

type Bucket = Record<string, number>;

const MAX_FRAMES = 30000;

let raf: number | null = null;
let bucket: Bucket = {};
let bucketT = 0;
const frames: { t: number; p: Bucket }[] = [];
const totals: Record<string, FrameTracePhaseTotal> = {};

function cfgOn(): boolean {
  try {
    return (
      (window as unknown as { __frameTraceCfg?: { on?: boolean } }).__frameTraceCfg?.on === true
    );
  } catch {
    return false;
  }
}

/** 观测是否打开（调用方据此决定要不要额外读时钟）。 */
export function frameTraceOn(): boolean {
  return cfgOn();
}

function closeBucket(t: number): void {
  if (bucketT > 0) {
    let any = false;
    for (const k in bucket) {
      if (bucket[k] > 0) {
        any = true;
        break;
      }
    }
    if (any) {
      frames.push({ t: bucketT, p: bucket });
      if (frames.length > MAX_FRAMES) frames.shift();
    }
  }
  bucket = {};
  bucketT = t;
}

function tick(t: number): void {
  if (!cfgOn()) {
    raf = null;
    return;
  }
  raf = window.requestAnimationFrame(tick); // 先续订：保持每帧第一个 rAF 回调
  closeBucket(t);
}

function ensureRunning(): void {
  if (raf != null) return;
  if (!(bucketT > 0)) bucketT = performance.now();
  raf = window.requestAnimationFrame(tick);
}

/** 直接记一笔耗时（调用方自己持有时钟读数的场合）。 */
export function frameTraceAdd(name: string, ms: number): void {
  if (!(ms >= 0)) return;
  bucket[name] = (bucket[name] ?? 0) + ms;
  const tot = totals[name] ?? (totals[name] = { n: 0, ms: 0, max: 0 });
  tot.n++;
  tot.ms += ms;
  if (ms > tot.max) tot.max = ms;
}

/** 计时包住一段同步工作。观测关闭时零开销直通（不读时钟、不起 rAF）。 */
export function span<T>(name: string, fn: () => T): T {
  if (!cfgOn()) return fn();
  ensureRunning();
  const t0 = performance.now();
  try {
    return fn();
  } finally {
    frameTraceAdd(name, performance.now() - t0);
  }
}

/** 快照：相位名表 + 逐帧耗时行 + 累计。 */
export function frameTraceStats(): FrameTraceSnapshot {
  const names = Object.keys(totals);
  for (const k in bucket) {
    if (!(k in totals)) names.push(k);
  }
  const idx = new Map(names.map((n, i) => [n, i] as const));
  const rows: Array<[number, number[]]> = frames.map((f) => {
    const row: number[] = new Array(names.length).fill(0);
    for (const k in f.p) {
      const i = idx.get(k);
      if (i !== undefined) row[i] = Math.round(f.p[k] * 100) / 100;
    }
    return [Math.round(f.t * 100) / 100, row];
  });
  const totalsCopy: Record<string, FrameTracePhaseTotal> = {};
  for (const k in totals) totalsCopy[k] = { ...totals[k] };
  return { on: cfgOn(), phases: names, frames: rows, totals: totalsCopy };
}

/** 清零（探针每段采集前调用）。 */
export function frameTraceReset(): void {
  frames.length = 0;
  for (const k in totals) delete totals[k];
  bucket = {};
  bucketT = 0;
}

/** 控制台出口：window.__frameTraceStats / __frameTraceReset（main.tsx 注册）。 */
export function attachFrameTraceGlobal(): void {
  try {
    const w = window as unknown as Record<string, unknown>;
    w.__frameTraceStats = frameTraceStats;
    w.__frameTraceReset = frameTraceReset;
  } catch {
    /* never throw */
  }
}
