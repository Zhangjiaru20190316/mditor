// 内容寻址的 content-visibility 高度记忆（大文档滚动卡顿/抖动根治，R19 架构重构）。
//
// R19 核心架构纠偏（解释为何 R14-R18 五轮修补仍卡顿/抖动）：
//   1. 彻底移除 ProseMirror DecorationSet 通道：prosemirror-view 的
//      DecorationSet.forChild 对每个顶层块线性扫描全部 this.local（11,629 块 ×
//      11,629 装饰 ≈ 1.35×10⁸ 次循环），每次 view.dispatch(rebuild-slice) 阻塞
//      主线程 150-575ms（R18 主臂 A 实测 frame p50=154-325ms、longtask 228 次），
//      叠加 startSlicedRebuild 不让路滚动，将帧率压死在 3-6 FPS。
//      改为暂停 view.domObserver（与 useAnnotationMarkers 生产级 withPmObserver-
//      Paused 同源，prosemirror-view 自身 switchEditable/focus 亦用同款模式，且
//      patchAttributes 永不抹除外部 CSS 属性）直接写 el.style.setProperty
//      ("contain-intrinsic-size", ...)：单批 50 块耗时 ~0.05ms（提速 3000×+），
//      同时彻底消除大文档打字时的装饰对账开销。
//   2. 修正 CSS Sizing 4 content-box 语义：contain-intrinsic-size 恒定指定
//      content-box 尺寸（与 box-sizing:border-box 无关），浏览器在 skipped 态
//      会自动叠加 padding + border。旧版直接写入 offsetHeight（border-box）导致
//      全篇 p 变现缩 -8px、h1-h6 缩 -4px、blockquote 缩 -12px、pre 缩 -26px；
//      同时 .cv-warm-ruler > * 补齐 contain: layout style paint（对齐 c-v:auto
//      变现态 BFC，消灭 ul/ol 末项 li margin 折叠导致的 +16px 跳变）。
//   3. 同帧落 pin + 跳过态公式预绘 + 上滚滞回（Hysteresis）：零 150ms 防抖、
//      量测后同 rAF 帧一次性写 DOM 并对跳过态块零布局开销预绘已缓存公式
//      （paintCachedMathInBlock），上滚带全覆满时直接早退不写 scrollTop（不再
//      每滚一格打断 Chromium 合成线程平滑滚轮动画）；深位置跳转同样触发上方优先
//      恢复覆盖。
//
// 纪律：所有写入 PM 管辖 DOM 样式均包在 view.domObserver.stop/start 暂停窗内且
// 在 IME 组合态（view.composing）让位；全入口 try/catch；预热分块让出主线程；
// 表容量有上限。

import { Plugin, PluginKey } from "@milkdown/prose/state";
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
import {
  inlineBoxFor,
  paintCachedMathInBlock,
  prioritizeRestoreBandMath,
} from "./lazyInlineMath";
import { frameTraceAdd, frameTraceOn, span } from "./frameTrace";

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

