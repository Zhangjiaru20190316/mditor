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
//   1. 加载后空闲预热（startCvPrewarm）：视口优先、先下后上，按时间预算
//      分批用克隆量测尺量高记表（R15 起零 PM 派发零强制渲染——旧「visible
//      批 + 哨兵补偿」链的三宗罪见 runPrewarm 头注）；大跳转落位后以新视
//      口带自动重排序；等 webfont 上屏后开量。
//   2. 视口学习（plugin view）：文档变化/滚动后节流量取视口带内已渲染块
//      的真实高度（二分定位，O(log n + k)），持续修正。
//   3. 会话级内容寻址表（Map<hash,{w,h}>）：键 = FNV-1a(node 类型 + 文本)，
//      同内容任何位置同高度；跨编辑器重建存活（内存守护 recreate 后无需
//      重新预热）。
//   4. R14 带内高度预取（armCvWarm）：滚动方向前方预测带 + idle 双侧带的
//      未学块克隆量测（cv-warm-ruler 隐形尺，零布局扰动；R15 起量测含行内
//      公式终态化——缓存真身/锁盒/缺则不入表），装饰经目标切片
//      （rebuild-slice 拆平分段派发 + 段级同步补偿）落地：上方带在用户到
//      达前从未被覆盖，浏览器渲染窗（≈1250px）变现 3em↔真实高度差直接平
//      移视口（r14 基线 up 31-55 跳位帧 vs down 5）；带内先学后到 = 变现
//      delta≈0。见文末 R14/R15 段。
// 纪律：绝不直接写 PM 管辖 DOM（decoration 是 PM 官方通道）；全入口
// try/catch；预热分块让出主线程；表容量有上限。

import { Plugin, PluginKey } from "@milkdown/prose/state";
import type { Transaction } from "@milkdown/prose/state";
import { ReplaceStep } from "@milkdown/prose/transform";
import { Decoration, DecorationSet } from "@milkdown/prose/view";
import type { EditorView } from "@milkdown/prose/view";
import type { Node as PMNode } from "@milkdown/prose/model";
import { $prose } from "@milkdown/utils";
import {
  scrollCount,
  scrollEmit,
  noteScrollWrite,
  noteExpectedScrollWrite,
  matchExpectedScrollWrite,
} from "./scrollDebug";
import { peekCached, renderToStringCached } from "./katexCache";
import { inlineBoxFor, prioritizeRestoreBandMath } from "./lazyInlineMath";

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

