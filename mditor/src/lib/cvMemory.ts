// 内容寻址的 content-visibility 高度记忆（大文档「页面自己动」根修）。
//
// 根因（2026-08-22 浏览器复现实锤，r2.phaseA/B 证据链）：big 模式对
// ProseMirror 顶层块启用 content-visibility:auto + contain-intrinsic-size:
// auto 3em（global.css）。Chromium 对离开视口相关区的块会驱逐 last
// remembered size —— 同一 DOM 元素在「3em 占位 ↔ 真实高度」间往返：
//   * 滚动经过：块身后塌缩 -64px（H2 112→48）、图片变现 +472px —— 用户所
//     见 ±N 成对震荡（92 次）的全部来源；PM 顶层块零替换（pm.childlist=0，
//     H1 无罪），stamp/图片属性循环都不是触发源；
//   * 大纲平滑跳转：沿路成批变现（单次 123 个 layout:height），文档总高
//     在飞行中涨 15k+ px，动画目的地按起跳时占位高度计算 → 落点差
//     14633px，落定后内容再位移 15389px。
//
// 根修：给每个顶层块装饰「按内容寻址的真实高度」——
//   contain-intrinsic-size: <w>px <h>px（inline style，由 PM decoration
//   承载，PM 自己写入 DOM，无 DOMObserver 战争）。占位 = 真实 → 变现/
//   塌缩的 delta ≈ 0，震荡消失、跳转目的地按真实高度计算。
// 高度来源（四层）：
//   1. 加载后空闲预热（startCvPrewarm）：视口优先、先下后上、按时间预算
//      分批临时 content-visibility:visible 强制渲染 → 量高 → 记表 → 换下
//      一批；等 webfont 上屏后开量。冷启动首跳即准确，且预热全程不推视口。
//   2. 视口学习（plugin view）：文档变化/滚动后节流量取视口带内已渲染块
//      的真实高度（二分定位，O(log n + k)），持续修正。
//   3. 会话级内容寻址表（Map<hash,{w,h}>）：键 = FNV-1a(node 类型 + 文本)，
//      同内容任何位置同高度；跨编辑器重建存活（内存守护 recreate 后无需
//      重新预热）。
//   4. R14 带内高度预取（armCvWarm）：滚动方向前方预测带 + idle 双侧带的
//      未学块克隆量测（cv-warm-ruler 隐形尺，零布局扰动），装饰经目标
//      切片（rebuild-slice，防抖合并单派发）落地
//      上方带在用户到达前从未被覆盖，浏览器渲染窗（≈1250px）变现
//      3em↔真实高度差直接平移视口（r14 基线 up 31-55 跳位帧 vs down 5）；
//      带内先学后到 = 变现 delta≈0。见文末 R14 段。
// 纪律：绝不直接写 PM 管辖 DOM（decoration 是 PM 官方通道）；全入口
// try/catch；预热分块让出主线程；表容量有上限。

import { Plugin, PluginKey } from "@milkdown/prose/state";
import type { Transaction } from "@milkdown/prose/state";
import { ReplaceStep } from "@milkdown/prose/transform";
import { Decoration, DecorationSet } from "@milkdown/prose/view";
import type { EditorView } from "@milkdown/prose/view";
import type { Node as PMNode } from "@milkdown/prose/model";
import { $prose } from "@milkdown/utils";
import { scrollCount, scrollEmit, noteScrollWrite } from "./scrollDebug";

/* -------------------------------------------------------------------------- */
/* 纯逻辑：内容寻址高度表（可单测）                                             */
/* -------------------------------------------------------------------------- */

export interface CvSize {
  w: number;
  h: number;
}

const store = new Map<string, CvSize>();
/** 会话级容量上限（超出按插入序淘汰最旧的一半，防长会话无界增长）。 */
export const CV_STORE_CAP = 20000;