/** 记录一条高度（content-box）。返回 true 表示新增或数值变化。 */
let lastRelearnEmitAt = 0;
export function noteCvSize(hash: string, w: number, h: number): boolean {
  try {
    if (!hash || !(w > 0) || !(h >= 0)) return false;
    const prev = store.get(hash);
    if (prev && Math.abs(prev.w - w) < 2 && Math.abs(prev.h - h) < 2) return false;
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

/** R5 Fix-D：视口学习的 webfont 门控。字体就绪前不学，防 fallback 度量污染高度表。 */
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

/** 装饰用的完整 inline style 字符串（整数 px，保持既有测试/工具兼容）。 */
export function intrinsicStyleOf(w: number, h: number): string {
  const ww = Math.max(1, Math.round(w));
  const hh = Math.max(0, Math.round(h));
  return `contain-intrinsic-size: ${ww}px ${hh}px`;
}

/** R19：写入 DOM `contain-intrinsic-size` 的属性值（保留 0.1px 亚像素精度，
 *  配合 content-box 扣减实现变现 dh ≈ 0.0px）。 */
function intrinsicValueOf(w: number, h: number): string {
  const ww = Math.max(1, Math.round(w * 10) / 10);
  const hh = Math.max(0, Math.round(h * 10) / 10);
  return `${ww}px ${hh}px`;
}

/** 边框宽度（px）：`none`/`hidden` 样式按规范取 0（计算样式可能回 "0px" 以外的medium 默认值）。 */
function borderPxOf(style: string, width: string): number {
  return style === "none" || style === "hidden" ? 0 : parseFloat(width) || 0;
}

/** 纵向 padding + border 合计（px）。 */
function verticalPadBorderOf(cs: CSSStyleDeclaration): number {
  return (
    (parseFloat(cs.paddingTop) || 0) +
    (parseFloat(cs.paddingBottom) || 0) +
    borderPxOf(cs.borderTopStyle, cs.borderTopWidth) +
    borderPxOf(cs.borderBottomStyle, cs.borderBottomWidth)
  );
}

/** R19：计算元素用于 `contain-intrinsic-size` 的 content-box 尺寸。
 *  CSS Sizing 4 规范：contain-intrinsic-size 始终指定 content-box 尺寸（即使
 *  box-sizing: border-box），浏览器在 content-visibility:auto 跳过态会自动
 *  叠加 padding + border。减去 padding/border 后，skipped 态与变现态高度严格
 *  一致（消灭 p -8px / h1-h6 -4px / blockquote -12px / pre -26px 缩水族）。 */
export function measureContentBox(el: HTMLElement): CvSize | null {
  try {
    const r = el.getBoundingClientRect();
    const bw = r.width > 0 ? r.width : el.offsetWidth;
    const bh = r.height > 0 ? r.height : el.offsetHeight;
    if (!(bw > 0)) return null;
    let padBorderX = 0;
    let padBorderY = 0;
    try {
      const cs = window.getComputedStyle(el);
      padBorderX =
        (parseFloat(cs.paddingLeft) || 0) +
        (parseFloat(cs.paddingRight) || 0) +
        borderPxOf(cs.borderLeftStyle, cs.borderLeftWidth) +
        borderPxOf(cs.borderRightStyle, cs.borderRightWidth);
      padBorderY = verticalPadBorderOf(cs);
    } catch {
      /* 无样式计算环境退回 0 */
    }
    return {
      w: Math.max(1, Math.round((bw - padBorderX) * 10) / 10),
      h: Math.max(0, Math.round((bh - padBorderY) * 10) / 10),
    };
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* PM 节点哈希缓存（节点不可变 → WeakMap 免重复 O(block) 取文本）               */
/* -------------------------------------------------------------------------- */

const hashCache = new WeakMap<PMNode, string>();

/** R19：结构与原子节点感知的内容指纹。
 *  ProseMirror 的 node.textContent 会忽略行内原子节点（math_inline / image /
 *  hardbreak）与块级结构边界（list_item / table_row / table_cell）及影响字号
 *  高度的属性（heading.level / code_block.language / math_block.value），导致
 *  全篇独立公式段落（node.textContent === ""）全部碰撞到同一哈希 1q6zwe3、
 *  不同公式块互相覆盖 pin 引发 ±24px 变现跳变。
 *  纯文本单层块（无非文本子节点与高度属性）保持与 node.textContent 完全一致。 */
function nodeFingerprint(node: PMNode): string {
  const attrs = node.attrs as Record<string, unknown> | null | undefined;
  const level = attrs?.level;
  const lang = attrs?.language;
  const topVal = attrs?.value;
  const topSrc = attrs?.src;
  let simple =
    node.isTextblock &&
    level == null &&
    !lang &&
    topVal == null &&
    topSrc == null;
  if (simple) {
    for (let i = 0; i < node.childCount; i++) {
      if (!node.child(i).isText) {
        simple = false;
        break;
      }
    }
  }
  if (simple) return node.textContent;

  const parts: string[] = [];
  if (level != null) parts.push(`@L${String(level)}`);
  if (typeof lang === "string" && lang.length > 0) parts.push(`@lang=${lang}`);
  if (typeof topVal === "string" && topVal.length > 0) parts.push(`@v=${topVal}`);
  if (typeof topSrc === "string" && topSrc.length > 0) parts.push(`@s=${topSrc}`);
  const walk = (n: PMNode): void => {
    if (n.isText) {
      if (n.text) parts.push(n.text);
      return;
    }
    if (n.isLeaf) {
      const a = n.attrs as Record<string, unknown> | null | undefined;
      parts.push(`\u001d${n.type.name}`);
      if (typeof a?.value === "string") parts.push(`:${a.value}`);
      else if (typeof a?.src === "string") parts.push(`:${a.src}`);
      return;
    }
    if (n !== node) parts.push(`\u001e${n.type.name}`);
    for (let i = 0; i < n.childCount; i++) {
      walk(n.child(i));
    }
  };
  walk(node);
  return parts.join("");
}

export function hashNode(node: PMNode): string {
  let h = hashCache.get(node);
  if (h === undefined) {
    h = cvHash(node.type.name, nodeFingerprint(node));
    hashCache.set(node, h);
  }
  return h;
}

/* -------------------------------------------------------------------------- */
/* R19：受控直写 DOM（暂停 view.domObserver，彻底绕开 DecorationSet O(N×M)）    */
/* -------------------------------------------------------------------------- */

type PmViewWithObserver = EditorView & {
  domObserver?: { stop(): void; start(): void };
};

/** 在暂停 ProseMirror DOMObserver 窗口内执行 DOM 样式写入；IME 组合态让位。
 *  返回 true 表示已执行，false 表示因 composing/断连让位。 */
export function withViewObserverPaused(view: EditorView | null, fn: () => void): boolean {
  if (!view || !view.dom?.isConnected) return false;
  if (view.composing) return false;
  const obs = (view as PmViewWithObserver).domObserver;
  if (!obs || typeof obs.stop !== "function" || typeof obs.start !== "function") {
    fn();
    return true;
  }
  obs.stop();
  try {
    fn();
  } finally {
    obs.start();
  }
  return true;
}

/** 将 content-box 占位尺寸写入块元素的内联 `contain-intrinsic-size`。
 *  值未变时跳过（避免无意义样式脏化）；返回是否实际写入。 */
export function applyPinToEl(el: HTMLElement, w: number, h: number): boolean {
  const next = intrinsicValueOf(w, h);
  if (el.style.getPropertyValue("contain-intrinsic-size") === next) return false;
  el.style.setProperty("contain-intrinsic-size", next);
  return true;
}

/** 判断块是否是尚未挂载的 code/math 代码块占位（占位态不污染永久高度表）。 */
function isUnmountedCodePlaceholder(el: Element): boolean {
  return (
    el.classList.contains("milkdown-code-block") &&
    el.querySelector(":scope > pre.milkdown-code-block-placeholder") !== null
  );
}

/** R20：已加高度预留的元素。弱集合做归属判定（只撤自己写的 min-height，不碰
 *  组件/用户设的同名属性）；强集合只给「清理已脱离文档的元素」用——预留撤掉或
 *  元点脱离文档（每次水合开头清一次）即出集，不会滞留。 */
const reservedEls = new WeakSet<HTMLElement>();
const reservedLive = new Set<HTMLElement>();

function removeCodeBlockReserve(el: HTMLElement): void {
  el.style.removeProperty("min-height");
  reservedEls.delete(el);
  reservedLive.delete(el);
}

/** R20：元素上是否有本模块写的高度预留（未挂载公式块的 min-height）。 */
export function hasCodeBlockReserve(el: Element): boolean {
  return reservedEls.has(el as HTMLElement);
}

/** R20：清掉已脱离文档的元素上的高度预留记账（节点视图被销毁时不会再经过
 *  写入口）。返回清掉的个数。 */
export function pruneCodeBlockReserves(): number {
  let n = 0;
  for (const el of reservedLive) {
    if (!el.isConnected) {
      reservedEls.delete(el);
      reservedLive.delete(el);
      n++;
    }
  }
  return n;
}

/** R20：未挂载占位的高度预留值换算——pin 是 content-box 高度，min-height 按
 *  元素自身 box-sizing 解释（border-box 时要叠加纵向 padding + border）。纯函数。 */
export function reserveMinHeightOf(contentBoxH: number, boxSizing: string, padBorderY: number): number {
  const v = boxSizing === "border-box" ? contentBoxH + padBorderY : contentBoxH;
  return Math.max(0, Math.round(v * 10) / 10);
}

/** R20：代码/公式块未挂载期间的高度预留。
 *  块级公式（Crepe 改写成 code_block）的 pin 取自挂载后的真实高度，但
 *  `contain-intrinsic-size` 只在 c-v 跳过态生效：块一变现而尚未挂载，占位 pre
 *  的自然高度只有几十 px——整块塌陷，等预挂载/IO 把它挂上再弹回。R20 真值探针
 *  （真实滚轮，切回标签后 0.3s 上滚）逐帧实锤：三个公式块 167/167/116→59/75/59
 *  →167/167/148px，视口整屏 −236 / +128 / −81px 三连跳，全部落在首滚头几格里。
 *  修法：未挂载期间给块加 `min-height` = pin 的盒高，使「跳过 / 变现未挂载 /
 *  挂载」三态等高；占位 pre 消失（挂载完成）即撤掉，由真实内容定高。
 *  返回是否改了 DOM（调用方据此判定这次写入有没有可能造成位移）。 */
function syncCodeBlockReserve(el: HTMLElement, h: number): boolean {
  try {
    if (isUnmountedCodePlaceholder(el)) {
      const cs = window.getComputedStyle(el);
      const next = `${reserveMinHeightOf(h, cs.boxSizing, verticalPadBorderOf(cs))}px`;
      if (el.style.getPropertyValue("min-height") === next) return false;
      el.style.setProperty("min-height", next);
      reservedEls.add(el);
      reservedLive.add(el);
      return true;
    }
    if (reservedEls.has(el)) {
      removeCodeBlockReserve(el);
      return true;
    }
  } catch {
    /* never throw */
  }
  return false;
}

/** 落 pin 的统一写入口（所有写路径经此）：pin + 未挂载公式块的高度预留。
 *  返回是否动了 DOM（pin 或预留任一变化都算——预留同样会改块高）。 */
function writePinToEl(el: HTMLElement, w: number, h: number): boolean {
  const pinned = applyPinToEl(el, w, h);
  return syncCodeBlockReserve(el, h) || pinned;
}

/* -------------------------------------------------------------------------- */
/* 插件（R19：零 DecorationSet 负载 + 受控直写水合 + 视口学习调度）              */
/* -------------------------------------------------------------------------- */

export const cvIntrinsicKey = new PluginKey<null>("mditor-cv-intrinsic");

/** 学习节流：文档变化/触发后的最小量取间隔（ms）。 */
const LEARN_MIN_INTERVAL = 300;
/** 初始水合同步覆盖带宽（px）：视口上下此范围内已知块立即同步挂 pin。 */
const HYDRATE_SYNC_BAND_PX = 3200;
/** 空闲水合单拍时间预算（ms）。 */
const HYDRATE_IDLE_BUDGET_MS = 3;

let learnTimer: number | null = null;
let lastLearnAt = 0;
let hydrateGen = 0;

function scheduleLearn(view: EditorView, delay = 0): void {
  if (learnTimer != null) return;
  learnTimer = window.setTimeout(() => {
    learnTimer = null;
    window.requestAnimationFrame(() => {
      try {
        if (!view.dom.isConnected) return;
        lastLearnAt = performance.now();
        learnVisibleSizes(view);
      } catch {
        /* 诊断/优化永不抛错 */
      }
    });
  }, delay);
}

/** 经 view.nodeDOM(pos) 精确取顶层块本体，避开 Crepe 顶层 widget 错位。 */
function topLevelNodeOf(view: EditorView, el: Element): PMNode | null {
  try {
    const pos = view.posAtDOM(el, 0);
    const $p = view.state.doc.resolve(pos);
    if ($p.depth < 1) return null;
    const nodePos = $p.before(1);
    if (view.nodeDOM(nodePos) !== el) return null;
    return $p.node(1);
  } catch {
    return null;
  }
}

/** R19：判定元素自身是否处于 content-visibility:auto 跳过态。
 *  CSSOM-View 规范细节：`el.checkVisibility({ contentVisibilityAuto: true })`
 *  只检查**祖先**是否跳过内容——对挂着 `content-visibility: auto` 的块自身恒返
 *  true，必须检查其子元素（`firstElementChild.checkVisibility`）或文本节点的
 *  Range 盒高（跳过态子树不生成布局盒，非空文本 Range 高度为 0）。跳过态块
 *  的 gBCR 是 3em 占位高（p=56px / h3=100px），绝对不可写入 store。 */
export function isCvSkipped(el: Element): boolean {
  try {
    const checkFn = (
      el as { checkVisibility?: (opts?: { contentVisibilityAuto?: boolean }) => boolean }
    ).checkVisibility;
    if (typeof checkFn !== "function") return false;
    if (checkFn.call(el, { contentVisibilityAuto: true }) === false) return true;
    const child = el.firstElementChild as
      | (Element & { checkVisibility?: (opts?: { contentVisibilityAuto?: boolean }) => boolean })
      | null;
    if (child && typeof child.checkVisibility === "function") {
      if (child.checkVisibility({ contentVisibilityAuto: true }) === false) return true;
    }
    if (!child && el.firstChild && (el.textContent ?? "").trim().length > 0) {
      const range = el.ownerDocument?.createRange?.();
      if (range && typeof range.getBoundingClientRect === "function") {
        range.selectNodeContents(el);
        const rr = range.getBoundingClientRect();
        if (rr.height === 0 && rr.width === 0) return true;
      }
    }
  } catch {
    /* fallback */
  }
  return false;
}

/** 量取视口内新编辑/宽度变化块的 content-box 高度，记表并直接刷新内联 pin。
 *  R19 彻底防 3em 污染：
 *  1) 恢复梯子飞行期（smoothJump）不学；
 *  2) 严格限定在可见视口 [viewTop, viewBottom] 内；
 *  3) 已有同宽记录（未编辑块）直接跳过，不反复覆写；
 *  4) 新编辑/宽度变化块统一经强制 content-visibility:visible 的克隆尺量测
 *     （warmMeasureByCloneSize），物理上杜绝读取 c-v:auto 跳过态 3em 占位高
 *     （彻底根除 cv.relearn 40→96 / 24→48）。 */
function learnVisibleSizes(view: EditorView): boolean {
  if (!cvFontsReady) return false;
  const host = findWarmHost();
  if (host && host.dataset.smoothJump !== undefined) return false;
  const dom = view.dom as HTMLElement;
  const kids = dom.children;
  const n = kids.length;
  if (n === 0) return false;
  const vh = window.innerHeight;
  const hostRect = host ? host.getBoundingClientRect() : null;
  const viewTop = hostRect && hostRect.height > 0 ? hostRect.top : 0;
  const viewBottom = hostRect && hostRect.height > 0 ? hostRect.bottom : vh;
  const rulerW = resolveRulerWidth(hostRect?.width || dom.clientWidth || 800);
  if (!(rulerW > 0)) return false;
  let lo = 0;
  let hi = n - 1;
  let i0 = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = kids[mid].getBoundingClientRect();
    if (r.bottom > viewTop) {
      i0 = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  if (i0 < 0) return false;
  const updates: { el: HTMLElement; w: number; h: number }[] = [];
  for (let i = i0; i < n; i++) {
    const el = kids[i] as HTMLElement;
    const r = el.getBoundingClientRect();
    if (r.top >= viewBottom) break;
    if (r.width === 0) continue;
    const node = topLevelNodeOf(view, el);
    if (!node) continue;
    const hash = hashNode(node);
    const prev = cvSizeFor(hash);
    // 已有同宽记录（未编辑块，仅由 sync-heading-id 等属性事务触发）：跳过
    if (prev && Math.abs(prev.w - r.width) < 4 && el.style.getPropertyValue("contain-intrinsic-size")) {
      continue;
    }
    if (isUnmountedCodePlaceholder(el)) continue;
    // 经强制 content-visibility:visible 的克隆尺量取终态 content-box，绝不误读 3em 占位
    const box = warmMeasureByCloneSize(el, node, rulerW, FINALIZE_COLD_MAX_SCROLL);
    if (box && box !== "budget") {
      updates.push({ el, w: box.w, h: box.h });
    }
  }
  if (updates.length > 0) {
    withViewObserverPaused(view, () => {
      for (const u of updates) writePinToEl(u.el, u.w, u.h);
    });
    return true;
  }
  return false;
}

/** R19：由 blockPreMount 在代码块/公式块挂载定型后调用——以真实渲染态的
 *  content-box 尺寸刷新高度表与元素内联 pin，防滚离再滚回时塌回占位高。 */
export function refreshCvPinForBlock(el: HTMLElement): boolean {
  try {
    const view = warmView;
    if (!view || !view.dom.isConnected || !el.isConnected) return false;
    if (!cvFontsReady) return false;
    if (isUnmountedCodePlaceholder(el) || isCvSkipped(el)) return false;
    const box = measureContentBox(el);
    if (!box) return false;
    const node = topLevelNodeOf(view, el);
    if (node) noteCvSize(hashNode(node), box.w, box.h);
    let wrote = false;
    withViewObserverPaused(view, () => {
      wrote = writePinToEl(el, box.w, box.h);
    });
    return wrote;
  } catch {
    return false;
  }
}

/** R19：整篇载入 / 切回标签时的已知高度快速水合（零 ProseMirror dispatch）。
 *  ① 立即同步把视口 ±3200px 带内命中 store 的块挂上 pin（<0.5ms）；
 *  ② 其余块按 3ms 预算在空闲帧直写 DOM（每批走统一哨兵补偿 applyPinBatchWithComp，
 *     并在滚动/恢复梯子/覆盖窗期间让路）。 */
export function hydrateKnownPins(view: EditorView): void {
  const gen = ++hydrateGen;
  pruneCodeBlockReserves(); // 整篇载入/替换正是旧节点视图成批销毁的时刻
  if (store.size === 0 || !view.dom?.isConnected) return;
  const doc0 = view.state.doc;
  const total = doc0.childCount;
  if (total === 0) return;

  const posOf: number[] = new Array(total);
  {
    let pos = 0;
    for (let i = 0; i < total; i++) {
      posOf[i] = pos;
      pos += doc0.child(i).nodeSize;
    }
  }

  // ① 视口 ±HYDRATE_SYNC_BAND_PX 同步直写（仅当 smoothJump 不在位或处于文档顶，
  //    避免打扰恢复梯子的 untouched 判据；梯子飞行期由 prewarmRestoreCover 接管）。
  const host = findWarmHost();
  const kids = view.dom.children;
  const vh = typeof window !== "undefined" ? window.innerHeight || 800 : 800;
  const hostTop = host ? host.getBoundingClientRect().top : 0;
  const hostBottom = host ? host.getBoundingClientRect().bottom || vh : vh;
  const syncItems: PinItem[] = [];
  if (kids.length > 0 && (!host || host.dataset.smoothJump === undefined)) {
    const ai = warmAnchorIdx(kids, hostTop);
    const center = ai >= 0 ? ai : 0;
    // 向上扫 HYDRATE_SYNC_BAND_PX
    for (let i = center - 1; i >= 0; i--) {
      const el = kids[i] as HTMLElement;
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.bottom <= hostTop - HYDRATE_SYNC_BAND_PX) break;
      const node = topLevelNodeOf(view, el);
      if (!node) continue;
      const size = cvSizeFor(hashNode(node));
      if (size) syncItems.push({ el, w: size.w, h: size.h });
    }
    // 向下扫视口 + HYDRATE_SYNC_BAND_PX
    for (let i = center; i < kids.length; i++) {
      const el = kids[i] as HTMLElement;
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.top >= hostBottom + HYDRATE_SYNC_BAND_PX) break;
      const node = topLevelNodeOf(view, el);
      if (!node) continue;
      const size = cvSizeFor(hashNode(node));
      if (size) syncItems.push({ el, w: size.w, h: size.h });
    }
  }
  if (syncItems.length > 0) {
    if (host && host.scrollTop > 0) {
      applyPinBatchWithComp(view, host, syncItems, false);
    } else {
      withViewObserverPaused(view, () => {
        for (const item of syncItems) writePinToEl(item.el, item.w, item.h);
      });
    }
  }

  // ② 剩余块空闲分片水合（先覆盖视口上方再覆盖下方，零 PM 派发）。
  const band = findViewportBand(view, posOf);
  const order = prewarmOrderAboveFirst(total, band.start, band.end);
  let k = 0;
  const step = (): void => {
    try {
      if (gen !== hydrateGen) return;
      if (!view.dom.isConnected || view.state.doc !== doc0) return;
      const h = findWarmHost();
      if (
        (h && h.dataset.smoothJump !== undefined) ||
        isCvRestoreCoverActive() ||
        prewarmShouldYield(lastUserScrollAt, performance.now())
      ) {
        scheduleIdle(step);
        return;
      }
      // R21 观测补点：本批直写耗时（观测关闭时不读时钟；控制流不变）。
      const tracing = frameTraceOn();
      const tT = tracing ? performance.now() : 0;
      const batch: PinItem[] = [];
      const t0 = performance.now();
      while (k < order.length) {
        const idx = order[k++];
        const node = doc0.child(idx);
        const size = cvSizeFor(hashNode(node));
        if (!size) continue;
        const el = view.nodeDOM(posOf[idx]) as HTMLElement | null;
        if (!el || el.nodeType !== 1) continue;
        // 已有内联 pin 的普通块跳过。未挂载的公式块例外（R20）：恢复覆盖链可能已用
        // 克隆尺给它量了「占位 pre 自然高」并先行落 pin，而高度表里的条目只可能来自
        // 挂载态（占位态不入表）——必须以表为准重写，否则公式块按占位高预留，挂载
        // 时再长出几十到上百 px。同值时 writePinToEl 不落笔，不计派发。
        if (el.style.getPropertyValue("contain-intrinsic-size") && !isUnmountedCodePlaceholder(el)) continue;
        batch.push({ el, w: size.w, h: size.h });
        if (batch.length >= 256 || performance.now() - t0 >= HYDRATE_IDLE_BUDGET_MS) {
          break;
        }
      }
      if (batch.length > 0) {
        if (h && h.scrollTop > 0) {
          applyPinBatchWithComp(view, h, batch, false);
        } else {
          withViewObserverPaused(view, () => {
            for (const item of batch) writePinToEl(item.el, item.w, item.h);
          });
        }
      }
      if (tracing) frameTraceAdd("hydrate.cv", performance.now() - tT);
      if (k < order.length) scheduleIdle(step);
    } catch {
      /* 尽力而为 */
    }
  };
  if (total > syncItems.length) scheduleIdle(step);
}

/** 大文档 c-v 高度记忆插件（R19：零 DecorationSet 负载，纯受控 DOM 直写）。
 *  仅在 big/cv 模式注册。工厂单独导出供单测使用。 */
export function createCvIntrinsicPlugin(): Plugin<null> {
  return new Plugin<null>({
    key: cvIntrinsicKey,
    state: {
      init: () => null,
      apply: () => null,
    },
    view(view: EditorView) {
      armCvWarm(view);
      hydrateKnownPins(view);
      return {
        update(v: EditorView, prev) {
          if (v.state.doc !== prev.doc) {
            // 整篇替换或大规模结构变动：重新水合已知高度表（零 PM dispatch）；
            // 冷块高度由强制 content-visibility:visible 的克隆尺负责，避免在刚
            // 载入/跳转尚未解除 c-v 跳过态时由 learnVisibleSizes 误学 3em 占位高。
            const wholeReplace =
              Math.abs(v.state.doc.childCount - prev.doc.childCount) > 50 ||
              (prev.doc.childCount > 0 &&
                v.state.doc.childCount > 0 &&
                v.state.doc.firstChild !== prev.doc.firstChild &&
                v.state.doc.lastChild !== prev.doc.lastChild);
            if (wholeReplace) {
              if (store.size > 0) hydrateKnownPins(v);
              return;
            }
            scheduleLearn(
              v,
              Math.max(0, LEARN_MIN_INTERVAL - (performance.now() - lastLearnAt))
            );
          }
        },
        destroy() {
          hydrateGen++;
          disarmCvWarm();
          if (learnTimer != null) window.clearTimeout(learnTimer);
          learnTimer = null;
        },
      };
    },
  });
}

export const cvIntrinsicPlugin = $prose(() => createCvIntrinsicPlugin());

/* -------------------------------------------------------------------------- */
/* 加载后空闲预热：视口优先、克隆尺量测、批内直写（R19 消除读写抖动）            */
/* -------------------------------------------------------------------------- */

export const PREWARM_MEASURE_BUDGET_MS = 8;
export const PREWARM_START_CHUNK = 12;
export const PREWARM_MAX_CHUNK = 100;
export const PREWARM_MIN_CHUNK = 1;
export const PREWARM_BAND_SCREENS = 2;
export const PREWARM_FONTS_WAIT_MAX_MS = 3000;

/** 预热推进顺序（纯函数）：视口带 → 带末向下到文末 → 视口上方由近及远到文首。 */
export function prewarmOrder(
  total: number,
  bandStart: number,
  bandEnd: number
): number[] {
  const bs = Math.max(0, Math.min(total, bandStart));
  const be = Math.max(bs, Math.min(total, bandEnd));
  const order: number[] = [];
  for (let i = bs; i < be; i++) order.push(i);
  for (let i = be; i < total; i++) order.push(i);
  for (let i = bs - 1; i >= 0; i--) order.push(i);
  return order;
}

/** R16 fix-3：恢复落位/深跳场景的预热序——「上方优先」。 */
export function prewarmOrderAboveFirst(
  total: number,
  bandStart: number,
  bandEnd: number
): number[] {
  const bs = Math.max(0, Math.min(total, bandStart));
  const be = Math.max(bs, Math.min(total, bandEnd));
  const order: number[] = [];
  for (let i = bs; i < be; i++) order.push(i);
  for (let i = bs - 1; i >= 0; i--) order.push(i);
  for (let i = be; i < total; i++) order.push(i);
  return order;
}

/** 批大小自适应（纯函数，保留导出供单测）。 */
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

let prewarmGen = 0;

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

const PREWARM_USER_YIELD_MS = 500;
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

export function prewarmShouldYield(lastUserScrollAt: number, now: number): boolean {
  return now - lastUserScrollAt >= 0 && now - lastUserScrollAt < PREWARM_USER_YIELD_MS;
}

export function startCvPrewarm(
  view: EditorView,
  resequence = false,
  aboveFirst = false
): void {
  try {
    const gen = ++prewarmGen;
    const dom = view.dom as HTMLElement;
    if (!dom.isConnected || dom.offsetParent === null) return;
    const doc0 = view.state.doc;
    const total = doc0.childCount;
    if (total === 0) return;
    const posOf: number[] = new Array(total);
    {
      let pos = 0;
      for (let i = 0; i < total; i++) {
        posOf[i] = pos;
        pos += doc0.child(i).nodeSize;
      }
    }
    if (!resequence) {
      let known = 0;
      for (let i = 0; i < total; i++) {
        if (cvSizeFor(hashNode(doc0.child(i)))) known++;
      }
      if (known / total >= 0.95) return;
    }
    void runPrewarm(view, gen, dom, doc0, total, posOf, aboveFirst);
  } catch {
    /* 预热尽力而为 */
  }
}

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

/** 预热对高密度公式块（如 31 公式大表）的原地重试上限。 */
const PREWARM_MATH_RETRY_MAX = 6;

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
  const { order } = unlearnedOrder(doc0, orderAll, band.start, band.end);

  let k = 0;
  let retries = 0;
  const t0 = performance.now();
  let learned = 0;
  let deferredMath = 0;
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
      const host = findWarmHost();
      // G6 + R19：用户滚动、恢复梯子或恢复覆盖窗进行中均让路，绝不抢帧。
      if (
        prewarmShouldYield(lastUserScrollAt, performance.now()) ||
        isCvRestoreCoverActive() ||
        (host && host.dataset.smoothJump !== undefined)
      ) {
        scrollCount("prewarm.yield");
        scheduleIdle(step);
        return;
      }
      if (k >= order.length) {
        const ms = Math.round(performance.now() - t0);
        scrollEmit(
          "prewarm.done",
          `预热完成（克隆尺直写）：新学 ${learned} 块 / 未入表 ${deferredMath} 块 / 覆盖目标 ${order.length}/${total}，${ms}ms`,
          { data: { learned, deferredMath, blocks: order.length, total, ms } }
        );
        scrollCount("prewarm.done");
        return;
      }
      // R19：每批只在批首读一次 dom.clientWidth，彻底消除循环内
      // el.getBoundingClientRect().width 与 ruler.replaceChildren 交替的读写抖动。
      const pmW = dom.clientWidth;
      if (!(pmW > 0)) {
        scheduleIdle(step);
        return;
      }
      // R21 观测补点：本批量测 + 落 pin 耗时（观测关闭时不读时钟；控制流不变）。
      const tracing = frameTraceOn();
      const tT = tracing ? performance.now() : 0;
      const batch: PinItem[] = [];
      const tM0 = performance.now();
      while (k < order.length) {
        const idx = order[k];
        const node = doc0.child(idx);
        const existing = cvSizeFor(hashNode(node));
        const el = view.nodeDOM(posOf[idx]) as HTMLElement | null;
        if (!el || el.nodeType !== 1) {
          k++;
          retries = 0;
          continue;
        }
        if (existing) {
          if (!el.style.getPropertyValue("contain-intrinsic-size")) {
            batch.push({ el, w: existing.w, h: existing.h });
          }
          k++;
          retries = 0;
        } else {
          const measured = warmMeasureByCloneSize(el, node, pmW, FINALIZE_COLD_MAX_IDLE);
          if (measured === "budget") {
            // 公式密集块（如 31 公式大表）：前批已填缓存，下拍继续补齐而不永久跳过。
            if (++retries < PREWARM_MATH_RETRY_MAX) break;
            deferredMath++;
            k++;
            retries = 0;
          } else {
            if (measured) {
              learned++;
              batch.push({ el, w: measured.w, h: measured.h });
            } else {
              deferredMath++;
            }
            k++;
            retries = 0;
          }
        }
        if (
          performance.now() - tM0 > PREWARM_MEASURE_BUDGET_MS &&
          k < order.length
        ) {
          break;
        }
      }
      // 本批直写 DOM + 单次哨兵补偿（~0.05ms，零 PM dispatch）。
      if (batch.length > 0 && host) {
        applyPinBatchWithComp(view, host, batch, false);
      }
      if (tracing) frameTraceAdd("prewarm.cv", performance.now() - tT);
      scrollCount("prewarm.chunk");
      const now = performance.now();
      if (now - lastEmitAt >= 800) {
        lastEmitAt = now;
        scrollEmit(
          "prewarm.chunk",
          `预热推进（克隆尺直写）${k}/${order.length} 块（新学 ${learned}），${Math.round(now - t0)}ms`,
          { data: { cursor: k, blocks: order.length, learned, ms: Math.round(now - t0) } }
        );
      }
      scheduleIdle(step);
    } catch {
      /* 单步失败：预热尽力而为 */
    }
  };
  scheduleIdle(step);
}