function buildDecos(doc: PMNode): DecorationSet {
  const decos: Decoration[] = [];
  doc.forEach((node, offset) => {
    const size = cvSizeFor(hashNode(node));
    if (!size) return;
    decos.push(
      Decoration.node(offset, offset + node.nodeSize, {
        style: intrinsicStyleOf(size.w, size.h),
      })
    );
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
  | { type: "rebuild-end" };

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
    init: (_, state) => buildDecos(state.doc),
    apply(tr, decos, _oldState, newState) {
      const meta = tr.getMeta(cvIntrinsicKey) as CvMeta | undefined;
      if (meta) {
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
        return buildDecos(newState.doc);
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
          return buildDecos(newState.doc);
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

/** R16 fix-3：恢复落位场景的预热序——「上方优先」。先下后上（prewarmOrder
 *  ②③）的设计依据是「下方块变现不推移视口内容」（安全区先走），但它与
 *  「恢复落位后第一个动作就是向上滚」的用户动线正相反：上方带永远最后被
 *  学，首滚撞冷带裸变现（r16-firstup 主臂 A vs B：立即滚 Σ1366 vs 等
 *  预热 Σ590，冷带时序实锤；A 臂 prewarm.yield 40 次——整个滚动期预热
 *  停摆，上方带靠滚动中 sweep 追赶）。恢复落位语义=用户正读此处、上方是
 *  来路：视口带 → 上方由近及远 → 向下收尾。纯函数对称导出（测试引用）。 */
export function prewarmOrderAboveFirst(
  total: number,
  bandStart: number,
  bandEnd: number
): number[] {
  const bs = Math.max(0, Math.min(total, bandStart));
  const be = Math.max(bs, Math.min(total, bandEnd));
  const order: number[] = [];
  for (let i = bs; i < be; i++) order.push(i); // ① 视口带（恢复落点）
  for (let i = bs - 1; i >= 0; i--) order.push(i); // ② 向上到文首（由近到远）
  for (let i = be; i < total; i++) order.push(i); // ③ 向下到文末
  return order;
}

/** 批大小自适应（纯函数；R15 预热改克隆尺后生产路径不再分批派发，本族
 *  导出仅测试引用）：量测耗时 < 预算一半 → 翻倍提效；超预算 → 减半让出；
 *  其余保持。夹取 [PREWARM_MIN_CHUNK, PREWARM_MAX_CHUNK]。 */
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
 * ③ 视口上方由近到远收尾。R15 起量测全部走克隆量测尺（零 PM 派发、零强
 * 制 visible、零滚动容器写入——上方位移唯一来源 pin 落地由 warmDecoTick
 * 段级同步补偿兜底）；单步量测超 8ms 断批让出。开量前等 webfont（上限
 * 3s）。文档被编辑 → 中止（视口学习自然覆盖）；实例销毁 → 中止；新预热
 * 启动（含大跳转重排序）→ 旧循环让位。
 */
export function startCvPrewarm(
  view: EditorView,
  resequence = false,
  aboveFirst = false
): void {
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
    // 覆盖率快路径：会话内已量过（重复打开同一文档）→ 不再预热。重排序
    // 来源（R15 审查 P2）跳过——未学的 5% 可能恰集中在新视口带，正是重排
    // 要优先覆盖的目标（unlearnedOrder 会自然跳过已学块，全已知时瞬时完成）。
    if (!resequence) {
      let known = 0;
      for (let i = 0; i < total; i++) {
        if (cvSizeFor(hashNode(doc0.child(i)))) known++;
      }
      if (known / total >= 0.95) return;
    }
    void runPrewarm(view, gen, dom, doc0, total, posOf, aboveFirst);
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
  posOf: number[],
  aboveFirst = false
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
  const orderAll = aboveFirst
    ? prewarmOrderAboveFirst(total, band.start, band.end)
    : prewarmOrder(total, band.start, band.end);
  // R5 Fix-C：只学冷块——高度表命中的块跳过（切标签回已知文档时预热瞬时
  // 完成，不重测过渡瞬态）。宽度漂移（窗口 resize）的陈旧值由视口学习持
  // 续修正；内容编辑改变 hash 自然落回冷块。
  const { order } = unlearnedOrder(doc0, orderAll, band.start, band.end);

  // R15 根修：预热不再走「rebuild 派发强制 content-visibility:visible →
  // 原位量高 → 哨兵补偿」——那条链的三宗罪（r15 归因探针
  // perf/results/r15-attrib-*.json 实锤）：
  //  1. 每批把数十块冷块一次性变现，上方批位移达数百 px（-320/-415/-800
  //     跳变帧与 prewarm.comp 同帧出现 = 补偿值不足/哨兵换块），滚动一停
  //     （G6 500ms 窗）批次恢复即成串可见大跳；
  //  2. 变现高度是「公式占位态」高度——与后续 lazyInlineMath 渲染后的
  //     真身高差一行（±24px 成族），预热反而把错的值钉进表；
  //  3. 1MB 档每批 ~160ms 主线程长任务（r14-attrib 轮），整个滚动期与用户
  //     交错。克隆量测尺（R14）同度量 ~0.1ms/块、零派发零布局扰动——预热
  //     全面迁移到尺上：只填表 + 经 warmDecoQueue（分段派发 + 同步补偿）
  //     落装饰，上方位移的唯一来源（pin 落地）由 warmDecoTick 兜底。
  let k = 0; // order 游标（不可量测的块也越过，防卡死）
  const t0 = performance.now();
  let learned = 0;
  let deferredMath = 0; // 未入表块数（量测失败/公式预算外），见下方注释
  let lastEmitAt = 0;

  const step = (): void => {
    try {
      if (gen !== prewarmGen) return;
      if (!view.dom.isConnected) {
        scrollEmit("prewarm.abort", "预热中止：实例销毁");
        return;
      }
      if (view.state.doc !== doc0) {
        scrollEmit("prewarm.abort", "预热中止：文档被编辑");
        return;
      }
      // G6 让路：用户滚动进行中不量（克隆量测虽轻，仍让出主线程——
      // 滚动期的量测由 R14 sweep 带内预取按需接管）。
      if (prewarmShouldYield(lastUserScrollAt, performance.now())) {
        scrollCount("prewarm.yield");
        scheduleIdle(step);
        return;
      }
      if (k >= order.length) {
        const ms = Math.round(performance.now() - t0);
        scrollEmit(
          "prewarm.done",
          `预热完成（克隆尺）：新学 ${learned} 块 / 未入表 ${deferredMath} 块 / 覆盖目标 ${order.length}/${total}，${ms}ms`,
          { data: { learned, deferredMath, blocks: order.length, total, ms } }
        );
        scrollCount("prewarm.done");
        return;
      }
      const tM0 = performance.now();
      while (k < order.length) {
        const idx = order[k];
        const node = doc0.child(idx);
        const el = view.nodeDOM(posOf[idx]) as HTMLElement | null;
        k++;
        if (!el || el.nodeType !== 1) continue;
        const w = el.getBoundingClientRect().width;
        if (w === 0) continue;
        // warmMeasureByClone 返回 false 的来源（R15 v2）：尺宿主缺失 / 克隆
        // w=0 / 公式冷算预算外且无盒无缓存（FINALIZE_COLD_MAX）/ noteCvSize
        // 无变化。前三者留候选位待重试（缓存/盒表填充后收敛），不入表。
        if (warmMeasureByClone(el, node, w)) {
          learned++;
          warmScheduleDeco(posOf[idx], posOf[idx] + node.nodeSize);
        } else {
          deferredMath++;
        }
        if (
          performance.now() - tM0 > PREWARM_MEASURE_BUDGET_MS &&
          k < order.length
        ) {
          break;
        }
      }
      scrollCount("prewarm.chunk");
      const now = performance.now();
      if (now - lastEmitAt >= 800) {
        lastEmitAt = now;
        scrollEmit(
          "prewarm.chunk",
          `预热推进（克隆尺）${k}/${order.length} 块（新学 ${learned}），${Math.round(now - t0)}ms`,
          { data: { cursor: k, blocks: order.length, learned, ms: Math.round(now - t0) } }
        );
      }
      scheduleIdle(step);
    } catch {
      /* 单步失败：预热是尽力而为，视口学习/带内 sweep 兜底 */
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
  /** R16 fix-4 观测：恢复落位带内快覆盖（restore 档扫描）帧数。 */
  restoreSweeps: number;
  /** R17 fix-6 观测：覆盖窗内的装饰立即 flush 次数（量测→派发同帧接力）。 */
  restoreCoverFlushes: number;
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
  restoreSweeps: 0,
  restoreCoverFlushes: 0,
};

/** 预测带宽：必须大于浏览器渲染窗（r14 实测 1MB 档 aboveDeltas dist 上限
 *  1254px），保证预取先于浏览器变现到达；步进余量另计（快滚扩带）。
 *  R17 fix-14 负结果（已回滚）：1600→2200 的 A 轮（f14A1 Σ1785）无改善且
 *  P 族放大——带宽只扩大候选集，滚动路径的装饰落地节拍（150ms 防抖 + 24
 *  块/拍）没变，先量到也先不了 pin；扩带的额外克隆/派发反而挤压帧预算。
 *  渲染窗实为 ~2200px 级（f13A2 变现位置 dist 1941~2209）的对策应改滚动
 *  路径装饰延迟（下一轮输入），不是单边扩带。 */
const WARM_BAND_PX = 1600;
/** R16 fix-4：恢复落位带内快覆盖的专用带宽——滚动预测带（WARM_BAND_PX）
 *  只需盖过渲染窗（~1250px），落位场景覆盖到变现带观察口径的 ~2800px
 *  （r16-prealize 实锤：已装饰块变现全程零跳变，跳变全部来自未装饰块
 *  ——覆盖是唯一根治路径；落位无滚动竞争，宽带有预算余量）。 */
const WARM_RESTORE_BAND_PX = 2800;
/** R17 fix-6：恢复覆盖窗（express lane）预算族。r17baseA2 precheck 实锤：
 *  落位收尾后首滚前上方带装饰覆盖仅 15/35（r16G-A3 轮 6/17）——R16 fix-4
 *  的 rAF 覆盖链被两处节拍拖死：warmFrame 沿用滚动帧预算（6ms/12 块）+
 *  装饰派发走 150ms 防抖/8ms 拍，反应窗（~300ms）内带内覆盖完不成，未装
 *  饰块以 3em 占位裸变现（r16 终轮 recurring 跳变值 64/81.5/180.3/228.5
 *  均为 real−48 指纹）。覆盖窗内量测/派发改用恢复档预算；用户一旦真实
 *  滚动（yield）立即退回普通节拍，长帧只出现在交互前，不可见。 */
const WARM_RESTORE_FRAME_BUDGET_MS = 14;
const WARM_RESTORE_MAX_BLOCKS = 96;
const WARM_RESTORE_DECO_BUDGET_MS = 14;
const WARM_RESTORE_COVER_MS = 1200;
/** 覆盖窗截止时间戳（performance.now() 时钟；0 = 不在窗内）。 */
let restoreCoverUntil = 0;
/** 单帧量测预算（ms，首块必量）与单帧量测块数硬上限。
 *  R15：idle 路径上限单列（64）——R14 统一 12 块/拍在克隆 ~0.1ms/块的现
 *  实下预算大量闲置，3s 静置只盖了带内 1/3（r15-run2 预检 12/37 实锤）；
 *  滚动路径维持 12（帧预算优先）。 */
const WARM_FRAME_BUDGET_MS = 6;
const WARM_MAX_BLOCKS = 12;
const WARM_IDLE_MAX_BLOCKS = 64;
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
/** 最近已吞掉的自写补偿登记序号（seq 去重，R15 P0-1）。 */
let warmLastSelfWriteSeq = -1;
/** 量测尺（懒建；arm/disarm 生命周期外常驻也无碍——host 重建即失效，
 *  disarm 顺手拆除）。 */
let warmRuler: HTMLDivElement | null = null;
/** 真实 .ProseMirror 元素引用缓存（尺宽来源；断连重查）。 */
let warmPmEl: HTMLElement | null = null;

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

/** 量测尺：隐形容器，带 ProseMirror 类命中同排版（后代选择器全部形如
 *  .mditor-milkdown .ProseMirror p —— 尺内克隆拿到与原位一致的字体/行
 *  高/边距/表格样式；宽度由调用方按候选块实宽设置，换行一致）。强制
 *  c-v:visible 的覆盖在 global.css 的 .cv-warm-ruler 段。
 *
 *  R16 fix-1c：尺挂进真身 .milkdown（Crepe root）内——真身结构
 *  `.mditor-milkdown > .milkdown > .ProseMirror.editor > … > p`，crepe 的
 *  全部编辑器样式挂 `.milkdown .ProseMirror p`（行高 1.5！）、
 *  `.milkdown .milkdown-table-block th/td`（padding/border）等**双祖先链**
 *  上。fix-1b 的「尺自带 .milkdown 类」救了表格链（`.milkdown .milkdown-
 *  table-block xxx` 单祖先）却救不了 `.milkdown .ProseMirror p`（同一元素
 *  不能当自己的祖先）——克隆 p 行高 28（继承）vs 真身 24（直写 1.5），
 *  表格克隆每行矮 4px（r16-tableclone lhChain 实锤 61/57 行高）。挂进
 *  真身 .milkdown 内使全部双祖先链原生命中，克隆与真身完全同源。Crepe
 *  不 reconcile 自建容器，append 尺安全；找不到 .milkdown 时回退旧挂载
 *  点并退回 fix-1b 的双类形态（保真降级，仍优于裸挂）。 */
function ensureWarmRuler(): HTMLDivElement | null {
  if (warmRuler && warmRuler.isConnected) return warmRuler;
  const crepe =
    document.querySelector<HTMLElement>(".mditor-editor-host .mditor-milkdown .milkdown") ??
    document.querySelector<HTMLElement>(".mditor-editor-host > .mditor-milkdown");
  if (!crepe) return null;
  const degraded = !crepe.classList.contains("milkdown");
  const ruler = document.createElement("div");
  ruler.className = degraded ? "milkdown ProseMirror cv-warm-ruler" : "ProseMirror cv-warm-ruler";
  crepe.appendChild(ruler);
  warmRuler = ruler;
  return ruler;
}

/** 克隆内未渲染行内公式的终态化（R15：pin 必须等于变现时刻高度）。
 *  r15 归因探针实锤：克隆量的是「占位态」高（源码文本折行），而变现时公
 *  式往往已渲染（静止补渲染/视口内小额渲染先发生）——一行之差（±24px
 *  成族，dh=-24/-23.6 decoP=true @dist≈1200）平移视口 = 滚动中主跳变源。
 *  终态化路径（v2，r15-fix1 教训：v1 只认缓存命中把冷区 pin 全拒了——
 *  measured 5 块/deco 覆盖 0/36，失去保护的块整片裸变现反而更糟）：
 *   * renderToStringCached（含冷算，顺带填 katexCache）→ 克隆内写真身
 *     HTML（同 applyRenderedHtml 的 DOM 形态，ready 类命中真身排版）；
 *   * KaTeX 渲染异常 → 会话盒锁盒复刻（同 paintPlaceholder）；再无盒 →
 *     占位即真态（lazyInlineMath render 失败同样退占位——按占位量是
 *     正确高度），**不再拒绝量测**。
 *  上滚带渲染已放开（lazyInlineMath R15：激活带 1800px > 渲染窗 1250px，
 *  公式在变现前渲染完），变现即终高 = pin。 */
/** 每块冷算条数封顶（R15 审查 P1-2）：renderToStringCached 未命中即冷算
 *  （0.1~2ms/条），公式密集块在滚动 rAF 帧内无上限冷算会冻结数十 ms。超出
 *  预算的公式只认缓存/盒表；两者皆无则整块「此刻测不准」（返回 false 留
 *  候选位，缓存填充后重试）。 */
const FINALIZE_COLD_MAX = 6;

function finalizeCloneMath(clone: Element): boolean {
  try {
    const pending = clone.querySelectorAll<HTMLElement>(
      ".mditor-math-inline-lazy:not(.mditor-math-inline-ready)"
    );
    let colds = 0;
    for (const span of pending) {
      const src = span.dataset.value ?? span.textContent ?? "";
      let html: string | undefined;
      try {
        html = peekCached(src, false); // 命中不计冷算预算
        if (html === undefined && colds < FINALIZE_COLD_MAX) {
          html = renderToStringCached(src, false);
          colds++;
        }
      } catch {
        html = undefined; // KaTeX 失败：与 lazyInlineMath render 失败同语义（占位即真态）
      }
      if (html !== undefined) {
        span.textContent = "";
        span.innerHTML = html;
        span.classList.add("mditor-math-inline-ready");
        continue;
      }
      const box = inlineBoxFor(src);
      if (box && box.w > 0 && box.h > 0) {
        const s = span.style;
        s.width = `${box.w}px`;
        s.height = `${box.h}px`;
        s.maxWidth = "none";
        s.overflow = "hidden";
        s.verticalAlign = "bottom";
        continue;
      }
      if (colds >= FINALIZE_COLD_MAX) return false; // 预算外且无盒无缓存：测不准
    }
    return true;
  } catch {
    return true; // 终态化失败按原样量（不比既有行为差）
  }
}

/** R16 fix-1：克隆净化——删除克隆内的编辑器 UI 挂件。真身中这些挂件（表格
 *  col/row 拖拽手柄、拖拽预览壳 drag-preview、code-block 复制按钮、Crepe 块
 *  手柄）的定位/隐藏样式挂在 `.milkdown .milkdown-*` 后代链上（crepe
 *  table.css：left/top:-999px、`[data-show='false']{display:none}`），克隆进
 *  .cv-warm-ruler 后祖先链 `.milkdown` 断裂 → 样式不命中 → 挂件变流内元素
 *  参与布局 → 表格块克隆高 ~2 倍系统性偏高（r16-tableclone 实锤：real
 *  271/克隆 544、2102/2718、308/557；drag-preview 漏网时 295/337）→ pin
 *  高估 → 变现后收缩 -116~-560px 无补偿跳变（r16-firstup 主臂 A 的 DIV/OL
 *  族主源）。真身中它们 absolute/出屏/隐藏不参与布局，量测必须剔除。
 *  挂件集合是封闭的组件 DOM（`[data-show="false"]` 覆盖 cell-handle/
 *  drag-preview/button-group 等隐藏态 UI——文档内容元素不带 data-show；
 *  data-role 全族仅 4 种 handle；另含 copy-button/block-handle），grep
 *  @milkdown 组件库枚举核对。 */
function sanitizeCloneWidgets(clone: Element): void {
  try {
    const junk = clone.querySelectorAll(
      '[data-show="false"], [data-role$="-handle"], .copy-button, .milkdown-block-handle'
    );
    for (const w of junk) w.remove();
  } catch {
    /* never throw */
  }
}

/** 克隆量测：候选块 clone 进尺内量 offsetHeight（与 learnVisibleSizes 同
 *  度量口径，空块 h=0 也入表——否则永不入表会被逐帧重克隆），学进高度
 *  表。尺内布局自成子树——编辑器文档零扰动。R15：量前先做公式终态化；
 *  尺宽取真实 .ProseMirror 的 clientWidth（内容宽精确一致）——r14 版按
 *  候选块自身宽设尺宽，尺继承了 ProseMirror 的水平 padding
 *  （global.css：28px clamp(24px,6vw,64px)），克隆内容宽 = 块宽 − 2×padding
 *  ⇒ 临界换行段落多折一行 = pin 高一行（r15-fix5 实锤 dh=-16~-24 成族，
 *  全部 decoP=true 的变现缩跳）。R16：量前先做克隆净化（fix-1）。 */
function warmMeasureByClone(el: Element, node: PMNode, widthPx: number): boolean {
  const ruler = ensureWarmRuler();
  if (!ruler) return false;
  const t0 = performance.now();
  try {
    let rulerW = widthPx;
    try {
      // 元素引用缓存（增量审查 P2：逐块 document.querySelector 在滚动帧
      // 占比可观）；断连时重查。clientWidth 是属性读（尺为 absolute 出流，
      // 尺内替换不脏真实 PM 的布局）。
      if (!warmPmEl || !warmPmEl.isConnected) {
        warmPmEl = document.querySelector<HTMLElement>(
          ".mditor-milkdown .ProseMirror:not(.cv-warm-ruler)"
        );
      }
      if (warmPmEl && warmPmEl.clientWidth > 0) rulerW = warmPmEl.clientWidth;
    } catch {
      /* 回退候选块宽 */
    }
    ruler.style.width = `${Math.max(1, Math.round(rulerW))}px`;
    const clone = el.cloneNode(true) as Element;
    sanitizeCloneWidgets(clone);
    if (!finalizeCloneMath(clone)) return false;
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

/** 已学待装饰的块区间队列（每块一条 [from,to)；拆平去重 + 分段派发）。
 *  四条实测教训（r14-attrib / r14-ruler2 / r14-ruler3 / r15 轮）：
 *   * 不走 scheduleRebuild（整树分片重建）——idle 持续学块会不断重启整树
 *     序列（1MB 档单派发 ~70ms × 数百片 × 反复重启 = 主线程机枪）；
 *   * 不做跨行程大并集——并集窗口随行程涨到数百块，一次派发重写全部
 *     style attr + 大面积重排（p95 秒级长帧）；
 *   * **不做「超预算簇拆回单块续拍」**——r15 实锤：相邻单块下一拍又合并
 *     回同一个超预算簇，无限顺延零派发（settle 期末带内装饰覆盖仅 12/37，
 *     未装饰块 3em↔真高变现 = +168/+197 大生长族）。改为拆平去重后按序
 *     分段，段是排序前缀的连续块，每拍必有派发进度；
 *   * 上方向块高变化的位移**必须同帧补偿**——视口上方任何高度变化都平
 *     移视口内容（与浏览器变现同物理），每段派发后同任务读哨兵差值补写
 *     scrollTop（R7 Fix-B v3 同步化纪律：dispatch → flush → 补偿 → paint，
 *     零帧可见窗口），段级（≤单段块数）补偿防多段累计撞上哨兵防护线。 */
const warmDecoQueue: { from: number; to: number }[] = [];
let warmDecoTimer: number | null = null;
/** 装饰派发防抖（ms）：滚过一簇块的写入合并成一拍（用户滚动中的节拍）。 */
const WARM_DECO_DEBOUNCE_MS = 150;
/** 滚动中单拍派发的块数上限（派发重写 style + 重排的失效面预算）。 */
const WARM_DECO_MAX_BLOCKS = 24;
/** 静止期单拍派发的块数上限（预热/整树填表的大批量走这里；时间预算兜底）。 */
const WARM_DECO_IDLE_BLOCKS = 160;
/** 静止期预算的自适应状态（超时减半/空闲恢复；userActive 恒复位默认）。 */
let warmIdleBudget = WARM_DECO_IDLE_BLOCKS;
let lastTickMs = 0;
/** 单拍派发的时间预算（ms）：超时即停拍续拍（自适应节流）。 */
const WARM_DECO_TIME_BUDGET_MS = 8;
/** 静止期队列积压的快拍节拍（ms；无积压回 DEBOUNCE）。 */
const WARM_DECO_FAST_MS = 60;
/** 队列容量上限（防御性：超出丢弃最旧——装饰缺失由编辑停顿整树重建兜底）。 */
const WARM_DECO_QUEUE_CAP = 4096;
/** 派发补偿限幅（段级；与 scrollDebug ANCHOR_COMP_MAX 同量级——pin 落地
 *  的位移是真实位移，必须全补，2000 限幅会把大段位移裁成可见跳变）。 */
const WARM_DECO_COMP_MAX = 8000;
/** 派发补偿的哨兵瞬移防护线（超过视为哨兵失效/换块，弃补交 anchor-comp）。 */
const WARM_DECO_SENTINEL_GUARD_PX = 12000;
/** 自写补偿（cvdeco-comp，经 scrollDebug 共享期望值登记）的 scroll 事件抑制窗（ms）。 */
const WARM_SELF_WRITE_MATCH_MS = 250;

/** 派发段补偿量（纯函数供单测）：亚像素死区外全补，达瞬移防护线弃补。 */
export function decoAnchorComp(anchor0: number, anchor1: number): number {
  const d = anchor1 - anchor0;
  if (Math.abs(d) < 1) return 0;
  if (Math.abs(d) >= WARM_DECO_SENTINEL_GUARD_PX) return 0;
  return Math.max(-WARM_DECO_COMP_MAX, Math.min(WARM_DECO_COMP_MAX, d));
}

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
  // R17 fix-9：落位梯子在飞时派发会移动文档、打断锚块判据——顺延（队列
  // 保留，梯子收尾后由覆盖链 flush 或本定时器继续）。
  {
    const host0 = findWarmHost();
    if (host0 && host0.dataset.smoothJump !== undefined) {
      if (warmDecoTimer == null) {
        warmDecoTimer = window.setTimeout(warmDecoTick, WARM_DECO_FAST_MS);
      }
      return;
    }
  }
  const host = findWarmHost();
  if (!host) return;
  // 拆平去重（by from）：重复学测/预热与 sweep 并流会塞进重复区间。
  // 排序：按「距当前视口锚块的文档距离」升序——落地序 = 变现序（近视口
  // 先落地）。r15-fix8 教训：按 warmDir 全局 ASC/DESC 排序会把静止期的
  // 大批量 pin（预热整树填表）派到文档顶部，当前视口带反而最后——settle
  // 期末带内装饰覆盖 0/45，首轮滚动补落 = 开场跳变。
  const byFrom = new Map<number, number>();
  for (const r of warmDecoQueue) {
    const prevTo = byFrom.get(r.from);
    if (prevTo === undefined || r.to > prevTo) byFrom.set(r.from, r.to);
  }
  warmDecoQueue.length = 0;
  const anchorPos = (() => {
    try {
      const hostTop = host.getBoundingClientRect().top;
      const kids = view.dom.children;
      const ai = warmAnchorIdx(kids, hostTop);
      if (ai >= 0) {
        const $p = view.state.doc.resolve(view.posAtDOM(kids[ai], 0));
        return $p.depth >= 1 ? $p.before(1) : -1;
      }
    } catch {
      /* never throw */
    }
    return -1;
  })();
  const singles = [...byFrom.entries()]
    .map(([from, to]) => ({ from, to }))
    .sort((a, b) =>
      anchorPos >= 0
        ? Math.abs(a.from - anchorPos) - Math.abs(b.from - anchorPos)
        : warmDir === -1
          ? b.from - a.from
          : a.from - b.from
    );
  // 用户滚动中（500ms 窗）：小段慢拍让出主线程；静止期：大段快拍（预热
  // 整树填表的落地通道）。R17 fix-6：恢复覆盖窗内一律按静止档（大预算、
  // 快节拍）——此时用户尚未交互，落位带的装饰必须赶在首滚前完成；
  // prewarmShouldYield 翻真（用户已滚）即自动回普通节拍。
  const inCover = performance.now() < restoreCoverUntil;
  const userActive = !inCover && prewarmShouldYield(lastUserScrollAt, performance.now());
  // 静止期预算自适应（R15 审查 P2）：块数上限不约束单段 dispatch 的同步
  // 耗时（视图对账在 1MB 档可超 8ms）——超时下拍减半（下限 24），整拍
  // 低于预算一半则向默认恢复，防 60ms 节拍的长任务链（旧「机枪」弱化版）。
  if (userActive) {
    warmIdleBudget = WARM_DECO_IDLE_BLOCKS;
  } else if (lastTickMs > WARM_DECO_TIME_BUDGET_MS * 2) {
    warmIdleBudget = Math.max(WARM_DECO_MAX_BLOCKS, Math.ceil(warmIdleBudget / 2));
  } else if (lastTickMs < WARM_DECO_TIME_BUDGET_MS / 2 && warmIdleBudget < WARM_DECO_IDLE_BLOCKS) {
    warmIdleBudget = Math.min(WARM_DECO_IDLE_BLOCKS, warmIdleBudget * 2);
  }
  lastTickMs = 0;
  // R17 fix-12：覆盖窗内段预算细分（≤24 块/段）——大段一次 rebuild-slice
  // 派发 + 补偿 flush 的强重排是 50-100ms longtask，把帧距拉到 ~75ms，反应
  // 窗（梯子+300ms）只装得下 3-4 帧（r17f11A1/A2 实锤：同一代码覆盖
  // 17/17 vs 5/10 全看帧运气）。细分后首拍即落近视口块（排序保证近视口
  // 先），帧距回 ~50ms，窗内 6-8 帧；远带分帧续派。
  const budgetBlocks = inCover
    ? WARM_DECO_MAX_BLOCKS
    : userActive
      ? WARM_DECO_MAX_BLOCKS
      : warmIdleBudget;
  const t0 = performance.now();
  let i = 0;
  while (i < singles.length) {
    // 分段：排序后连续（段 to 与下块 from 相接/相交）且 ≤budgetBlocks 的块
    // 并成一段，一次 rebuild-slice 派发 + 段级同步补偿。段区间 = [min(from),
    // max(to))——上滚方向按 from 降序排序时首块 from 最大，必须取 min 才能
    // 把段内全部块罩进派发区间（取 singles[i].from 会让上滚段只罩住首块，
    // 段内其余块的 pin 全部漏派）。
    let j = i;
    let segTo = singles[i].to;
    let segFrom = singles[i].from;
    while (
      j + 1 < singles.length &&
      j + 1 - i < budgetBlocks &&
      singles[j + 1].from <= segTo
    ) {
      j++;
      segTo = Math.max(segTo, singles[j].to);
      segFrom = Math.min(segFrom, singles[j].from);
    }
    // 哨兵 0：视口顶块 docTop（同块复测；失效时重选）。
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
    try {
      view.dispatch(
        view.state.tr.setMeta(cvIntrinsicKey, {
          type: "rebuild-slice",
          from: segFrom,
          to: segTo,
        })
      );
      warmStats.decoDispatched++;
    } catch {
      /* 段派发失败（多为编辑后陈旧区间）：本段放弃，编辑停顿整树重建兜底 */
    }
    // 段级同步补偿：派发后同任务 flush 读哨兵差值，paint 前补写 scrollTop。
    // 恢复梯子在飞让位（残余交梯子收尾后的 anchor-comp）。
    if (
      anchor0 != null &&
      anchorEl &&
      anchorEl.isConnected &&
      host.dataset.smoothJump === undefined
    ) {
      try {
        const r = anchorEl.getBoundingClientRect(); // flush：新占位生效
        if (r.height > 0) {
          const comp = decoAnchorComp(anchor0, r.top + host.scrollTop);
          if (comp !== 0) {
            noteExpectedScrollWrite(host.scrollTop + comp, comp);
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
    i = j + 1;
    if (
      performance.now() - t0 >
        (inCover ? WARM_RESTORE_DECO_BUDGET_MS : WARM_DECO_TIME_BUDGET_MS) &&
      i < singles.length
    ) {
      break;
    }
  }
  // 未派发的原样回队（保持单块粒度——排序分段每拍必有进度，不会重组出
  // 永远派不动的超预算簇）。队列满则丢最旧（整树重建兜底；已学未装饰的
  // 欠账由 sweep 的 learned 候选兜底重排——candidateOf P1-3）。
  for (; i < singles.length; i++) {
    if (warmDecoQueue.length < WARM_DECO_QUEUE_CAP) warmDecoQueue.push(singles[i]);
  }
  lastTickMs = performance.now() - t0;
  if (warmDecoQueue.length > 0 && warmDecoTimer == null) {
    // 覆盖窗内遗留：60ms 快拍兜底即可——主驱动力是覆盖链的逐帧 flush
    // （fix-6），本定时器只是防覆盖链异常中断的保险丝。
    const delay = inCover
      ? WARM_DECO_FAST_MS
      : !userActive && warmDecoQueue.length > 64
        ? WARM_DECO_FAST_MS
        : WARM_DECO_DEBOUNCE_MS;
    warmDecoTimer = window.setTimeout(warmDecoTick, delay);
  }
}

/** 带内未学块扫描与克隆量测（sweep/idle 共用）。
 *  dir=-1 只扫上方带（上滚前方）；dir=1 只扫下方带；dir=0 双侧（idle）。
 *  返回 {measured, capped}：capped = 带内仍有候选（扫描窗满/预算截断）。 */
function warmFrame(kind: "scroll" | "idle" | "restore"): { measured: number; capped: boolean } {
  const view = warmView;
  if (!view || !view.dom.isConnected || !warmCfgOn()) return { measured: 0, capped: false };
  const host = findWarmHost();
  if (!host || !warmRichVisible(host)) return { measured: 0, capped: false };
  // 恢复梯子/平滑跳转在飞：让位（idle 稍后补——装饰重建会打断梯子判据）。
  // R17 fix-9 例外：restore 档**只量测/入队不派发**（派发由 tick/flush 对
  // sj 让位保证），梯子飞行期的空转帧正好用于带内预量测。
  if (host.dataset.smoothJump !== undefined && kind !== "restore") {
    warmStats.skipped++;
    return { measured: 0, capped: false };
  }
  // 字体未就绪不量（P0-3：fallback 度量会整批污染高度表）。
  if (!cvFontsReady) {
    warmStats.skipped++;
    return { measured: 0, capped: false };
  }
  if (kind === "scroll") warmStats.sweeps++;
  else if (kind === "restore") warmStats.restoreSweeps++; // 观测口径单列（审查 P2-3）
  else warmStats.idleSweeps++;
  const t0 = performance.now();
  const hostRect = host.getBoundingClientRect();
  const kids = view.dom.children;
  const n = kids.length;
  if (n === 0) return { measured: 0, capped: false };
  const ai = warmAnchorIdx(kids, hostRect.top);
  if (ai < 0) return { measured: 0, capped: false };
  const band = (kind === "restore" ? WARM_RESTORE_BAND_PX : WARM_BAND_PX) + warmStepMargin;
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
  /** 候选判定（**纯读**，不写 DOM）。已装饰（style 含 pin/c-v）→ null（零
   *  成本跳过不占预算——否则已装饰的近视口块会把帧预算烧光，带深处块
   *  永远轮不到，r14-ab 首轮饥饿实锤）；
   *  定位失败 → null；**已学但装饰未落地**（表命中而无 style——队列溢出丢
   *  派发/上滚段漏派的历史欠账）→ 返回 learned 候选：跳过量测直接重排装
   *  饰（R15 审查 P1-3：否则这些块「已学未装饰」永久裸奔——sweep 因表命
   *  中跳过、变现照旧 3em↔真高跳变，恰是本机制要消灭的形态）。 */
  const candidateOf = (el: Element): { pos: number; node: PMNode; learned: boolean } | null => {
    if (el.classList.contains("ProseMirror-widget")) return null;
    const style = el.getAttribute("style") ?? "";
    if (style.includes("contain-intrinsic-size") || style.includes("content-visibility")) {
      return null;
    }
    const loc = locateBlock(el);
    if (loc == null) return null;
    return { ...loc, learned: cvSizeFor(hashNode(loc.node)) != null };
  };
  /** 执行量测（**写**）：克隆入表 + 排装饰 + 计账。learned 候选跳过量测只
   *  补排装饰；学不进（异常几何/公式预算外）计入 attempts 防逐帧重克隆。 */
  const measureOne = (
    el: Element,
    widthPx: number,
    loc: { pos: number; node: PMNode; learned: boolean }
  ): void => {
    if (!loc.learned) {
      if (!warmMeasureByClone(el, loc.node, widthPx)) {
        attempts++; // noLearn：占预算（防无界重克隆）
        return;
      }
      warmStats.measured++;
      measured++;
      if (kind === "idle") warmStats.idleMeasured++;
    }
    warmScheduleDeco(loc.pos, loc.pos + loc.node.nodeSize);
    attempts++;
  };

  let measured = 0;
  let attempts = 0;
  let capped = false;
  const maxBlocks =
    kind === "idle"
      ? WARM_IDLE_MAX_BLOCKS
      : kind === "restore"
        ? WARM_RESTORE_MAX_BLOCKS
        : WARM_MAX_BLOCKS;
  const runBand = (order: "up" | "down"): void => {
    // 停量守卫按 attempts（真正量过的候选数）计；restore 档用覆盖窗预算
    // （fix-6：6ms/12 块的滚动节拍在反应窗内盖不完变现带——r17baseA2）。
    const frameBudget =
      kind === "restore" ? WARM_RESTORE_FRAME_BUDGET_MS : WARM_FRAME_BUDGET_MS;
    const shouldStop = (): boolean =>
      attempts >= maxBlocks || (attempts > 0 && performance.now() - t0 >= frameBudget);
    // 两阶段（lazyInlineMath 同款读写分离纪律，R14 审查落地）：阶段一纯读
    // gBCR 收集带内候选（≤预算，宽度一并缓存）——克隆写 DOM 会使布局
    // dirty，交替读写会把每次克隆后的候选 gBCR 都变成强制 flush（O(候选)
    // 次/帧）；阶段二统一克隆量测（写后不再读文档 gBCR，尺内布局自成子树）。
    const cands: { el: Element; width: number; loc: { pos: number; node: PMNode; learned: boolean } }[] = [];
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
        if (cands.length >= maxBlocks) {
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
        if (cands.length >= maxBlocks) {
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
  if (dir !== -1 && attempts < maxBlocks) runBand("down");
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
      // 自写补偿（anchor-comp / cvdeco-comp / mathpump-comp，经共享期望值
      // 登记）按 seq 去重吞掉（R15 审查 P0-1：消费式匹配会让先注册的监听
      // 抢走登记、math 泵侧把补偿当用户滚动）；吞掉同时推进基线（P1-1：
      // 不推进的话下一真实事件的 dy 会掺入补偿量，方向/步进失真、误触重排）。
      const selfWriteSeq = matchExpectedScrollWrite(y, WARM_SELF_WRITE_MATCH_MS);
      if (selfWriteSeq >= 0) {
        if (selfWriteSeq !== warmLastSelfWriteSeq) {
          warmLastSelfWriteSeq = selfWriteSeq;
          warmLastScrollTop = y;
        }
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
      // R15 跳转重排序：大位移（大纲/查找/恢复梯子落位，≥max(480, 半视
      // 口)）后以新视口带重启预热序——否则预热仍按开档视口的「先下后上」
      // 序推进，跳到 90% 后上方深水区要等 phase③ 最后才覆盖（「初次上滚
      // 抖动」的冷因）。去抖 400ms 收敛梯子序列；startCvPrewarm 自带覆盖
      // 率快路径与代际顶替。
      if (Math.abs(dy) >= Math.max(480, host.clientHeight * 0.5)) {
        schedulePrewarmResequence();
      }
    },
    { capture: true, passive: true }
  );
  try {
    (window as unknown as Record<string, unknown>).__cvBandWarmStats = () => ({ ...warmStats });
  } catch {
    /* never throw */
  }
}

/** 大跳转后的预热重排序（去抖 400ms；单槽——新跳转顶替旧排程）。 */
let resequenceTimer: number | null = null;
function schedulePrewarmResequence(): void {
  if (resequenceTimer != null) window.clearTimeout(resequenceTimer);
  resequenceTimer = window.setTimeout(() => {
    resequenceTimer = null;
    try {
      const view = warmView;
      if (view && view.dom.isConnected) {
        startCvPrewarm(view, true);
        scrollCount("prewarm.reseq");
      }
    } catch {
      /* never throw */
    }
  }, 400);
}

/** R17 fix-6：覆盖窗内的装饰立即派发（跳过 150ms 防抖）。先撤防抖定时器
 *  再同步执行 warmDecoTick——tick 入口自带 timer 置空，两者不会双跑；tick
 *  超预算回队的遗留由下一帧 cover 的 flush 或 60ms 保险丝继续清。 */
function warmDecoFlushNow(): void {
  if (warmDecoTimer != null) {
    window.clearTimeout(warmDecoTimer);
    warmDecoTimer = null;
  }
  if (warmDecoQueue.length > 0) {
    warmStats.restoreCoverFlushes++;
    warmDecoTick();
  }
}

/** R17 fix-9：恢复落位覆盖链（express lane）独立入口——**梯子起点**调用
 *  （Editor.writeViewportTop 设 smoothJump 处），梯子收尾（hooks）再次调用
 *  刷新窗口。梯子在飞期间 warmFrame("restore") 只量测/入队不派发
 *  （warmDecoTick 对 sj 让位、flush 在此门控）——量测尺在屏外自成子树，
 *  对梯子零扰动；等梯子收尾时带内块已量完排队，首拍派发即可 1-2 个大段
 *  落地（此前从收尾才起量：反应窗 ~300ms 在 longtask 压力下只够 2-4 帧，
 *  r17fix6A2 实测覆盖 19/39、首滚跳 Σ749）。窗长由调用方给：梯子起点
 *  4000ms（容忍慢解析长梯），收尾刷新 1200ms（反应窗量级）。 */
export function prewarmRestoreCover(windowMs = WARM_RESTORE_COVER_MS): void {
  try {
    if (!warmCfgOn()) return;
    if (restoreCoverRaf != null) window.cancelAnimationFrame(restoreCoverRaf);
    const t0 = performance.now();
    restoreCoverUntil = t0 + windowMs;
    const cover = (): void => {
      restoreCoverRaf = null;
      if (performance.now() - t0 > windowMs) {
        restoreCoverUntil = 0;
        return;
      }
      try {
        // 用户已开始滚动：覆盖窗的专用长预算与滚动竞争主线程——立即退窗，
        // 剩余覆盖交滚动路径 sweep（普通节拍）。
        if (prewarmShouldYield(lastUserScrollAt, performance.now())) {
          restoreCoverUntil = 0;
          return;
        }
        const sk0 = warmStats.skipped;
        const r = warmFrame("restore");
        const skippedNow = warmStats.skipped > sk0;
        const host = findWarmHost();
        if (!host || host.dataset.smoothJump === undefined) {
          warmDecoFlushNow(); // 量测→装饰同帧接力（fix-6 核心；梯子在飞不派发）
        }
        prioritizeRestoreBandMath(); // 带内公式激活重扫（fix-7；幂等）
        if (!r.capped && !skippedNow && warmDecoQueue.length === 0) {
          restoreCoverUntil = 0;
          return; // 真完成（候选清空、队列清空且未让位）
        }
        restoreCoverRaf = window.requestAnimationFrame(cover);
      } catch {
        /* never throw */
      }
    };
    restoreCoverRaf = window.requestAnimationFrame(cover); // 量测走 rAF（纪律）
  } catch {
    /* never throw */
  }
}

/** R16 fix-3：恢复落位收尾的预热重排（上方优先序）。与 tab-restore 梯子
 *  同一时机调用（Editor.writeViewportTop 收尾）；去抖 400ms 等落位稳态，
 *  startCvPrewarm 的代际令牌保证与 scroll 驱动的 reseq 互不重复推进
 *  （后启动者顶替）。 */
let restoreReseqTimer: number | null = null;
/** R16 fix-4 的 cover rAF 链句柄（审查 P2-2：disarm 管辖 + 重入先撤）。 */
let restoreCoverRaf: number | null = null;
export function prewarmRestoreResequence(): void {
  try {
    // ABAB 语义（审查待确认项）：off 时本出口整体 no-op，预热序/带内覆盖
    // 回到 5.3.6 行为供基线臂（与 warmDecoTick 同门）。
    if (!warmCfgOn()) return;
    if (restoreReseqTimer != null) window.clearTimeout(restoreReseqTimer);
    const startRestSeq = (): void => {
      // 吸收落位回声（审查 P1-1）：落位校正写入（可达数十 k px）触发的
      // scroll 驱动 reseq（400ms 去抖、普通序）与本定时器几乎同时到期，
      // 后启动的普通序以代际令牌顶替 aboveFirst 序——恰在「落位校正大」
      // 的深部恢复场景（fix-3 靶点）失效。先撤旧序排程；t=400 之后用户
      // 真实大跳转的 reseq 不受影响。
      if (resequenceTimer != null) {
        window.clearTimeout(resequenceTimer);
        resequenceTimer = null;
      }
      const view = warmView;
      if (view && view.dom.isConnected) {
        startCvPrewarm(view, true, true);
        scrollCount("prewarm.restore-reseq");
      }
    };
    /** R17 fix-11：预热让位覆盖窗——aboveFirst 预热的克隆尺批（实测
     *  300ms+/批）与覆盖链/泵在反应窗内抢帧（r17f9A2/A3 实锤：cover 只跑
     *  3-4 帧即被首滚 yield，覆盖 18/35）。覆盖链在跑（restoreCoverRaf 未
     *  收）就顺延，等带清空/退窗后再起重预热。 */
    const tryStartRestSeq = (): void => {
      if (restoreCoverRaf != null) {
        restoreReseqTimer = window.setTimeout(tryStartRestSeq, 400);
        return;
      }
      startRestSeq();
    };
    restoreReseqTimer = window.setTimeout(() => {
      restoreReseqTimer = null;
      try {
        tryStartRestSeq();
      } catch {
        /* never throw */
      }
    }, 400);
    // R16 fix-4 / R17 fix-9：覆盖链独立入口（prewarmRestoreCover）。此处
    // （梯子收尾）刷新窗口到反应窗量级并开始派发；梯子起点已先行量测
    // （Editor.writeViewportTop 设 smoothJump 处调用）。
    prewarmRestoreCover();
  } catch {
    /* never throw */
  }
}

function armCvWarm(view: EditorView): void {
  warmView = view;
  warmDir = 0;
  warmLastScrollTop = null;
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
  if (resequenceTimer != null) {
    window.clearTimeout(resequenceTimer);
    resequenceTimer = null;
  }
  if (restoreReseqTimer != null) {
    window.clearTimeout(restoreReseqTimer);
    restoreReseqTimer = null;
  }
  if (restoreCoverRaf != null) {
    window.cancelAnimationFrame(restoreCoverRaf);
    restoreCoverRaf = null;
  }
  restoreCoverUntil = 0;
  warmDecoQueue.length = 0;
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
 *  DOM 契约测试：尺挂载点/类名/清空纪律/重建 + R16 克隆净化 + R17 观测
 *  口径字段）。 */
export function __cvWarmInternalsForTest(): {
  ensureRuler: () => HTMLDivElement | null;
  measureByClone: (el: Element, node: PMNode, widthPx: number) => boolean;
  sanitizeCloneWidgets: (clone: Element) => void;
  statsSnapshot: () => CvWarmStats;
} {
  return {
    ensureRuler: ensureWarmRuler,
    measureByClone: warmMeasureByClone,
    sanitizeCloneWidgets,
    statsSnapshot: () => ({ ...warmStats }),
  };
}

/** 仅供测试。 */
export function __resetCvWarmForTest(): void {
  disarmCvWarm();
  warmSteps.length = 0;
  warmStepMargin = 0;
  warmDir = 0;
  warmLastScrollTop = null;
  warmTouchY = null;
  warmLastSelfWriteSeq = -1;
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
  warmStats.restoreSweeps = 0;
  warmStats.restoreCoverFlushes = 0;
  restoreCoverUntil = 0;
}