/** FNV-1a 32 位哈希（node 类型 + 全文），内容寻址键。 */
export function cvHash(type: string, text: string): string {
  let h = 0x811c9dc5;
  const s = `${type}\u0000${text}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** 记录一条高度。返回 true 表示新增或数值变化（调用方据此重建装饰）。 */
let lastRelearnEmitAt = 0;
export function noteCvSize(hash: string, w: number, h: number): boolean {
  try {
    if (!hash || !(w > 0) || !(h >= 0)) return false;
    const prev = store.get(hash);
    if (prev && Math.abs(prev.w - w) < 2 && Math.abs(prev.h - h) < 2) return false;
    // R5 观测：既有条目被大幅改写（弹跳波定位器——学得值摇摆的写入方与
    // 时刻）。info 级 + 1s 限流，不弹告警卡。
    if (prev && Math.abs(prev.h - h) > 10) {
      const now = performance.now();
      if (now - lastRelearnEmitAt > 1000) {
        lastRelearnEmitAt = now;
        let via = "";
        try {
          via = String(new Error().stack ?? "")
            .split("\n")
            .slice(2, 5)
            .map((s) => s.trim().replace(/^at\s+/, ""))
            .join(" <= ");
        } catch {
          /* never throw */
        }
        scrollEmit(
          "cv.relearn",
          `高度表条目改写 ${Math.round(prev.h)}→${Math.round(h)}px（${hash.slice(0, 8)}，w=${Math.round(w)}）`,
          { data: { from: Math.round(prev.h), to: Math.round(h), width: Math.round(w), via } }
        );
      }
    }
    if (!prev && store.size >= CV_STORE_CAP) {
      // Map 保持插入序：淘汰最旧一半（重新 set 不刷新顺序，近似 LRU 够用）。
      const drop = store.size - (CV_STORE_CAP >> 1);
      let i = 0;
      for (const k of store.keys()) {
        if (i++ >= drop) break;
        store.delete(k);
      }
    }
    store.set(hash, { w, h });
    return true;
  } catch {
    return false;
  }
}

export function cvSizeFor(hash: string): CvSize | undefined {
  return store.get(hash);
}

export function cvStoreSize(): number {
  return store.size;
}

/** R5 Fix-D：视口学习的 webfont 门控。预热侧早有 waitForFonts 防御
 *  （fallback 度量会让高度表整批错误——P0-3），但 learnVisibleSizes 没有：
 *  开档字体加载窗内测得紧凑高度（实测 32px）写入表，预热后测真值（81px）
 *  再改写——32↔81 乒乓即弹跳波（cv.relearn 观测：learnVisibleSizes 在切回
 *  scrollTop=0 相位反复改写既有条目）。字体就绪前视口学习让位（高度先由
 *  等字体的预热供给）。 */
let cvFontsReady = typeof document !== "undefined" && document.fonts?.status === "loaded";
try {
  if (typeof document !== "undefined" && document.fonts?.ready) {
    void document.fonts.ready.then(() => {
      cvFontsReady = true;
    });
  }
} catch {
  /* never throw */
}

/** 测试钩子：强制字体门控状态。 */
export function setCvFontsReadyForTest(v: boolean): void {
  cvFontsReady = v;
}

/** 清空（测试用）。 */
export function cvClearStore(): void {
  store.clear();
}

/** 装饰用的 inline style（双值：宽占位 + 高占位）。 */
export function intrinsicStyleOf(w: number, h: number): string {
  const ww = Math.max(1, Math.round(w));
  const hh = Math.max(0, Math.round(h));
  return `contain-intrinsic-size: ${ww}px ${hh}px`;
}

/* -------------------------------------------------------------------------- */
/* PM 节点哈希缓存（节点不可变 → WeakMap 免重复 O(block) 取文本）               */
/* -------------------------------------------------------------------------- */

const hashCache = new WeakMap<PMNode, string>();

function hashNode(node: PMNode): string {
  let h = hashCache.get(node);
  if (h === undefined) {
    h = cvHash(node.type.name, node.textContent);
    hashCache.set(node, h);
  }
  return h;
}

/* -------------------------------------------------------------------------- */
/* 装饰构建                                                                    */
/* -------------------------------------------------------------------------- */

interface PrewarmRange {
  fromPos: number;
  toPos: number;
}

function buildDecos(doc: PMNode, range: PrewarmRange | null): DecorationSet {
  const decos: Decoration[] = [];
  doc.forEach((node, offset) => {
    const size = cvSizeFor(hashNode(node));
    const inRange =
      range != null && offset >= range.fromPos && offset < range.toPos;
    if (!size && !inRange) return;
    const intrinsic = size ? intrinsicStyleOf(size.w, size.h) : "";
    const style = inRange
      ? `${intrinsic}${intrinsic ? "; " : ""}content-visibility: visible`
      : intrinsic;
    decos.push(Decoration.node(offset, offset + node.nodeSize, { style }));
  });
  return DecorationSet.create(doc, decos);
}

/**
 * R2 分片重建的区间替换：清掉 [fromPos,toPos) 内的旧装饰，重算并加回。
 * 区间外的装饰对象实例原样保留（区别于 buildDecos 的全量新集——那会让
 * prosemirror-view 对全部顶层块重做装饰对账，1MB 档 300-500ms 单长任务）。
 */
function updateSlice(
  decos: DecorationSet,
  doc: PMNode,
  fromPos: number,
  toPos: number
): DecorationSet {
  const fresh: Decoration[] = [];
  doc.forEach((node, offset) => {
    if (offset < fromPos || offset >= toPos) return;
    const size = cvSizeFor(hashNode(node));
    if (!size) return;
    fresh.push(
      Decoration.node(offset, offset + node.nodeSize, {
        style: intrinsicStyleOf(size.w, size.h),
      })
    );
  });
  // 本版本 prosemirror-view 的 DecorationSet 无 update()——用 find+remove+add
  // 组合实现区间替换（remove 按对象引用删，区间外实例原样保留）。
  // find 的命中是「相触即中」——切片边界上邻居块的装饰也会被扫进来；
  // 直接 remove 会把它删掉且本片不会补回（它不在片内）。按装饰起点严格
  // 过滤到 [fromPos, toPos)。
  const stale = decos
    .find(fromPos, toPos)
    .filter((d) => d.from >= fromPos && d.from < toPos);
  const next = stale.length ? decos.remove(stale) : decos;
  return fresh.length ? next.add(doc, fresh) : next;
}

/* -------------------------------------------------------------------------- */
/* 插件（decoration 承载 + 视口学习调度）                                       */
/* -------------------------------------------------------------------------- */

type CvMeta =
  | { type: "learned" }
  | { type: "rebuild-slice"; from: number; to: number }
  | { type: "rebuild-end" }
  | { type: "prewarm"; from: number; to: number }
  | { type: "prewarm-end" };

export const cvIntrinsicKey = new PluginKey<DecorationSet>("mditor-cv-intrinsic");

/** 学习节流：文档变化/触发后的最小量取间隔（ms）。 */
const LEARN_MIN_INTERVAL = 300;
/** 学习到新高度后，装饰重建 dispatch 的防抖（ms）。 */
const REBUILD_DEBOUNCE = 350;
/** docChanged 后「延迟整体重建」的防抖（ms）：apply 只做 O(变更) 的增量映射，
 *  停顿超过此窗口才补一次整树重建——修复 map 语义丢不掉的装饰（撤销重做/
 *  粘贴已知尺寸块经删除映射后不会复活）。打字连击期间永不触发；224KB 档
 *  重建 ~2ms、1MB 档 ~300-500ms，落在停键后的空闲段。 */
const REBUILD_AFTER_EDIT_DEBOUNCE = 1200;
/** 视口带学习余量（px）：视口上下各扩这么多仍算「已渲染」。 */
const LEARN_MARGIN = 600;

let learnTimer: number | null = null;
let rebuildTimer: number | null = null;
/** 自上次整树重建后文档是否被编辑过（apply 置位；重建 dispatch 后清除）。 */
let editSinceRebuild = false;
let lastLearnAt = 0;

function scheduleLearn(view: EditorView, delay = 0): void {
  if (learnTimer != null) return;
  learnTimer = window.setTimeout(() => {
    learnTimer = null;
    try {
      if (!view.dom.isConnected) return;
      lastLearnAt = performance.now();
      if (learnVisibleSizes(view)) scheduleRebuild(view);
    } catch {
      /* 诊断/优化永不抛错 */
    }
  }, delay);
}

/** 整树重建的调度入口（R2：分片推进）。两种来源共用一个定时器：学习到
 *  新高度（REBUILD_DEBOUNCE）与编辑停顿（REBUILD_AFTER_EDIT_DEBOUNCE）。
 *  尾随语义：新调度重置挂起定时器——打字连击期间永不触发。到点后不再单笔
 *  dispatch 整树（1MB 档 buildDecos+视图对账是一次 300-500ms 长任务），而是
 *  按块区间分片：每片一次 idle 回调、8ms 预算、DecorationSet.update 局部
 *  替换（未触碰区间的装饰对象保持实例稳定，视图对账只看变更区间）。 */
function scheduleRebuild(view: EditorView, delay = REBUILD_DEBOUNCE): void {
  if (rebuildTimer != null) window.clearTimeout(rebuildTimer);
  rebuildTimer = window.setTimeout(() => {
    rebuildTimer = null;
    try {
      if (!view.dom.isConnected) return;
      startSlicedRebuild(view);
    } catch {
      /* never throw */
    }
  }, delay);
}

/** 分片重建的代际令牌：新的重建序列（或销毁）取代旧循环。 */
let rebuildGen = 0;
/** 分片重建单步的块数上限（自适应前的起始值；8ms 预算断片）。 */
const REBUILD_SLICE_BLOCKS = 400;

/** 分片整树重建：按块区间推进 rebuild-slice meta。文档被编辑（doc 引用
 *  变化）即中止——增量映射已保持可用，下一次停顿重来。 */
function startSlicedRebuild(view: EditorView): void {
  const gen = ++rebuildGen;
  const doc0 = view.state.doc;
  const total = doc0.childCount;
  // 顶层块位置表（分片期间的稳定索引）
  const posOf: number[] = new Array(total);
  {
    let pos = 0;
    for (let i = 0; i < total; i++) {
      posOf[i] = pos;
      pos += doc0.child(i).nodeSize;
    }
  }
  let i = 0;
  // 自适应片大小：dispatch（含视图对账）实测可超纯装饰构建耗时数倍，
  // 超预算即减半下片（同 prewarm nextChunkSize 思想），下限 25 块。
  let chunk = REBUILD_SLICE_BLOCKS;
  const step = (): void => {
    try {
      if (gen !== rebuildGen) return;
      if (!view.dom.isConnected) return;
      if (view.state.doc !== doc0) {
        rebuildGen++; // 文档被编辑：让位（增量映射足够，下次停顿重来）
        return;
      }
      const t0 = performance.now();
      let lastMs = 0;
      while (i < total) {
        const from = posOf[i];
        const toK = Math.min(total, i + chunk);
        const to = posOf[toK - 1] + doc0.child(toK - 1).nodeSize;
        view.dispatch(
          view.state.tr.setMeta(cvIntrinsicKey, { type: "rebuild-slice", from, to })
        );
        lastMs = performance.now() - t0;
        i = toK;
        if (lastMs > 8 && i < total) break;
      }
      if (lastMs > 8) chunk = Math.max(25, Math.ceil(chunk / 2));
      if (i < total) {
        scheduleRebuildIdle(step);
      } else {
        try {
          view.dispatch(view.state.tr.setMeta(cvIntrinsicKey, { type: "rebuild-end" }));
        } catch {
          /* never throw */
        }
      }
    } catch {
      /* 分片失败：已完成的片保持有效，剩余由下次停顿/学习重建补齐 */
    }
  };
  scheduleRebuildIdle(step);
}

const scheduleRebuildIdle = (fn: () => void): void => {
  try {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(fn, { timeout: 300 });
      return;
    }
  } catch {
    /* 环境异常退回定时器 */
  }
  window.setTimeout(fn, 16);
};

/** 量取视口带内已渲染块的真实高度（二分定位 + 线性扫 O(log n + k)）。
 *  返回 true 表示学到了新高度。DOM 子元素与 doc 顶层块不能按索引对齐
 *  （Crepe 会在 .ProseMirror 顶层插 widget / nodeview 包裹，实测首子元素
 *  是 DIV.ProseMirror-widget —— 索引错位会把图片块量成邻居段落的 56px，
 *  v4.0.1 预热首版即栽在此），一律经 view.nodeDOM(pos) 精确取块本体。 */
function topLevelNodeOf(view: EditorView, el: Element): PMNode | null {
  try {
    const pos = view.posAtDOM(el, 0);
    const $p = view.state.doc.resolve(pos);
    if ($p.depth < 1) return null;
    const nodePos = $p.before(1);
    if (view.nodeDOM(nodePos) !== el) return null; // widget / 内层元素：非顶层块本体
    return $p.node(1);
  } catch {
    return null;
  }
}

function learnVisibleSizes(view: EditorView): boolean {
  // R5 Fix-D：字体未就绪不学（紧凑度量会污染高度表，预热侧同款防御）。
  if (!cvFontsReady) return false;
  const dom = view.dom as HTMLElement;
  const kids = dom.children;
  const n = kids.length;
  if (n === 0) return false;
  const vh = window.innerHeight;
  let lo = 0;
  let hi = n - 1;
  let i0 = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = kids[mid].getBoundingClientRect();
    if (r.bottom > -LEARN_MARGIN) {
      i0 = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  if (i0 < 0) return false;
  let learned = false;
  for (let i = i0; i < n; i++) {
    const el = kids[i] as HTMLElement;
    const r = el.getBoundingClientRect();
    if (r.top > vh + LEARN_MARGIN) break;
    if (r.width === 0) continue;
    const node = topLevelNodeOf(view, el);
    if (!node) continue;
    learned =
      noteCvSize(hashNode(node), r.width, el.offsetHeight) || learned;
  }
  return learned;
}

/** 大文档 c-v 高度记忆插件：decoration 承载 contain-intrinsic-size，随 PM
 *  渲染管线写入（绝不事后直写 PM DOM）。仅在 big 模式注册。
 *  工厂单独导出（createCvIntrinsicPlugin）供单测直接构造 EditorState。 */
/** R5 Fix-A 判定：单 ReplaceStep 覆盖 >50% 文档的整批替换（tr.replace
 *  全文——replaceAllStampedDoc 家族）。O(1)：只看步数与首步区间。 */
function isWholeDocReplace(tr: Transaction): boolean {
  if (tr.steps.length !== 1) return false;
  const s = tr.steps[0];
  if (!(s instanceof ReplaceStep)) return false;
  return s.from <= 2 && s.to >= tr.before.content.size / 2;
}

export function createCvIntrinsicPlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
  key: cvIntrinsicKey,  state: {
    init: (_, state) => buildDecos(state.doc, null),
    apply(tr, decos, _oldState, newState) {
      const meta = tr.getMeta(cvIntrinsicKey) as CvMeta | undefined;
      if (meta) {
        if (meta.type === "prewarm") {
          return buildDecos(newState.doc, { fromPos: meta.from, toPos: meta.to });
        }
        if (meta.type === "rebuild-slice") {
          // R2 分片重建：只重算 [from,to) 块区间的装饰，其余实例原样保留
          // （DecorationSet.update 的 filter+add——视图对账只看变更区间，
          // 未触碰块的装饰对象恒等 ⇒ 零成本）。
          return updateSlice(decos, newState.doc, meta.from, meta.to);
        }
        if (meta.type === "rebuild-end") {
          editSinceRebuild = false;
          return decos;
        }
        editSinceRebuild = false;
        return buildDecos(newState.doc, null);
      }
      if (tr.docChanged) {
        // R5 Fix-A（MD-1011 高度塌陷窗）：整批替换（tr.replace 全文——
        // 程序化整篇写回/批注回退/AI 全文改写）会把旧装饰经 mapping 全部
        // 丢弃，块高回落 3em 占位直到预热重放——切标签场景实测装饰缺失
        // ≥12s（tabback blockWatch，r5-phase2-f-tabback）。高度表是内容寻
        // 址的，同内容块立即按学得值重放，塌陷窗消失。判定条件收窄到「单
        // ReplaceStep 覆盖 >50% 文档」，打字/粘贴等常规编辑仍走 O(变更)
        // 增量映射（上方 500ms/键的实测代价不回归）。
        if (isWholeDocReplace(tr)) {
          editSinceRebuild = false;
          return buildDecos(newState.doc, null);
        }
        // 大文档（1MB/1.16 万块）实测：整树重建 DecorationSet 会让
        // prosemirror-view 对每个键事务做全树装饰对账（takeSpansForNode/
        // forChild/valid 合计 ~500ms/键，占打字剖面 50%）。改为增量映射
        // （O(变更)）：被编辑块的旧尺寸装饰保留到停顿后的延迟整体重建
        // （view.update → scheduleRebuild）修正——旧值比 3em 缺省占位更
        // 接近真值，且撤销/粘贴丢失的装饰也由该重建复活。
        editSinceRebuild = true;
        return decos.map(tr.mapping, tr.doc);
      }
      return decos;
    },
  },
  props: {
    decorations(state) {
      return cvIntrinsicKey.getState(state);
    },
  },
  view(view: EditorView) {
    scheduleLearn(view, LEARN_MIN_INTERVAL);
    armCvWarm(view); // R14 带内高度预取（滚动驱动 + idle 双侧）
    return {
      update(v: EditorView, prev) {
        if (v.state.doc !== prev.doc) {
          scheduleLearn(v, Math.max(0, LEARN_MIN_INTERVAL - (performance.now() - lastLearnAt)));
          // 增量映射丢不掉的装饰（撤销/粘贴）在编辑停顿后补一次整树重建。
          if (editSinceRebuild) scheduleRebuild(v, REBUILD_AFTER_EDIT_DEBOUNCE);
        }
      },
      destroy() {
        disarmCvWarm(); // R14
        if (learnTimer != null) window.clearTimeout(learnTimer);
        learnTimer = null;
        if (rebuildTimer != null) window.clearTimeout(rebuildTimer);
        rebuildTimer = null;
        rebuildGen++; // 在飞的分片重建序列随之作废
        editSinceRebuild = false;
      },
    };
  },
});
}

export const cvIntrinsicPlugin = $prose(() => createCvIntrinsicPlugin());


/* -------------------------------------------------------------------------- */
/* 加载后空闲预热：视口优先、先下后上、按时间预算分批（2026-08-23 P0 重构）      */
/* -------------------------------------------------------------------------- */

/** 单步量测时间预算（ms）：预算内尽力多量，超出即断批让出主线程——消灭固
 *  定 100 块/批造成的 300~1200ms longtask（大文档事件 MD-1003 ×2 实锤）。 */
export const PREWARM_MEASURE_BUDGET_MS = 8;
/** 批大小自适应：起始 / 上限 / 下限（块）。 */
export const PREWARM_START_CHUNK = 12;
export const PREWARM_MAX_CHUNK = 100;
export const PREWARM_MIN_CHUNK = 1;
/** 视口带余量（屏）：当前视口向下先量 N 屏（视口上方由「由近到远」的第
 *  三阶段天然覆盖，不需要单独的带）。 */
export const PREWARM_BAND_SCREENS = 2;
/** 预热前等 webfont 的上限（ms）：fallback 度量 → 字体上屏 → 二次批量高度
 *  变化的来源。 */
export const PREWARM_FONTS_WAIT_MAX_MS = 3000;

/** 预热推进顺序（纯函数，可单测）：视口带 [bandStart, bandEnd) → 带末向下
 *  到文末（视口下方块变现不推移视口内容）→ 视口上方由近到远回到文首。
 *  三段拼接恰好覆盖 [0, total)，无重无漏；带越界自动夹取，空带退化为纯
 *  自顶向下（旧行为）。 */
export function prewarmOrder(
  total: number,
  bandStart: number,
  bandEnd: number
): number[] {
  const bs = Math.max(0, Math.min(total, bandStart));
  const be = Math.max(bs, Math.min(total, bandEnd));
  const order: number[] = [];
  for (let i = bs; i < be; i++) order.push(i); // ① 视口带（恢复落点）
  for (let i = be; i < total; i++) order.push(i); // ② 向下到文末
  for (let i = bs - 1; i >= 0; i--) order.push(i); // ③ 向上到文首（由近到远）
  return order;
}

/** 批大小自适应（纯函数）：量测耗时 < 预算一半 → 翻倍提效；超预算 → 减半
 *  让出；其余保持。夹取 [PREWARM_MIN_CHUNK, PREWARM_MAX_CHUNK]。 */
export function nextChunkSize(
  cur: number,
  elapsedMs: number,
  budgetMs: number
): number {
  let n = cur;
  if (elapsedMs < budgetMs / 2) n = cur * 2;
  else if (elapsedMs > budgetMs) n = Math.ceil(cur / 2);
  return Math.max(PREWARM_MIN_CHUNK, Math.min(PREWARM_MAX_CHUNK, n));
}

/** 等 webfont 上屏（带上限）：resolve 值为实际等待 ms。已加载/无字体接口
 *  的环境同步返回，不拖慢小文档路径。 */
function waitForFonts(maxMs: number): Promise<number> {
  return new Promise((resolve) => {
    const t0 = performance.now();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve(performance.now() - t0);
    };
    try {
      const fonts = document.fonts;
      if (!fonts || fonts.status === "loaded") {
        finish();
        return;
      }
      void fonts.ready.then(finish, finish);
      window.setTimeout(finish, maxMs);
    } catch {
      finish();
    }
  });
}

/** 预热期视口上方块变现的预补偿限幅（同 scrollDebug ANCHOR_COMP_MAX 语义，
 *  各自持常量防单侧漂移）。 */
const PREWARM_COMP_MAX = 8000;

/** children 元素 → doc 顶层块索引（posOf 二分）；widget/内层元素返回 -1。 */
function topLevelIndexOf(
  view: EditorView,
  el: Element,
  posOf: number[]
): number {
  try {
    const pos = view.posAtDOM(el, 0);
    const $p = view.state.doc.resolve(pos);
    if ($p.depth < 1) return -1;
    const nodePos = $p.before(1);
    if (view.nodeDOM(nodePos) !== el) return -1;
    let lo = 0;
    let hi = posOf.length - 1;
    let r = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (posOf[mid] <= nodePos) {
        r = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return r;
  } catch {
    return -1;
  }
}

/** 当前视口所在的顶层块索引带 [start, end)：children 按文档序 rect 单调，
 *  二分定位视口顶块，向后走 PREWARM_BAND_SCREENS 屏。经 posAtDOM 精确映
 *  射回 doc 索引（Crepe 顶层 widget 会打破 children 与块的一一对齐）。
 *  任何失败 → [0,0)（退化为纯自顶向下）。只读，不写 DOM。 */
function findViewportBand(
  view: EditorView,
  posOf: number[]
): { start: number; end: number } {
  try {
    const dom = view.dom as HTMLElement;
    const kids = dom.children;
    const n = kids.length;
    if (n === 0 || posOf.length === 0) return { start: 0, end: 0 };
    const vh = dom.ownerDocument?.defaultView?.innerHeight ?? 800;
    const reach = PREWARM_BAND_SCREENS * vh;
    let lo = 0;
    let hi = n - 1;
    let first = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (kids[mid].getBoundingClientRect().bottom > 0) {
        first = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    if (first < 0) return { start: 0, end: 0 };
    let last = first;
    while (last < n - 1 && kids[last].getBoundingClientRect().top <= vh + reach) {
      last++;
    }
    // widget 错位防御：从边界向内最多跳 6 个元素找真正的顶层块
    const idxOfEl = (startIdx: number, dir: 1 | -1): number => {
      for (
        let c = startIdx, hops = 0;
        c >= 0 && c < n && hops < 6;
        c += dir, hops++
      ) {
        const i = topLevelIndexOf(view, kids[c], posOf);
        if (i >= 0) return i;
      }
      return -1;
    };
    const vs = idxOfEl(first, 1);
    if (vs < 0) return { start: 0, end: 0 };
    const veRaw = idxOfEl(last, 1);
    const start = Math.min(vs, posOf.length - 1);
    const end = Math.min(posOf.length, Math.max(start + 1, veRaw + 1));
    return { start, end };
  } catch {
    return { start: 0, end: 0 };
  }
}

/** 预热代际令牌：新一次预热（新文档/新实例）取代旧循环，旧循环静默退出。 */
let prewarmGen = 0;

/** 批间让出：空闲优先（不与输入/渲染抢主线程），200ms 超时兜底保推进。 */
const scheduleIdle = (fn: () => void): void => {
  try {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(fn, { timeout: 200 });
      return;
    }
  } catch {
    /* 环境异常退回定时器 */
  }
  window.setTimeout(fn, 16);
};

// ---- 预热让路（G6）：用户滚动进行中不交错派发批次 ---------------------------
// 剖面证据（tmp-profile-scroll，1MB 副本 cv 档滚动 10s）：两臂的主导负载都是
// 预热批次的 PM 装饰派发（DecorationSet forChild 8.9-9.2s + takeSpansForNode
// 7.3-7.7s / 60s 窗）与连带布局——预热在重 fixture 上 >45s 跑不完，整个滚动
// 期都在与用户交错。滚动源监听 wheel/touchmove/keydown（程序化 scrollTop
// 写入不触发，prewarm-comp 不会自锁）。
/** 用户滚动静止窗口（ms）：窗口内有 wheel/touch/键 → 预热批次让出。 */
const PREWARM_USER_YIELD_MS = 500;

/** R7 Fix-B v2：预热批哨兵差值补偿量计算（纯函数供单测）。视口顶块
 *  docTop 前后差值即本批给视口上方内容带来的净位移（任何来源——批内变现、
 *  量测断批块、装饰重建——只要推移了视口上方内容都反映在哨兵 docTop 上）。
 *  返回应补写的 scrollTop 增量；0 表示不补（亚像素死区 / 哨兵瞬移防护 /
 *  超限幅截断后恰为零）。瞬移防护取 3000px（scrollDebug pickSentinel 失效
 *  判定同款量级）：真实批位移可达数百 px（r7fixb 臂实测 +580px），半屏级
 *  阈值会拒补真实位移，只防「哨兵换块/瞬移」级异常。 */
const PREWARM_SENTINEL_GUARD_PX = 3000;

export function prewarmAnchorComp(
  anchor0: number,
  anchor1: number,
  max: number
): number {
  const d = anchor1 - anchor0;
  if (Math.abs(d) < 1) return 0;
  if (Math.abs(d) >= PREWARM_SENTINEL_GUARD_PX) return 0;
  return Math.max(-max, Math.min(max, d));
}

let lastUserScrollAt = 0;
let userScrollHooked = false;

function hookUserScrollOnce(): void {
  if (userScrollHooked) return;
  userScrollHooked = true;
  const mark = (): void => {
    lastUserScrollAt = performance.now();
  };
  window.addEventListener("wheel", mark, { capture: true, passive: true });
  window.addEventListener("touchmove", mark, { capture: true, passive: true });
  window.addEventListener("keydown", mark, { capture: true, passive: true });
}

/** 预热让路判定（纯函数供单测）：用户滚动窗口内 → true（step 让出不派发）。 */
export function prewarmShouldYield(lastUserScrollAt: number, now: number): boolean {
  return now - lastUserScrollAt >= 0 && now - lastUserScrollAt < PREWARM_USER_YIELD_MS;
}

/**
 * 分块预热整篇文档的块高度（P0 重构：视口优先、先下后上、按时间预算）。
 *
 * 推进顺序：① 视口块起 +2 屏带（恢复落点/当前阅读区先量，冷启动首跳目
 * 的地立即可信）；② 带末向下推进到文末——视口下方块变现不推移视口内容；
 * ③ 视口上方由近到远收尾——每批 dispatch 前记录批内旧渲染高度、量后按
 * 差值同步补写滚动容器 scrollTop（prewarm-comp，限幅 8000px），视口画面
 * 静止；未覆盖的残差由 scrollDebug anchor-comp 兜底。时间预算：单步量测
 * 超 8ms 断批让出，批大小 1~100 自适应。开量前等 webfont（上限 3s）。
 * 文档被编辑 → 中止（视口学习自然覆盖）；实例销毁 → 中止；新预热启动 →
 * 旧循环让位。
 */
export function startCvPrewarm(view: EditorView): void {
  try {
    const gen = ++prewarmGen;
    const dom = view.dom as HTMLElement;
    if (!dom.isConnected || dom.offsetParent === null) return; // sv 隐藏态不量
    const doc0 = view.state.doc;
    const total = doc0.childCount;
    if (total === 0) return;
    // 顶层块的 doc 位置表（预热期间文档不变才有数；变了即中止）
    const posOf: number[] = new Array(total);
    {
      let pos = 0;
      for (let i = 0; i < total; i++) {
        posOf[i] = pos;
        pos += doc0.child(i).nodeSize;
      }
    }
    // 覆盖率快路径：会话内已量过（重复打开同一文档）→ 不再预热。
    {
      let known = 0;
      for (let i = 0; i < total; i++) {
        if (cvSizeFor(hashNode(doc0.child(i)))) known++;
      }
      if (known / total >= 0.95) return;
    }
    void runPrewarm(view, gen, dom, doc0, total, posOf);
  } catch {
    /* 预热是尽力而为：失败静默，视口学习兜底 */
  }
}

/** R5 Fix-C 纯逻辑：从全量预热序中滤掉高度表已命中的块，并按原段语义重算
 *  三段分界（band 内 / 带下 / 带上）。滤后仍保持 prewarmOrder 的段序。 */
export function unlearnedOrder(
  doc0: PMNode,
  orderAll: number[],
  bandStart: number,
  bandEnd: number
): { order: number[]; seg1: number; seg2: number } {
  const order: number[] = [];
  let seg1 = 0;
  let seg2 = 0;
  for (const i of orderAll) {
    const node = doc0.child(i);
    if (node && cvSizeFor(hashNode(node)) != null) continue;
    if (i >= bandStart && i < bandEnd) seg1++;
    else if (i >= bandEnd) seg2++;
    order.push(i);
  }
  return { order, seg1, seg2 };
}

async function runPrewarm(
  view: EditorView,
  gen: number,
  dom: HTMLElement,
  doc0: PMNode,
  total: number,
  posOf: number[]
): Promise<void> {
  hookUserScrollOnce();
  // P0-3：等 webfont 上屏再量——fallback 度量会让高度表整批错误，字体上屏
  // 后再测是「二次批量高度变化」的直接来源。
  const fontWaitMs = await waitForFonts(PREWARM_FONTS_WAIT_MAX_MS);
  if (gen !== prewarmGen) return;
  if (!dom.isConnected) return;
  if (fontWaitMs >= 100) {
    scrollEmit(
      "prewarm.fonts",
      `预热等待 webfont ${Math.round(fontWaitMs)}ms 后开量（防 fallback 度量二次重排）`
    );
  }

  const band = findViewportBand(view, posOf);
  const orderAll = prewarmOrder(total, band.start, band.end);
  // R5 Fix-C：只学冷块——高度表命中的块跳过（跳过=不再强制 visible、不再
  // 量测）。切标签回已知文档时此前会全量重预热：重测会把过渡瞬态写进表
  // （tabback blockWatch：81→32→81 反复），装饰随批弹跳构成切回后的高度
  // 波；跳过后 order 为空、预热瞬时完成。宽度漂移（窗口 resize）的陈旧值
  // 由视口学习持续修正；内容编辑改变 hash 自然落回冷块。
  const { order, seg1, seg2 } = unlearnedOrder(doc0, orderAll, band.start, band.end);
  // 三段在 order 里的分界（批不得跨界：down→up 跨界批会把 [带首, 文末]
  // 整段一次性 visible，等于把灾难性大批量重排又请回来）。

  const abort = (reason: string): void => {
    try {
      if (view.dom.isConnected) {
        view.dispatch(
          view.state.tr.setMeta(cvIntrinsicKey, { type: "prewarm-end" })
        );
      }
      scrollEmit("prewarm.abort", `预热中止：${reason}`);
    } catch {
      /* 中止失败不追查：下一次预热自然覆盖 */
    }
  };

  let k = 0; // order 游标（只越过已量测的块；预算断批的剩余块下批重派）
  let chunk = PREWARM_START_CHUNK;
  const t0 = performance.now();
  let batches = 0;
  let learned = 0;
  let lastEmitAt = 0;

  const step = (): void => {
    try {
      if (gen !== prewarmGen) return;
      if (!view.dom.isConnected) {
        abort("实例销毁");
        return;
      }
      if (view.state.doc !== doc0) {
        abort("文档被编辑");
        return;
      }
      // G6 让路：用户滚动进行中不派发批次（装饰派发+量测与滚动交错是
      // 重 fixture 滚动期长任务的共同主导——见模块头剖面证据）。
      if (prewarmShouldYield(lastUserScrollAt, performance.now())) {
        scrollCount("prewarm.yield");
        scheduleIdle(step);
        return;
      }
      if (k >= order.length) {
        const ms = Math.round(performance.now() - t0);
        // R7 Fix-B v3.1：完成分支同样走哨兵差值补偿——prewarm-end 的装饰
        // 清场（全部 visible 装饰撤除）会让未学全的块回 cv:auto 占位，高度
        // 回缩位移若无补偿即残余位移帧（r7fixb31 臂 3-9 帧、恒 8px 级、集中
        // 于观察窗尾的指纹）。
        let endAnchor0: number | null = null;
        let endAnchorEl: Element | null = null;
        try {
          const host = dom.closest<HTMLElement>(".mditor-editor-host");
          if (host && host.dataset.smoothJump === undefined) {
            const hostTop = host.getBoundingClientRect().top;
            const st0 = host.scrollTop;
            for (const el of dom.children) {
              const r = (el as HTMLElement).getBoundingClientRect();
              if (r.height > 0 && r.bottom > hostTop + 1) {
                endAnchor0 = r.top + st0;
                endAnchorEl = el;
                break;
              }
            }
          }
        } catch {
          /* 量测失败 → 残差由 anchor-comp 兜底 */
        }
        view.dispatch(
          view.state.tr.setMeta(cvIntrinsicKey, { type: "prewarm-end" })
        );
        if (endAnchor0 != null) {
          try {
            const host = dom.closest<HTMLElement>(".mditor-editor-host");
            if (host) {
              const st1 = host.scrollTop;
              let endAnchor1: number | null = null;
              if (endAnchorEl && endAnchorEl.isConnected) {
                const r = endAnchorEl.getBoundingClientRect();
                if (r.height > 0) endAnchor1 = r.top + st1;
              }
              if (endAnchor1 != null) {
                const comp = prewarmAnchorComp(
                  endAnchor0,
                  endAnchor1,
                  PREWARM_COMP_MAX
                );
                if (comp !== 0) {
                  noteScrollWrite("prewarm-comp");
                  host.scrollTop += comp;
                  scrollCount("prewarm.comp");
                }
              }
            }
          } catch {
            /* 补偿失败由 anchor-comp 兜底 */
          }
        }
        scrollEmit(
          "prewarm.done",
          `预热完成：新学 ${learned} 块 / 覆盖 ${order.length}/${total}，${batches} 批，${ms}ms`,
          { data: { learned, blocks: order.length, total, batches, ms } }
        );
        scrollCount("prewarm.done");
        return;
      }
      const fromK = k;
      const segEnd =
        fromK < seg1 ? seg1 : fromK < seg1 + seg2 ? seg1 + seg2 : order.length;
      const toK = Math.min(segEnd, fromK + chunk);
      const iLo = Math.min(order[fromK], order[toK - 1]);
      const iHi = Math.max(order[fromK], order[toK - 1]);
      const from = posOf[iLo];
      const to = posOf[iHi] + doc0.child(iHi).nodeSize;

      // R7 Fix-B v2（哨兵差值法）：dispatch 前记录视口顶块的文档坐标 top，
      // rAF 量测后差值 = 本批给视口上方内容带来的净位移（任何来源——批内
      // 变现、断批块、装饰重建——只要推移了视口上方内容都会反映在哨兵
      // docTop 上），同帧补写 scrollTop。取代逐块 oldH 差值：v1 的逐块法
      // 有两个结构缺陷——①启动时 band 分段在用户滚动后语义漂移（1MB 深
      // 滚后「带下」批实际全在视口上方却无补偿，r7-phase2-drift-down-fast
      // -1mb：12 格 +424~+1301px、prewarm.comp=0）；②量测循环 8ms 预算断批
      // 时，已 dispatch 变现的断批块位移永远无人补偿（r7fixb 臂 6 个无写入
      // 位移帧的来源）。哨兵法一次 rect 对（前后各一次）覆盖全部块，下方/
      // 带内变现天然不触发（不改变上方哨兵 docTop）。
      let anchor0: number | null = null;
      let anchorEl: Element | null = null;
      try {
        const host = dom.closest<HTMLElement>(".mditor-editor-host");
        if (host) {
          const hostTop = host.getBoundingClientRect().top;
          const st = host.scrollTop;
          for (const el of dom.children) {
            const r = (el as HTMLElement).getBoundingClientRect();
            if (r.height > 0 && r.bottom > hostTop + 1) {
              anchor0 = r.top + st;
              anchorEl = el;
              break;
            }
          }
        }
      } catch {
        /* 哨兵读取失败 → 本批无补偿，残差由 anchor-comp 兜底 */
      }

      view.dispatch(
        view.state.tr.setMeta(cvIntrinsicKey, { type: "prewarm", from, to })
      );
      // R7 Fix-B v3（同步化）：dispatch 后同任务内强制同步布局（读 rect）
      // 量高度与哨兵差值，立即补写 scrollTop——浏览器只 paint 最终态
      //（变现+补偿一起提交），零帧可见窗口。v2 的单 rAF 仍不够：rAF 回调
      // 按注册序执行，探针/其他帧循环先注册先跑，会在补偿前采样到位移
      //（r7fixb2 臂：位移帧与补偿帧错开 1-3 帧）；同步化彻底消除该竞态。
      // 布局代价不变（rAF 量测同样强制布局），只是从下一帧挪回本 idle 槽。
      {
        try {
          if (gen !== prewarmGen) return;
          if (!view.dom.isConnected || view.state.doc !== doc0) {
            abort(view.dom.isConnected ? "文档被编辑" : "实例销毁");
            return;
          }
          const tM0 = performance.now();
          let lastDone = fromK - 1;
          for (let j = fromK; j < toK; j++) {
            lastDone = j; // 不可量测的块（widget/空宽）也算处理过，防游标卡死
            const el = view.nodeDOM(posOf[order[j]]) as HTMLElement | null;
            if (!el || el.nodeType !== 1) continue;
            const r = el.getBoundingClientRect();
            if (r.width === 0) continue;
            const node = doc0.child(order[j]);
            if (noteCvSize(hashNode(node), r.width, el.offsetHeight)) learned++;
            if (
              performance.now() - tM0 > PREWARM_MEASURE_BUDGET_MS &&
              j + 1 < toK
            ) {
              break;
            }
          }
          k = lastDone + 1;
          const elapsed = performance.now() - tM0;
          chunk = nextChunkSize(chunk, elapsed, PREWARM_MEASURE_BUDGET_MS);
          batches++;
          scrollCount("prewarm.chunk");
          const now = performance.now();
          if (now - lastEmitAt >= 800) {
            lastEmitAt = now;
            scrollEmit(
              "prewarm.chunk",
              `预热推进 ${k}/${order.length} 块（批 ${batches}，本批 ${toK - fromK} 块 ${Math.round(elapsed)}ms，下批 ${chunk}）`,
              {
                data: {
                  cursor: k,
                  blocks: order.length,
                  batches,
                  chunk,
                  ms: Math.round(now - t0),
                },
              }
            );
          }
          // R7 Fix-B v2 哨兵差值补偿：重读视口顶块 docTop，与 anchor0 的差
          // 即本批上方内容净位移（含断批块与任何装饰引起的上方变化），同帧
          // 补写 scrollTop，视口画面静止。恢复梯子（smoothJump）在位期间跳过
          // ——由梯子自己的锚块精落地收口。位移超过半屏视为哨兵失效（块重建
          // /瞬移），不补——残差由 anchor-comp 两帧确认兜底，防哨兵异常误补偿。
          if (anchor0 != null) {
            try {
              const host = dom.closest<HTMLElement>(".mditor-editor-host");
              if (host && host.dataset.smoothJump === undefined) {
                const st = host.scrollTop;
                // 同块复测（v3.1）：anchor1 必须量 anchor0 的同一块——重找
                // 「视口顶块」会在上方块变化后换块，差值掺入块间距离误量。
                let anchor1: number | null = null;
                if (anchorEl && anchorEl.isConnected) {
                  const r = anchorEl.getBoundingClientRect();
                  if (r.height > 0) anchor1 = r.top + st;
                }
                if (anchor1 == null) {
                  const hostTop = host.getBoundingClientRect().top;
                  for (const el of dom.children) {
                    const r = (el as HTMLElement).getBoundingClientRect();
                    if (r.height > 0 && r.bottom > hostTop + 1) {
                      anchor1 = r.top + st;
                      break;
                    }
                  }
                }
                if (anchor1 != null) {
                    const comp = prewarmAnchorComp(
                      anchor0,
                      anchor1,
                      PREWARM_COMP_MAX
                    );
                    if (comp !== 0) {
                      noteScrollWrite("prewarm-comp");
                      host.scrollTop += comp;
                      scrollCount("prewarm.comp");
                    }
                  }
              }
            } catch {
              /* 补偿失败由 anchor-comp 兜底 */
            }
          }
          scheduleIdle(step);
        } catch {
          scheduleIdle(step);
        }
      }
    } catch {
      /* 单步失败：预热是尽力而为，视口学习兜底 */
    }
  };
  scheduleIdle(step);
}

/* -------------------------------------------------------------------------- */
/* R14：上滚带高度预取（大文档「初次向上滚动页面抖动、下滑不会」根修）           */
/* -------------------------------------------------------------------------- */
// 根因（r14 基线探针 perf/results/r14-upjitter-1794566041583.json，1MB 档
// 跳 90% 慢滚上 4800px vs 跳 30% 慢滚下 4800px）：
//   * up 臂 31 个跳位帧（残差 -120px = 整个滚轮步长被吃掉）、下方变现 0；
//     down 臂 5 帧（噪声级）。不对称 = 上滚结构性。
//   * aboveDeltas 实锤：视口顶上方 900~1250px（浏览器渲染窗）冷块变现，
//     dh -24~-34（段落收缩）/ +169/+321（大块生长），同帧成批 → 视口内容
//     整体平移；滚动进行中 anchor-comp 不参与（运动帧不补偿），全部以可见
//     抖动落地，静止后两帧确认补偿（23 次）= 位移帧与补偿帧错开的抽搐。
//   * 二次上滚更差（55 帧）：未学块 remembered size 驱逐↔恢复往返（±23.6
//     成对，cvMemory 头注 H1/H2 机制）+ 行内公式首渲。
//   * 冷因：高度表从不在滚动路径上及时覆盖上方——prewarm 先下后上（上方
//     phase③ 最后）且滚动中让路（G6）；视口学习只挂文档变化不挂滚动；
//     装饰缺位时占位回落 CSS 的 3em。
//
// 根修（对齐 blockPreMount R13「带内预取永远早于到达」纪律，行内/块级公式
// 侧同款哲学搬到 c-v 通用块）：
//   * 滚动驱动 sweep + idle 双侧轮询：视口方向前方预测带
//     （WARM_BAND_PX + 最近步进余量，> 实测渲染窗 1250px）内的未学块在
//     到达前量高学表；装饰（intrinsic 占位 = 真实高度）经目标切片派发
//     落地 → 浏览器渲染窗变现 delta≈0。
//   * 量测走**克隆量测尺**（cv-warm-ruler）：候选块 cloneNode 进
//     .mditor-milkdown 下的隐形容器（带 ProseMirror 类命中同排版上下文——
//     同字体/同宽/同后代选择器；global.css 强制其内克隆 c-v:visible）量
//     offsetHeight。编辑器文档树零改动、零派发、零布局扰动——dispatch 路线
//     （measure-slice 强制 visible）实测 1MB 档每批 ~160ms（装饰对账 +
//     强制重排，61 批 9.7s，r14-attrib 轮），滚动帧内不可行；克隆尺每块
//     ~0.1-1ms（只排版克隆子树）。
//   * 纪律：帧预算 6ms（首块必量）+ 单帧块数上限；字体未就绪不量（P0-3
//     fallback 度量防污染）；sv 模式/恢复梯子在飞让位；绝不在输入回调里
//     同步量测（sweep 在 rAF 里）；尺是 app 自有 DOM（PM 只辖
//     .ProseMirror 子树），不写 PM 管辖 DOM。
// 移除路径：删除本段 + 插件 view() 里 armCvWarm/disarmCvWarm 两行 +
// global.css 的 .cv-warm-ruler 段。

interface CvWarmStats {
  /** 滚动驱动 sweep 帧数与 scroll 事件驱动次数。 */
  sweeps: number;
  scrollMarks: number;
  /** idle 轮询帧数与 idle 路径量到的块数。 */
  idleSweeps: number;
  idleMeasured: number;
  /** 滚动路径量到的块数与克隆量测耗时（ms：累计/最坏/最近 64 块）。 */
  measured: number;
  cloneMsTotal: number;
  cloneMsMax: number;
  lastCloneMs: number[];
  /** 学得块高的装饰落地派发次数（rebuild-slice 目标切片，防抖合并）。 */
  decoDispatched: number;
  /** cvdeco-comp 补偿写入次数与累计量（绝对值 px）。 */
  compCount: number;
  compPx: number;
  /** 帧预算/块数上限截断（带内仍有候选 → 续帧）。 */
  capped: number;
  /** 让位跳过（smoothJump 在飞/字体未就绪/rich 隐藏）。 */
  skipped: number;
}

const warmStats: CvWarmStats = {
  sweeps: 0,
  scrollMarks: 0,
  idleSweeps: 0,
  idleMeasured: 0,
  measured: 0,
  cloneMsTotal: 0,
  cloneMsMax: 0,
  lastCloneMs: [],
  decoDispatched: 0,
  compCount: 0,
  compPx: 0,
  capped: 0,
  skipped: 0,
};

/** 预测带宽：必须大于浏览器渲染窗（r14 实测 1MB 档 aboveDeltas dist 上限
 *  1254px），保证预取先于浏览器变现到达；步进余量另计（快滚扩带）。 */
const WARM_BAND_PX = 1600;
/** 单帧量测预算（ms，首块必量）与单帧量测块数硬上限。 */
const WARM_FRAME_BUDGET_MS = 6;
const WARM_MAX_BLOCKS = 12;
/** idle 轮询间隔：有活干 300ms 连续清，带清零后指数退避到此上限。 */
const WARM_IDLE_MIN_MS = 300;
const WARM_IDLE_MAX_MS = 2500;

/** 活跃实例（插件 view() 武装 / destroy 解除；仅 cv 档注册本插件）。 */
let warmView: EditorView | null = null;
let warmHooked = false;
let warmRaf: number | null = null;
let warmIdleTimer: number | null = null;
let warmIdleRaf: number | null = null;
let warmIdleDelayMs = WARM_IDLE_MIN_MS;
let warmDir: 0 | 1 | -1 = 0;
/** 最近 5 次输入步进的最大值（对齐 blockPreMount stepMargin 语义）。 */
const warmSteps: number[] = [];
let warmStepMargin = 0;
let warmTouchY: number | null = null;
/** 宿主 scrollTop 差分基线（scroll 事件推方向；null = 首事件只建基线）。 */
let warmLastScrollTop: number | null = null;
/** 量测尺（懒建；arm/disarm 生命周期外常驻也无碍——host 重建即失效，
 *  disarm 顺手拆除）。 */
let warmRuler: HTMLDivElement | null = null;

function findWarmHost(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".mditor-editor-host");
}

/** rich 编辑面可见门（sv 模式实例常驻但 hidden——隐藏子树 gBCR 全 0，
 *  量测会污染高度表；与 blockPreMount richVisible 同款）。 */
function warmRichVisible(host: HTMLElement): boolean {
  const m = host.querySelector<HTMLElement>(":scope > .mditor-milkdown");
  return !!m && !m.hidden;
}

function warmNoteStep(px: number): void {
  if (px <= 0) return;
  warmSteps.push(px);
  if (warmSteps.length > 5) warmSteps.shift();
  warmStepMargin = Math.min(2400, Math.max(...warmSteps));
}

/** 视口顶第一个 bottom > hostTop 的孩子索引（二分；孩子按文档序 rect 单调）。 */
function warmAnchorIdx(kids: HTMLCollection, hostTop: number): number {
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
  return found;
}

/** 量测尺：.mditor-milkdown 下的隐形容器，带 ProseMirror 类命中同排版
 *  （后代选择器全部形如 .mditor-milkdown .ProseMirror p —— 尺内克隆拿到
 *  与原位一致的字体/行高/边距/表格样式；宽度由调用方按候选块实宽设置，
 *  换行一致）。强制 c-v:visible 的覆盖在 global.css 的 .cv-warm-ruler 段。 */
function ensureWarmRuler(): HTMLDivElement | null {
  if (warmRuler && warmRuler.isConnected) return warmRuler;
  const milk = document.querySelector<HTMLElement>(".mditor-editor-host > .mditor-milkdown");
  if (!milk) return null;
  const ruler = document.createElement("div");
  ruler.className = "ProseMirror cv-warm-ruler";
  milk.appendChild(ruler);
  warmRuler = ruler;
  return ruler;
}

/** 克隆量测：候选块 clone 进尺内量 offsetHeight（与 learnVisibleSizes 同
 *  度量口径，空块 h=0 也入表——否则永不入表会被逐帧重克隆），学进高度
 *  表。尺内布局自成子树——编辑器文档零扰动。 */
function warmMeasureByClone(el: Element, node: PMNode, widthPx: number): boolean {
  const ruler = ensureWarmRuler();
  if (!ruler) return false;
  const t0 = performance.now();
  try {
    ruler.style.width = `${Math.max(1, Math.round(widthPx))}px`;
    const clone = el.cloneNode(true);
    ruler.replaceChildren(clone);
    const h = (clone as HTMLElement).offsetHeight;
    const w = (clone as HTMLElement).offsetWidth || ruler.offsetWidth;
    const learned = w > 0 && noteCvSize(hashNode(node), w, h);
    const dt = Math.round((performance.now() - t0) * 10) / 10;
    warmStats.cloneMsTotal += dt;
    if (dt > warmStats.cloneMsMax) warmStats.cloneMsMax = dt;
    warmStats.lastCloneMs.push(dt);
    if (warmStats.lastCloneMs.length > 64) warmStats.lastCloneMs.shift();
    return learned;
  } catch {
    return false;
  } finally {
    try {
      ruler.replaceChildren(); // 立即清空：不积累尺内布局成本
    } catch {
      /* never throw */
    }
  }
}

/** 已学待装饰的块区间队列（每块一条 [from,to)；防抖分簇派发）。
 *  三条实测教训（r14-attrib / r14-ruler2 / r14-ruler3 轮）：
 *   * 不走 scheduleRebuild（整树分片重建）——idle 持续学块会不断重启整树
 *     序列（1MB 档单派发 ~70ms × 数百片 × 反复重启 = 主线程机枪）；
 *   * 不做跨行程大并集——并集窗口随行程涨到数百块，一次派发重写全部
 *     style attr + 大面积重排（p95 秒级长帧）；
 *   * 上方向块高变化的位移**必须同帧补偿**——视口上方任何高度变化都平
 *     移视口内容（与浏览器变现同物理），派发后同任务读哨兵差值补写
 *     scrollTop（R7 Fix-B v3 同步化纪律：dispatch → flush → 补偿 → paint，
 *     零帧可见窗口）。
 *  分簇：相交区间合并成簇，单簇 ≤WARM_DECO_MAX_BLOCKS 块，每防抖拍派
 *  优先簇（上滚 = 大 pos 先——近视口先落地，变现顺序一致），余簇续拍。 */
const warmDecoQueue: { from: number; to: number }[] = [];
let warmDecoTimer: number | null = null;
/** 装饰派发防抖（ms）：滚过一簇块的写入合并成一拍。 */
const WARM_DECO_DEBOUNCE_MS = 350;
/** 单拍派发的块数上限（派发重写 style + 重排的失效面预算）。 */
const WARM_DECO_MAX_BLOCKS = 24;
/** 队列容量上限（防御性：超出丢弃最旧——装饰缺失由编辑停顿整树重建兜底）。 */
const WARM_DECO_QUEUE_CAP = 512;
/** 派发补偿限幅（单拍簇的高度差和；低于 3000px 瞬移防护线）。 */
const WARM_DECO_COMP_MAX = 2000;
/** 自写补偿（cvdeco-comp）的 scroll 事件抑制窗（ms）。 */
const WARM_SELF_WRITE_MATCH_MS = 250;
let warmPendingSelfWrite: { top: number; at: number } | null = null;

/** 运行期开关（window.__cvBandWarmCfg = { on: false } 关闭；测量基线臂
 *  专用，对齐 blockPreMount __blockPreMountCfg 惯例）。 */
function warmCfgOn(): boolean {
  try {
    const c = (window as unknown as { __cvBandWarmCfg?: { on?: boolean } }).__cvBandWarmCfg;
    return c?.on !== false;
  } catch {
    return true;
  }
}

function warmScheduleDeco(from: number, to: number): void {
  if (!warmCfgOn()) return;
  if (warmDecoQueue.length >= WARM_DECO_QUEUE_CAP) warmDecoQueue.shift();
  warmDecoQueue.push({ from, to });
  if (warmDecoTimer != null) return;
  warmDecoTimer = window.setTimeout(warmDecoTick, WARM_DECO_DEBOUNCE_MS);
}

function warmDecoTick(): void {
  warmDecoTimer = null;
  const view = warmView;
  if (!warmCfgOn()) {
    warmDecoQueue.length = 0;
    return;
  }
  if (!view || !view.dom.isConnected || warmDecoQueue.length === 0) return;
  const host = findWarmHost();
  if (!host) return;
  // 相交分簇（按 from 排序后线性合并；每簇记录块数）。
  const sorted = [...warmDecoQueue].sort((a, b) => a.from - b.from);
  const clusters: { from: number; to: number; blocks: number }[] = [];
  for (const r of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && r.from <= last.to) {
      last.to = Math.max(last.to, r.to);
      last.blocks++;
    } else {
      clusters.push({ from: r.from, to: r.to, blocks: 1 });
    }
  }
  // 优先簇选择：上滚大 pos 先（近视口先落地）；每拍块数预算内多簇可派。
  const up = warmDir === -1;
  clusters.sort((a, b) => (up ? b.from - a.from : a.from - b.from));
  // 哨兵 0：视口顶块 docTop（派发簇整体在视口带外，锚不在簇内；同块复测）。
  let anchor0: number | null = null;
  let anchorEl: Element | null = null;
  {
    const hostTop = host.getBoundingClientRect().top;
    const kids = view.dom.children;
    const ai = warmAnchorIdx(kids, hostTop);
    if (ai >= 0) {
      const r = kids[ai].getBoundingClientRect();
      if (r.height > 0) {
        anchor0 = r.top + host.scrollTop;
        anchorEl = kids[ai];
      }
    }
  }
  let budget = WARM_DECO_MAX_BLOCKS;
  const rest: { from: number; to: number }[] = [];
  for (const c of clusters) {
    if (c.blocks <= budget) {
      budget -= c.blocks;
      try {
        view.dispatch(
          view.state.tr.setMeta(cvIntrinsicKey, { type: "rebuild-slice", from: c.from, to: c.to })
        );
        warmStats.decoDispatched++;
      } catch {
        /* 单簇失败：该簇块留在队列外由整树重建兜底（不重试防死循环） */
      }
    } else {
      rest.push(c);
    }
  }
  warmDecoQueue.length = 0;
  // 预算内派不完的簇拆回单块区间续拍（下次防抖拍再派）。doc 可能已被编辑
  // ——updateSlice 对任意区间都安全，这里只为恢复排队粒度。
  if (rest.length > 0) {
    for (const c of rest) {
      try {
        view.state.doc.forEach((node, offset) => {
          if (offset >= c.to || offset + node.nodeSize <= c.from) return;
          if (warmDecoQueue.length < WARM_DECO_QUEUE_CAP) {
            warmDecoQueue.push({ from: offset, to: offset + node.nodeSize });
          }
        });
      } catch {
        if (warmDecoQueue.length < WARM_DECO_QUEUE_CAP) {
          warmDecoQueue.push({ from: c.from, to: c.to });
        }
      }
    }
    if (warmDecoTimer == null) {
      warmDecoTimer = window.setTimeout(warmDecoTick, WARM_DECO_DEBOUNCE_MS);
    }
  }
  // 哨兵 1 + 同步补偿：本拍全部派发的区间高度变化净位移一次补齐（同任务
  // paint 前提交）。恢复梯子在飞让位（残余交梯子收尾后的 anchor-comp）。
  if (
    anchor0 != null &&
    anchorEl &&
    anchorEl.isConnected &&
    host.dataset.smoothJump === undefined
  ) {
    try {
      const r = anchorEl.getBoundingClientRect(); // flush：派发后的新占位生效
      if (r.height > 0) {
        const comp = prewarmAnchorComp(anchor0, r.top + host.scrollTop, WARM_DECO_COMP_MAX);
        if (comp !== 0) {
          warmPendingSelfWrite = { top: host.scrollTop + comp, at: performance.now() };
          noteScrollWrite("cvdeco-comp");
          host.scrollTop += comp;
          scrollCount("cvdeco.comp");
          warmStats.compCount++;
          warmStats.compPx += Math.abs(comp);
        }
      }
    } catch {
      /* 补偿失败：残差交 anchor-comp 兜底 */
    }
  }
}

/** 带内未学块扫描与克隆量测（sweep/idle 共用）。
 *  dir=-1 只扫上方带（上滚前方）；dir=1 只扫下方带；dir=0 双侧（idle）。
 *  返回 {measured, capped}：capped = 带内仍有候选（扫描窗满/预算截断）。 */
function warmFrame(kind: "scroll" | "idle"): { measured: number; capped: boolean } {
  const view = warmView;
  if (!view || !view.dom.isConnected || !warmCfgOn()) return { measured: 0, capped: false };
  const host = findWarmHost();
  if (!host || !warmRichVisible(host)) return { measured: 0, capped: false };
  // 恢复梯子/平滑跳转在飞：让位（idle 稍后补——装饰重建会打断梯子判据）。
  if (host.dataset.smoothJump !== undefined) {
    warmStats.skipped++;
    return { measured: 0, capped: false };
  }
  // 字体未就绪不量（P0-3：fallback 度量会整批污染高度表）。
  if (!cvFontsReady) {
    warmStats.skipped++;
    return { measured: 0, capped: false };
  }
  if (kind === "scroll") warmStats.sweeps++;
  else warmStats.idleSweeps++;
  const t0 = performance.now();
  const hostRect = host.getBoundingClientRect();
  const kids = view.dom.children;
  const n = kids.length;
  if (n === 0) return { measured: 0, capped: false };
  const ai = warmAnchorIdx(kids, hostRect.top);
  if (ai < 0) return { measured: 0, capped: false };
  const band = WARM_BAND_PX + warmStepMargin;
  const dir: -1 | 0 | 1 = kind === "scroll" ? (warmDir === 0 ? 0 : (warmDir as 1 | -1)) : 0;

  /** 孩子 el → 顶层块定位（widget/内层元素/异常 → null；posAtDOM 精确映射，
   *  learnVisibleSizes topLevelNodeOf 同款）。 */
  const locateBlock = (el: Element): { pos: number; node: PMNode } | null => {
    try {
      const $p = view.state.doc.resolve(view.posAtDOM(el, 0));
      if ($p.depth < 1) return null;
      const nodePos = $p.before(1);
      if (view.nodeDOM(nodePos) !== el) return null;
      return { pos: nodePos, node: $p.node(1) };
    } catch {
      return null;
    }
  };
  /** 候选判定（**纯读**，不写 DOM）：非顶层块/已装饰/已学 → null（零成本
   *  跳过，**不占预算**，否则已学的近视口块会把帧预算烧光，带深处未学块
   *  永远轮不到——r14-ab 首轮 measured=87 ≪ 到达率 ~170 的饥饿实锤）；
   *  未学块返回定位（pos/node 供阶段二量测与装饰排程）。 */
  const candidateOf = (el: Element): { pos: number; node: PMNode } | null => {
    if (el.classList.contains("ProseMirror-widget")) return null;
    const style = el.getAttribute("style") ?? "";
    if (style.includes("contain-intrinsic-size") || style.includes("content-visibility")) {
      return null;
    }
    const loc = locateBlock(el);
    if (loc == null || cvSizeFor(hashNode(loc.node)) != null) return null;
    return loc;
  };
  /** 执行量测（**写**）：克隆入表 + 排装饰 + 计账。学不进（异常几何）计入
   *  attempts 防逐帧重克隆。 */
  const measureOne = (el: Element, widthPx: number, loc: { pos: number; node: PMNode }): void => {
    if (!warmMeasureByClone(el, loc.node, widthPx)) {
      attempts++; // noLearn：占预算（防无界重克隆）
      return;
    }
    warmScheduleDeco(loc.pos, loc.pos + loc.node.nodeSize);
    warmStats.measured++;
    attempts++;
    measured++;
    if (kind === "idle") warmStats.idleMeasured++;
  };

  let measured = 0;
  let attempts = 0;
  let capped = false;
  const runBand = (order: "up" | "down"): void => {
    // 停量守卫按 attempts（真正量过的候选数）计。
    const shouldStop = (): boolean =>
      attempts >= WARM_MAX_BLOCKS || (attempts > 0 && performance.now() - t0 >= WARM_FRAME_BUDGET_MS);
    // 两阶段（lazyInlineMath 同款读写分离纪律，R14 审查落地）：阶段一纯读
    // gBCR 收集带内候选（≤预算，宽度一并缓存）——克隆写 DOM 会使布局
    // dirty，交替读写会把每次克隆后的候选 gBCR 都变成强制 flush（O(候选)
    // 次/帧）；阶段二统一克隆量测（写后不再读文档 gBCR，尺内布局自成子树）。
    const cands: { el: Element; width: number; loc: { pos: number; node: PMNode } }[] = [];
    let bandCapped = false;
    const collect = (el: Element, width: number): void => {
      const loc = candidateOf(el);
      if (loc != null) cands.push({ el, width, loc });
    };
    if (order === "up") {
      for (let i = ai - 1; i >= 0; i--) {
        const el = kids[i];
        const r = el.getBoundingClientRect();
        if (r.height === 0 || r.width === 0) continue; // 无布局信息（隐藏子树）
        if (r.bottom <= hostRect.top - band) break; // 越出预测带
        collect(el, r.width);
        if (cands.length >= WARM_MAX_BLOCKS) {
          bandCapped = true; // 带内仍有候选 → 续帧
          break;
        }
      }
    } else {
      let i = ai;
      while (i < n && kids[i].getBoundingClientRect().top < hostRect.bottom) i++;
      for (; i < n; i++) {
        const el = kids[i];
        const r = el.getBoundingClientRect();
        if (r.height === 0 || r.width === 0) continue;
        if (r.top >= hostRect.bottom + band) break;
        collect(el, r.width);
        if (cands.length >= WARM_MAX_BLOCKS) {
          bandCapped = true;
          break;
        }
      }
    }
    // 阶段二：统一量测（写）；时钟守卫在此生效（读循环无重活无需守卫）。
    for (const c of cands) {
      measureOne(c.el, c.width, c.loc);
      if (shouldStop()) {
        capped = true;
        return;
      }
    }
    if (bandCapped) {
      capped = true;
      return;
    }
  };
  // 上带优先（上滚是抖动主剖面）；idle 双侧（上先）。
  if (dir !== 1) runBand("up");
  if (dir !== -1 && attempts < WARM_MAX_BLOCKS) runBand("down");
  if (capped) warmStats.capped++;
  return { measured, capped };
}

function warmSchedule(): void {
  if (warmRaf != null) return;
  warmRaf = window.requestAnimationFrame(() => {
    warmRaf = null;
    const { capped } = warmFrame("scroll");
    if (capped) warmSchedule();
  });
}

function warmScheduleIdle(delayMs: number): void {
  if (warmIdleTimer != null || warmIdleRaf != null) return;
  warmIdleDelayMs = Math.max(WARM_IDLE_MIN_MS, Math.min(WARM_IDLE_MAX_MS, delayMs));
  warmIdleTimer = window.setTimeout(() => {
    warmIdleTimer = null;
    warmIdleRaf = window.requestAnimationFrame(() => {
      warmIdleRaf = null;
      const { measured, capped } = warmFrame("idle");
      const delay = measured > 0 || capped ? WARM_IDLE_MIN_MS : warmIdleDelayMs * 2;
      warmScheduleIdle(delay);
    });
  }, warmIdleDelayMs);
}

function warmHookOnce(): void {
  if (warmHooked) return;
  warmHooked = true;
  const mark = (dir: 0 | 1 | -1, step: number): void => {
    warmDir = dir;
    if (step > 0) warmNoteStep(step);
    warmSchedule();
    warmScheduleIdle(WARM_IDLE_MIN_MS);
  };
  window.addEventListener(
    "wheel",
    (e: WheelEvent) => {
      if (!warmView) return;
      mark(e.deltaY > 0 ? 1 : e.deltaY < 0 ? -1 : 0, Math.abs(e.deltaY));
    },
    { capture: true, passive: true }
  );
  window.addEventListener(
    "touchmove",
    (e: TouchEvent) => {
      if (!warmView) return;
      const y = e.touches[0]?.clientY;
      if (y === undefined) return;
      if (warmTouchY !== null && y !== warmTouchY) {
        mark(warmTouchY > y ? 1 : -1, Math.abs(y - warmTouchY));
      }
      warmTouchY = y;
    },
    { capture: true, passive: true }
  );
  const resetTouch = (): void => {
    warmTouchY = null;
  };
  window.addEventListener("touchend", resetTouch, { capture: true, passive: true });
  window.addEventListener("touchcancel", resetTouch, { capture: true, passive: true });
  // R13 blockPreMount 同款：滚动条拖拽/键滚/程序化滚动的公共信号是宿主滚动
  // 体的 scroll 事件（capture 挂 window——scroll 不冒泡）。自写补偿
  // （cvdeco-comp）的 scroll 事件按登记期望值吞掉（不驱动、不污染方向/步进）。
  window.addEventListener(
    "scroll",
    (e: Event) => {
      if (!warmView) return;
      const host = findWarmHost();
      if (!host) return;
      const t = e.target;
      if (t !== host && t !== document && t !== document.scrollingElement) return;
      const y = host.scrollTop;
      const now = performance.now();
      if (
        warmPendingSelfWrite &&
        now - warmPendingSelfWrite.at < WARM_SELF_WRITE_MATCH_MS &&
        Math.abs(y - warmPendingSelfWrite.top) <= 2
      ) {
        warmPendingSelfWrite = null;
        return;
      }
      if (warmLastScrollTop === null) {
        warmLastScrollTop = y;
        return;
      }
      const dy = y - warmLastScrollTop;
      warmLastScrollTop = y;
      if (dy === 0) return;
      warmDir = dy > 0 ? 1 : -1;
      warmNoteStep(Math.abs(dy));
      warmStats.scrollMarks++;
      warmSchedule();
      warmScheduleIdle(WARM_IDLE_MIN_MS);
    },
    { capture: true, passive: true }
  );
  try {
    (window as unknown as Record<string, unknown>).__cvBandWarmStats = () => ({ ...warmStats });
  } catch {
    /* never throw */
  }
}

function armCvWarm(view: EditorView): void {
  warmView = view;
  warmDir = 0;
  warmLastScrollTop = null;
  warmPendingSelfWrite = null;
  warmHookOnce();
  // H4：开档/恢复落位后无输入窗口——idle 双侧带在用户第一滚之前清零
  //（恢复梯子在飞时 warmFrame 让位，梯子收尾后轮询自然接管）。
  warmScheduleIdle(WARM_IDLE_MIN_MS);
}

function disarmCvWarm(): void {
  warmView = null;
  if (warmRaf != null) {
    window.cancelAnimationFrame(warmRaf);
    warmRaf = null;
  }
  if (warmIdleTimer != null) {
    window.clearTimeout(warmIdleTimer);
    warmIdleTimer = null;
  }
  if (warmIdleRaf != null) {
    window.cancelAnimationFrame(warmIdleRaf);
    warmIdleRaf = null;
  }
  warmIdleDelayMs = WARM_IDLE_MIN_MS;
  if (warmDecoTimer != null) {
    window.clearTimeout(warmDecoTimer);
    warmDecoTimer = null;
  }
  warmDecoQueue.length = 0;
  warmPendingSelfWrite = null;
  if (warmRuler) {
    try {
      warmRuler.remove();
    } catch {
      /* never throw */
    }
    warmRuler = null;
  }
}

/** 仅供测试（jsdom 无布局，量测数值路径由探针覆盖；此处暴露内部件供
 *  DOM 契约测试：尺挂载点/类名/清空纪律/重建）。 */
export function __cvWarmInternalsForTest(): {
  ensureRuler: () => HTMLDivElement | null;
  measureByClone: (el: Element, node: PMNode, widthPx: number) => boolean;
} {
  return { ensureRuler: ensureWarmRuler, measureByClone: warmMeasureByClone };
}

/** 仅供测试。 */
export function __resetCvWarmForTest(): void {
  disarmCvWarm();
  warmSteps.length = 0;
  warmStepMargin = 0;
  warmStats.sweeps = 0;
  warmStats.scrollMarks = 0;
  warmStats.idleSweeps = 0;
  warmStats.idleMeasured = 0;
  warmStats.measured = 0;
  warmStats.cloneMsTotal = 0;
  warmStats.cloneMsMax = 0;
  warmStats.lastCloneMs.length = 0;
  warmStats.decoDispatched = 0;
  warmStats.compCount = 0;
  warmStats.compPx = 0;
  warmStats.capped = 0;
  warmStats.skipped = 0;
}