/* -------------------------------------------------------------------------- */
/* R14/R19：上滚带高度预取（同帧直写 + 滞回 + 跳过态公式预绘）                  */
/* -------------------------------------------------------------------------- */

interface CvWarmStats {
  sweeps: number;
  scrollMarks: number;
  idleSweeps: number;
  idleMeasured: number;
  measured: number;
  cloneMsTotal: number;
  cloneMsMax: number;
  lastCloneMs: number[];
  decoDispatched: number;
  compCount: number;
  compPx: number;
  capped: number;
  skipped: number;
  restoreSweeps: number;
  restoreCoverFlushes: number;
  decoCompSkipNoAnchor: number;
  decoCompSkipStale: number;
  decoCompSkipSj: number;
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
  decoCompSkipNoAnchor: 0,
  decoCompSkipStale: 0,
  decoCompSkipSj: 0,
};

interface PinItem {
  el: HTMLElement;
  w: number;
  h: number;
}

/** R19 预测带宽（px）：移除 200ms DecorationSet 阻塞后，安全拓宽到 2600px，
 *  稳定越过 WebView2 154 实测 ~2200px 渲染窗前沿。 */
const WARM_BAND_PX = 2600;
/** R19 上滚滞回外扩量（px）：仅当 WARM_BAND_PX 内出现未加 pin 块时才触发一次
 *  批量预取并一口气推进至 +1200px，使后续 ~10 格滚轮零 DOM 写、零 scrollTop
 *  写入（不打断合成线程平滑滚轮动画）。 */
const WARM_HYSTERESIS_PX = 1200;
/** 恢复落位/深跳快覆盖专用带宽（px）：首滚前 3200px 整带覆满。 */
const WARM_RESTORE_BAND_PX = 3200;
/** 恢复覆盖窗预算族（零 PM dispatch 后单帧 14ms 可稳量 30-96 块，1-3 帧覆满）。 */
const WARM_RESTORE_FRAME_BUDGET_MS = 14;
const WARM_RESTORE_MAX_BLOCKS = 96;
const WARM_RESTORE_COVER_MS = 1200;
let restoreCoverUntil = 0;

/** 滚动/idle 帧量测预算与单帧块数上限。 */
const WARM_FRAME_BUDGET_MS = 6;
const WARM_MAX_BLOCKS = 24;
const WARM_IDLE_MAX_BLOCKS = 64;
const WARM_IDLE_MIN_MS = 300;
const WARM_IDLE_MAX_MS = 2500;

/** 每块冷算公式封顶：滚动帧保守（8），恢复/空闲帧放宽（24），同时受帧时钟守卫。 */
const FINALIZE_COLD_MAX_SCROLL = 8;
const FINALIZE_COLD_MAX_IDLE = 24;

let warmView: EditorView | null = null;
let warmHooked = false;
let warmRaf: number | null = null;
let warmIdleTimer: number | null = null;
let warmIdleRaf: number | null = null;
let warmIdleDelayMs = WARM_IDLE_MIN_MS;
let warmDir: 0 | 1 | -1 = 0;
const warmSteps: number[] = [];
let warmStepMargin = 0;
let warmTouchY: number | null = null;
let warmLastScrollTop: number | null = null;
let warmLastSelfWriteSeq = -1;
let warmRuler: HTMLDivElement | null = null;
let warmRulerWidthStr = "";
let warmPmEl: HTMLElement | null = null;
/** R19：记录已经执行过跳过态公式预绘的顶层块，O(1) 避免重复 querySelectorAll。 */
let prePaintedBlocks = new WeakSet<Element>();
/** 待落 DOM 的 pin 缓冲（主要承接 smoothJump 飞行期预量测块与无哨兵重试块）。 */
const warmPendingPins = new Map<HTMLElement, CvSize>();
let warmRetryTimer: number | null = null;

/** 恢复覆盖窗活跃判定（供 mathCachePrewarm / inlineBoxPrewarm / runPrewarm 协同让路）。 */
export function isCvRestoreCoverActive(): boolean {
  return restoreCoverRaf != null || performance.now() < restoreCoverUntil;
}

function findWarmHost(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".mditor-editor-host");
}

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
  warmRulerWidthStr = "";
  return ruler;
}

function resolveRulerWidth(fallbackPx: number): number {
  try {
    if (!warmPmEl || !warmPmEl.isConnected) {
      warmPmEl = document.querySelector<HTMLElement>(
        ".mditor-milkdown .ProseMirror:not(.cv-warm-ruler)"
      );
    }
    if (warmPmEl && warmPmEl.clientWidth > 0) return warmPmEl.clientWidth;
  } catch {
    /* 回退候选宽 */
  }
  return fallbackPx;
}

/** 克隆内未渲染行内公式终态化（R15 + R18 fix-1 锁盒清理 + R19 可调预算）。 */
function finalizeCloneMath(clone: Element, coldMax = FINALIZE_COLD_MAX_SCROLL): boolean {
  try {
    const pending = clone.querySelectorAll<HTMLElement>(
      ".mditor-math-inline-lazy:not(.mditor-math-inline-ready)"
    );
    let colds = 0;
    for (const span of pending) {
      const src = span.dataset.value ?? span.textContent ?? "";
      let html: string | undefined;
      try {
        html = peekCached(src, false);
        if (html === undefined && colds < coldMax) {
          html = renderToStringCached(src, false);
          colds++;
        }
      } catch {
        html = undefined;
      }
      if (html !== undefined) {
        span.textContent = "";
        span.style.width = "";
        span.style.height = "";
        span.style.minHeight = "";
        span.style.maxWidth = "";
        span.style.overflow = "";
        span.style.verticalAlign = "";
        span.innerHTML = html;
        span.classList.add("mditor-math-inline-ready");
        continue;
      }
      const box = inlineBoxFor(src);
      if (box && box.w > 0 && box.h > 0) {
        const s = span.style;
        s.minHeight = "";
        s.width = `${box.w}px`;
        s.height = `${box.h}px`;
        s.maxWidth = "none";
        s.overflow = "hidden";
        s.verticalAlign = "bottom";
        continue;
      }
      if (colds >= coldMax) return false;
    }
    return true;
  } catch {
    return true;
  }
}

/** R16 fix-1：克隆净化——剔除克隆内的编辑器 UI 挂件。 */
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

/** 克隆量测（R19：精确 content-box 口径 + 尺宽缓存防冗余样式失效）。
 *  返回 CvSize（成功入表或取得尺寸）、"budget"（公式冷算预算耗尽，可下帧重试）、
 *  或 null（无布局/失败）。 */
function warmMeasureByCloneSize(
  el: Element,
  node: PMNode,
  rulerW: number,
  coldMax = FINALIZE_COLD_MAX_SCROLL
): CvSize | "budget" | null {
  const ruler = ensureWarmRuler();
  if (!ruler) return null;
  const t0 = performance.now();
  try {
    const wStr = `${Math.max(1, Math.round(rulerW))}px`;
    if (wStr !== warmRulerWidthStr) {
      ruler.style.width = wStr;
      warmRulerWidthStr = wStr;
    }
    const clone = el.cloneNode(true) as Element;
    sanitizeCloneWidgets(clone);
    if (!finalizeCloneMath(clone, coldMax)) return "budget";
    ruler.replaceChildren(clone);
    const box = measureContentBox(clone as HTMLElement);
    if (!box) return null;
    // 未挂载代码块占位只返回尺寸用于当次 pin，待挂载后由 refreshCvPinForBlock 入永久表；
    // 其余块直接入内容寻址表。
    if (!isUnmountedCodePlaceholder(el)) {
      noteCvSize(hashNode(node), box.w, box.h);
    }
    const dt = Math.round((performance.now() - t0) * 10) / 10;
    warmStats.cloneMsTotal += dt;
    if (dt > warmStats.cloneMsMax) warmStats.cloneMsMax = dt;
    warmStats.lastCloneMs.push(dt);
    if (warmStats.lastCloneMs.length > 64) warmStats.lastCloneMs.shift();
    return box;
  } catch {
    return null;
  } finally {
    try {
      ruler.replaceChildren();
    } catch {
      /* never throw */
    }
  }
}

/** 兼容旧签名的布尔封装（测试出口 measureByClone 复用）。 */
function warmMeasureByClone(el: Element, node: PMNode, widthPx: number): boolean {
  const r = warmMeasureByCloneSize(el, node, resolveRulerWidth(widthPx), FINALIZE_COLD_MAX_SCROLL);
  return r !== null && r !== "budget";
}

/* -------------------------------------------------------------------------- */
/* R18/R19：统一哨兵补偿直写通道（零 PM dispatch，同帧 paint 前补齐）           */
/* -------------------------------------------------------------------------- */

/** 段级补偿的单次限幅与瞬移防护（px）。限幅默认固定值；R20 起调用方按本批 pin 总高
 *  放宽限幅——恢复覆盖窗一拍可给几十个块落 pin，合法位移轻松上万 px（271KB 档切回
 *  实测 +9166/+10869px/帧），固定 8000 上限会把合法位移截成半截补偿：视口顶块
 *  换人、落位内容跳变。瞬移防护仍按「限幅 + 固定冗余」兜底。 */
const WARM_DECO_COMP_MAX = 8000;
const WARM_DECO_SENTINEL_GUARD_PX = 12000;
/** 限幅之上的瞬移冗余（px）：防护线 = max(12000, 限幅 + 冗余)——默认限幅 8000
 *  时正好是 R15 的 12000（旧行为原样保留），只有按批放宽限幅时才跟着上移。 */
const WARM_DECO_SLACK_PX = 4000;
const WARM_SELF_WRITE_MATCH_MS = 250;
const WARM_DECO_NO_ANCHOR_MAX = 8;
const WARM_RETRY_MS = 60;
let warmDecoNoAnchorStreak = 0;

export function decoAnchorComp(anchor0: number, anchor1: number, limit = WARM_DECO_COMP_MAX): number {
  const d = anchor1 - anchor0;
  if (Math.abs(d) < 1) return 0;
  if (Math.abs(d) >= Math.max(WARM_DECO_SENTINEL_GUARD_PX, limit + WARM_DECO_SLACK_PX)) return 0;
  return Math.max(-limit, Math.min(limit, d));
}

/** R20：一批 pin 写入的补偿限幅——本批 pin 总高 + 冗余，不低于固定值。
 *  哨兵在写前同任务内选取、写后量同一个元素的 docTop 差，位移再大也是真实
 *  位移；按本批可造成的最大高度变化放宽限幅即可，不放开瞬移防护。纯函数。 */
export function decoCompLimitFor(items: readonly { h: number }[]): number {
  let sum = 0;
  for (const it of items) sum += Math.max(0, it.h);
  return Math.max(WARM_DECO_COMP_MAX, Math.round(sum + WARM_DECO_SLACK_PX));
}

function pickWarmSentinel(
  host: HTMLElement,
  view: EditorView
): { el: Element; docTop: number } | null {
  try {
    const hostTop = host.getBoundingClientRect().top;
    const kids = view.dom.children;
    const ai = warmAnchorIdx(kids, hostTop);
    if (ai < 0) return null;
    for (let k = ai; k < Math.min(kids.length, ai + 9); k++) {
      const el = kids[k];
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.width > 0) {
        return { el, docTop: r.top + host.scrollTop };
      }
    }
    return null;
  } catch {
    return null;
  }
}

function warmCfgOn(): boolean {
  try {
    const c = (window as unknown as { __cvBandWarmCfg?: { on?: boolean } }).__cvBandWarmCfg;
    return c?.on !== false;
  } catch {
    return true;
  }
}

/** R19 统一受控直写 + 哨兵同步补偿：
 *  在单次 view.domObserver.stop/start 内把整批 contain-intrinsic-size 写入 DOM
 * （~0.05ms，零 ProseMirror 事务与 O(N×M) 对账），随后在同任务 paint 前读哨兵
 *  差值补写 host.scrollTop。返回 true 表示已落地，false 表示因无哨兵/composing
 *  暂缓（调用方可重试）。 */
function applyPinBatchWithComp(
  view: EditorView,
  host: HTMLElement,
  items: PinItem[],
  countAsCoverFlush = false
): boolean {
  if (items.length === 0) return true;
  if (view.composing) return false;
  if (host.dataset.smoothJump !== undefined) {
    warmStats.decoCompSkipSj++;
    return false;
  }
  const sentinel = pickWarmSentinel(host, view);
  if (!sentinel) {
    warmStats.decoCompSkipNoAnchor++;
    if (++warmDecoNoAnchorStreak < WARM_DECO_NO_ANCHOR_MAX) {
      return false;
    }
  } else {
    warmDecoNoAnchorStreak = 0;
  }

  let wroteCount = 0;
  const ok = withViewObserverPaused(view, () => {
    for (const item of items) {
      if (!item.el.isConnected) continue;
      if (writePinToEl(item.el, item.w, item.h)) wroteCount++;
    }
  });
  if (!ok) return false;
  if (wroteCount === 0) return true;

  warmStats.decoDispatched++;
  if (countAsCoverFlush) warmStats.restoreCoverFlushes++;

  if (sentinel) {
    if (!sentinel.el.isConnected) {
      warmStats.decoCompSkipStale++;
    } else if (host.dataset.smoothJump !== undefined) {
      warmStats.decoCompSkipSj++;
    } else {
      try {
        const r = sentinel.el.getBoundingClientRect();
        if (r.height > 0) {
          const comp = decoAnchorComp(sentinel.docTop, r.top + host.scrollTop, decoCompLimitFor(items));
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
        /* 补偿失败交 anchor-comp 兜底 */
      }
    }
  }
  return true;
}

function flushWarmPendingPins(countAsCoverFlush = false): void {
  if (warmRetryTimer != null) {
    window.clearTimeout(warmRetryTimer);
    warmRetryTimer = null;
  }
  const view = warmView;
  if (!warmCfgOn() || !view || !view.dom.isConnected || warmPendingPins.size === 0) {
    if (!warmCfgOn()) warmPendingPins.clear();
    return;
  }
  const host = findWarmHost();
  if (!host) return;
  if (host.dataset.smoothJump !== undefined) {
    scheduleWarmPinRetry();
    return;
  }
  const items: PinItem[] = [];
  for (const [el, size] of warmPendingPins) {
    if (el.isConnected) items.push({ el, w: size.w, h: size.h });
  }
  if (items.length === 0) {
    warmPendingPins.clear();
    return;
  }
  if (applyPinBatchWithComp(view, host, items, countAsCoverFlush)) {
    warmPendingPins.clear();
  } else {
    scheduleWarmPinRetry();
  }
}

function scheduleWarmPinRetry(): void {
  if (warmRetryTimer != null) return;
  warmRetryTimer = window.setTimeout(() => {
    warmRetryTimer = null;
    flushWarmPendingPins(false);
  }, WARM_RETRY_MS);
}

/** 对处于视口上方 c-v 跳过态的块执行一次性缓存公式预绘（零布局、零冷算）。
 *  R21：必须**真的**处于跳过态才预绘。视口上方 600px 以外不等于跳过（WebView2 渲染
 *  窗前沿实测 ~2200px）——对已变现的块预绘是真实的布局变更，而这条路径不带补偿。
 *  真实滚轮实锤（271KB 档下滚，修复前）：滚轮串间隙的 idle 帧「预绘」视口上方
 *  825~1108px 的三个段落，行内公式落绘后各长高 3/15/16px，视口内容整体位移 34px，
 *  下一帧才被别的补偿器补回。已变现的块交给公式泵（pumpCompensate 同帧补偿）。 */
function prePaintSkippedBlockOnce(el: Element): void {
  if (prePaintedBlocks.has(el)) return;
  if (!isCvSkipped(el)) return; // 已变现：不走零布局预绘，也不记入已预绘集合（变回跳过态后仍可预绘）
  prePaintedBlocks.add(el);
  paintCachedMathInBlock(el);
}

/** 带内未学块扫描、克隆量测与同帧直写（sweep / idle / restore 共用）。 */
function warmFrame(kind: "scroll" | "idle" | "restore"): { measured: number; capped: boolean } {
  const view = warmView;
  if (!view || !view.dom.isConnected || !warmCfgOn()) return { measured: 0, capped: false };
  const host = findWarmHost();
  if (!host || !warmRichVisible(host)) return { measured: 0, capped: false };
  const sjActive = host.dataset.smoothJump !== undefined;
  if (sjActive && kind !== "restore") {
    warmStats.skipped++;
    return { measured: 0, capped: false };
  }
  if (!cvFontsReady) {
    warmStats.skipped++;
    return { measured: 0, capped: false };
  }
  if (kind === "scroll") warmStats.sweeps++;
  else if (kind === "restore") warmStats.restoreSweeps++;
  else warmStats.idleSweeps++;

  const t0 = performance.now();
  const hostRect = host.getBoundingClientRect();
  const kids = view.dom.children;
  const n = kids.length;
  if (n === 0) return { measured: 0, capped: false };
  const ai = warmAnchorIdx(kids, hostRect.top);
  if (ai < 0) return { measured: 0, capped: false };

  const baseBand = (kind === "restore" ? WARM_RESTORE_BAND_PX : WARM_BAND_PX) + warmStepMargin;
  const dir: -1 | 0 | 1 = kind === "scroll" ? (warmDir === 0 ? 0 : (warmDir as 1 | -1)) : 0;
  const rulerW = resolveRulerWidth(hostRect.width);
  const coldMax = kind === "scroll" ? FINALIZE_COLD_MAX_SCROLL : FINALIZE_COLD_MAX_IDLE;
  // R21 观测补点：扫描 / 克隆量测 / 跳过态预绘 / 落 pin 四段耗时（观测关闭时不读时钟）。
  const tracing = frameTraceOn();
  let tScan = 0;
  let tMeasure = 0;
  let tPrePaint = 0;
  let tFlush = 0;
  const emitTrace = (): void => {
    if (tScan) frameTraceAdd(`warm.${kind}.scan`, tScan);
    if (tMeasure) frameTraceAdd(`warm.${kind}.measure`, tMeasure);
    if (tPrePaint) frameTraceAdd(`warm.${kind}.prepaint`, tPrePaint);
    if (tFlush) frameTraceAdd(`warm.${kind}.flush`, tFlush);
  };
  const prePaintAll = (els: HTMLElement[]): void => {
    const tp = tracing ? performance.now() : 0;
    for (const el of els) prePaintSkippedBlockOnce(el);
    if (tracing) tPrePaint += performance.now() - tp;
  };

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

  const candidateOf = (
    el: HTMLElement
  ): { pos: number; node: PMNode; existing: CvSize | undefined } | null => {
    if (el.classList.contains("ProseMirror-widget")) return null;
    if (
      el.style.getPropertyValue("contain-intrinsic-size") ||
      el.style.getPropertyValue("content-visibility") ||
      warmPendingPins.has(el)
    ) {
      return null;
    }
    const loc = locateBlock(el);
    if (loc == null) return null;
    return { ...loc, existing: cvSizeFor(hashNode(loc.node)) };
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
  const frameBudget =
    kind === "restore" ? WARM_RESTORE_FRAME_BUDGET_MS : WARM_FRAME_BUDGET_MS;

  const shouldStop = (): boolean =>
    attempts >= maxBlocks || (attempts > 0 && performance.now() - t0 >= frameBudget);

  const runBand = (order: "up" | "down"): void => {
    // R19 上滚滞回：主动上滚时先探测基础带（baseBand）内是否存在未加 pin 块。
    // 若基础带内已 100% 覆盖则立即早退（零量测、零 DOM 写、零 scrollTop 写，
    // 不打断合成线程平滑滚动）；一旦出现缺口，则一次推进到 baseBand + HYSTERESIS，
    // 让后续 ~10 格滚轮全部走零写早退通道。
    const useHysteresis = kind === "scroll" && order === "up";
    const scanBand = useHysteresis ? baseBand + WARM_HYSTERESIS_PX : baseBand;

    const cands: {
      el: HTMLElement;
      loc: { pos: number; node: PMNode; existing: CvSize | undefined };
    }[] = [];
    const skippedToPrePaint: HTMLElement[] = [];
    let foundInsideBaseBand = false;
    let bandCapped = false;

    if (order === "up") {
      const ts = tracing ? performance.now() : 0;
      for (let i = ai - 1; i >= 0; i--) {
        const el = kids[i] as HTMLElement;
        const r = el.getBoundingClientRect();
        if (r.height === 0 || r.width === 0) continue;
        const dist = hostRect.top - r.bottom;
        if (dist >= scanBand) break;
        const inBase = dist < baseBand;
        // 越过基础带但基础带内无任何缺口 → 滞回早退
        if (useHysteresis && !inBase && !foundInsideBaseBand) break;
        // 视口上方 c-v 跳过态（或恢复带内）：即便是已命中 store 的块，切标签
        // 重建后其公式仍可能是占位态，收集起来零布局成本预绘已缓存公式。
        if (!prePaintedBlocks.has(el) && (kind === "restore" || dist > 600)) {
          skippedToPrePaint.push(el);
        }
        const loc = candidateOf(el);
        if (loc != null) {
          if (inBase) foundInsideBaseBand = true;
          cands.push({ el, loc });
          if (cands.length >= maxBlocks) {
            bandCapped = true;
            break;
          }
        }
      }
      if (tracing) tScan += performance.now() - ts;
      if (useHysteresis && !foundInsideBaseBand && cands.length === 0) {
        // 仅做必要的跳过态已缓存公式预绘（零布局、不写 scrollTop），不触发任何量测或 pin 写
        prePaintAll(skippedToPrePaint);
        emitTrace();
        return;
      }
    } else {
      const ts = tracing ? performance.now() : 0;
      let i = ai;
      while (i < n && kids[i].getBoundingClientRect().top < hostRect.bottom) i++;
      for (; i < n; i++) {
        const el = kids[i] as HTMLElement;
        const r = el.getBoundingClientRect();
        if (r.height === 0 || r.width === 0) continue;
        if (r.top >= hostRect.bottom + baseBand) break;
        const loc = candidateOf(el);
        if (loc != null) {
          cands.push({ el, loc });
          if (cands.length >= maxBlocks) {
            bandCapped = true;
            break;
          }
        }
      }
      if (tracing) tScan += performance.now() - ts;
    }

    // 阶段二：统一克隆量测（写尺）+ 入队待落 pin + 跳过态公式预绘。
    const tm = tracing ? performance.now() : 0;
    for (const c of cands) {
      if (c.loc.existing) {
        warmPendingPins.set(c.el, c.loc.existing);
        attempts++;
      } else {
        const sz = warmMeasureByCloneSize(c.el, c.loc.node, rulerW, coldMax);
        if (sz && sz !== "budget") {
          warmStats.measured++;
          measured++;
          if (kind === "idle") warmStats.idleMeasured++;
          warmPendingPins.set(c.el, sz);
        }
        attempts++;
      }
      if (order === "up") {
        // 量测完 finalizeCloneMath 已把本块公式写入 katexCache，立即趁跳过态预绘进真实 DOM。
        prePaintedBlocks.delete(c.el);
        prePaintSkippedBlockOnce(c.el);
      }
      if (shouldStop()) {
        capped = true;
        break;
      }
    }
    if (tracing) tMeasure += performance.now() - tm;
    // 其余已加 pin 但尚未预绘的上方跳过态块（如 tab-restore 水合块）补齐预绘。
    prePaintAll(skippedToPrePaint);
    if (bandCapped) capped = true;
  };

  // 上带优先（上滚是主剖面）；idle / restore 双侧（上先）。
  if (dir !== 1) runBand("up");
  if (dir !== -1 && attempts < maxBlocks && performance.now() - t0 < frameBudget) {
    runBand("down");
  }
  if (capped) warmStats.capped++;

  // R19：同 rAF 帧内立即直写 DOM + 哨兵同步补偿（零 150ms 防抖、零 PM dispatch）。
  // 恢复梯子飞行期（sjActive）暂存 warmPendingPins，收尾首拍一次性落地。
  if (!sjActive && warmPendingPins.size > 0) {
    const tf = tracing ? performance.now() : 0;
    flushWarmPendingPins(kind === "restore");
    if (tracing) tFlush = performance.now() - tf;
  }
  emitTrace();
  return { measured, capped };
}

function warmSchedule(): void {
  if (warmRaf != null) return;
  warmRaf = window.requestAnimationFrame(() => {
    warmRaf = null;
    const { capped } = span("warm.scroll", () => warmFrame("scroll"));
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
      const { measured, capped } = span("warm.idle", () => warmFrame("idle"));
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
  window.addEventListener(
    "scroll",
    (e: Event) => {
      if (!warmView) return;
      const host = findWarmHost();
      if (!host) return;
      const t = e.target;
      if (t !== host && t !== document && t !== document.scrollingElement) return;
      const y = host.scrollTop;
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
      // R19：大位移深跳（大纲/查找/滚动条拖到底部/End——臂 C 路径）落位深处时
      // 上方带全冷，此前 warmDir=+1 只扫下方且 reseq 走先下后上。现在深跳立刻
      // 启动上方优先的快覆盖窗（3200px）并以 aboveFirst=true 重排预热。
      if (Math.abs(dy) >= Math.max(480, host.clientHeight * 0.5)) {
        const deep = y > host.clientHeight;
        if (deep && host.dataset.smoothJump === undefined) {
          prewarmRestoreCover(WARM_RESTORE_COVER_MS);
        }
        schedulePrewarmResequence(deep);
      }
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

let resequenceTimer: number | null = null;
function schedulePrewarmResequence(aboveFirst = false): void {
  if (resequenceTimer != null) window.clearTimeout(resequenceTimer);
  resequenceTimer = window.setTimeout(() => {
    resequenceTimer = null;
    try {
      if (restoreCoverRaf != null) {
        schedulePrewarmResequence(aboveFirst);
        return;
      }
      const view = warmView;
      if (view && view.dom.isConnected) {
        startCvPrewarm(view, true, aboveFirst);
        scrollCount("prewarm.reseq");
      }
    } catch {
      /* never throw */
    }
  }, 400);
}

/** R17 fix-9 / R19：恢复落位/深跳覆盖链（express lane）。
 *  零 PM dispatch 后每帧量测+直写仅需数毫秒，2-4 帧即可把 3200px 上方带
 *  100% 铺满 pin 与公式预绘，用户首滚前即达终态。 */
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
        if (prewarmShouldYield(lastUserScrollAt, performance.now())) {
          restoreCoverUntil = 0;
          // 退窗前先把已在缓冲区的 pin 一次性落地（仅 ~0.05ms），不浪费已量测成果。
          const h0 = findWarmHost();
          if (h0 && h0.dataset.smoothJump === undefined && warmPendingPins.size > 0) {
            flushWarmPendingPins(true);
          }
          return;
        }
        const sk0 = warmStats.skipped;
        const r = span("warm.restore", () => warmFrame("restore"));
        const skippedNow = warmStats.skipped > sk0;
        const host = findWarmHost();
        if (host && host.dataset.smoothJump === undefined && warmPendingPins.size > 0) {
          flushWarmPendingPins(true);
        }
        if (
          !r.capped &&
          !skippedNow &&
          warmPendingPins.size === 0 &&
          (!host || host.dataset.smoothJump === undefined)
        ) {
          prioritizeRestoreBandMath();
          restoreCoverUntil = 0;
          return;
        }
        restoreCoverRaf = window.requestAnimationFrame(cover);
      } catch {
        /* never throw */
      }
    };
    restoreCoverRaf = window.requestAnimationFrame(cover);
  } catch {
    /* never throw */
  }
}

let restoreReseqTimer: number | null = null;
let restoreCoverRaf: number | null = null;

export function prewarmRestoreResequence(): void {
  try {
    if (!warmCfgOn()) return;
    if (restoreReseqTimer != null) window.clearTimeout(restoreReseqTimer);
    const startRestSeq = (): void => {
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
    prewarmRestoreCover();
  } catch {
    /* never throw */
  }
}

function armCvWarm(view: EditorView): void {
  warmView = view;
  warmDir = 0;
  warmLastScrollTop = null;
  warmPmEl = null;
  prePaintedBlocks = new WeakSet<Element>();
  warmHookOnce();
  warmScheduleIdle(WARM_IDLE_MIN_MS);
}

function disarmCvWarm(): void {
  warmView = null;
  warmPmEl = null;
  warmRulerWidthStr = "";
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
  if (warmRetryTimer != null) {
    window.clearTimeout(warmRetryTimer);
    warmRetryTimer = null;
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
  warmPendingPins.clear();
  if (warmRuler) {
    try {
      warmRuler.remove();
    } catch {
      /* never throw */
    }
    warmRuler = null;
  }
}

export function __cvWarmInternalsForTest(): {
  ensureRuler: () => HTMLDivElement | null;
  measureByClone: (el: Element, node: PMNode, widthPx: number) => boolean;
  sanitizeCloneWidgets: (clone: Element) => void;
  finalizeMath: (clone: Element) => boolean;
  statsSnapshot: () => CvWarmStats;
  prePaintSkippedOnce: (el: Element) => void;
} {
  return {
    ensureRuler: ensureWarmRuler,
    measureByClone: warmMeasureByClone,
    sanitizeCloneWidgets,
    finalizeMath: finalizeCloneMath,
    statsSnapshot: () => ({ ...warmStats }),
    prePaintSkippedOnce: prePaintSkippedBlockOnce,
  };
}

export function __resetCvWarmForTest(): void {
  disarmCvWarm();
  hydrateGen++;
  prewarmGen++;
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
  warmStats.decoCompSkipNoAnchor = 0;
  warmStats.decoCompSkipStale = 0;
  warmStats.decoCompSkipSj = 0;
  warmDecoNoAnchorStreak = 0;
  restoreCoverUntil = 0;
  prePaintedBlocks = new WeakSet<Element>();
}
