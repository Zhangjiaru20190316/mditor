// @vitest-environment jsdom
// R21 契约测试（lazyInlineMath 侧）：demote 波次合批——读/写分离。
// 背景（LoAF 实锤，perf/results/r21-phase1-attribution.md）：离开 IO 带的行内公式各自
// setTimeout 降级，在滚轮串间隙集中到期；逐个执行时「读盒尺寸 → 写占位 → 下一个读盒
// 尺寸」每次读都触发一次强制布局（271KB 档 20 次合计 261ms、单次 52.5ms）。现在到期
// 的降级进共享队列，由一个 0 延时定时器统一执行：先读完所有盒尺寸，再统一写占位。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Schema, Node as PMNode } from "@milkdown/prose/model";
import { EditorState } from "@milkdown/prose/state";
import type { EditorView, NodeView } from "@milkdown/prose/view";
import { __resetRenderPumpForTest, lazyInlineMathPlugin, setLazyInlineMathEnabled } from "./lazyInlineMath";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { content: "inline*", group: "block" },
    math_inline: {
      inline: true,
      group: "inline",
      atom: true,
      attrs: { value: { default: "" } },
      toDOM: (n) => ["span", { "data-value": n.attrs.value }],
    },
    text: { group: "inline" },
  },
  marks: {},
});

type MathView = NodeView & { dom: HTMLElement };

function makeMathView(src: string): MathView {
  const plugin = lazyInlineMathPlugin();
  const doc = PMNode.fromJSON(schema, {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "math_inline", attrs: { value: src } }] }],
  });
  const state = EditorState.create({ doc, plugins: [plugin] });
  const factory = (
    plugin.props.nodeViews as Record<string, (n: PMNode, v: EditorView, g: () => number) => NodeView>
  ).math_inline;
  return factory(doc.child(0).child(0), { state } as unknown as EditorView, () => 1) as MathView;
}

let fakeNow = 0;
/** 共享 IO 是模块级单例：回调只在首次构造时拿到，跨用例保留（不能在 beforeEach 清空）。 */
let ioCb: IntersectionObserverCallback | null = null;
let rafQ: FrameRequestCallback[] = [];
const origRaf = window.requestAnimationFrame;

function setVisible(el: Element, visible: boolean): void {
  if (!ioCb) throw new Error("共享 IntersectionObserver 尚未构造");
  ioCb([{ target: el, isIntersecting: visible } as IntersectionObserverEntry], null as unknown as IntersectionObserver);
}

function advance(ms: number): void {
  fakeNow += ms;
  vi.advanceTimersByTime(ms);
}

function flushFrames(n = 1): void {
  for (let i = 0; i < n; i++) {
    const cbs = rafQ.splice(0);
    for (const cb of cbs) cb(fakeNow);
  }
}

const rect = (w: number, h: number): DOMRect =>
  ({ x: 0, y: 0, top: 0, left: 0, bottom: h, right: w, width: w, height: h, toJSON: () => ({}) }) as DOMRect;

const isRendered = (v: MathView): boolean => !!v.dom.querySelector(".katex");

/** 三个已渲染的公式，各自记下「读盒尺寸 / 写占位」的先后顺序。 */
function armedViews(): { views: MathView[]; log: string[] } {
  const views = ["r21_wave_a", "r21_wave_b", "r21_wave_c"].map(makeMathView);
  const log: string[] = [];
  views.forEach((v, i) => {
    document.body.appendChild(v.dom);
    setVisible(v.dom, true); // 进带 → 入队
    v.dom.getBoundingClientRect = () => {
      log.push(`R${i}`);
      return rect(40 + i, 18);
    };
    const remove = v.dom.classList.remove.bind(v.dom.classList);
    v.dom.classList.remove = (...tokens: string[]) => {
      log.push(`W${i}`);
      remove(...tokens);
    };
  });
  flushFrames(1); // 泵：静止补渲染
  expect(views.every(isRendered)).toBe(true);
  views.forEach((v) => setVisible(v.dom, false)); // 离带 → 各自排 2500ms 的降级定时器
  return { views, log };
}

describe("R21 demote 波次合批（读/写分离）", () => {
  beforeEach(() => {
    fakeNow = 0;
    rafQ = [];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(performance, "now").mockImplementation(() => fakeNow);
    (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
      constructor(cb: IntersectionObserverCallback) {
        ioCb = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    };
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafQ.push(cb);
      return rafQ.length;
    }) as typeof requestAnimationFrame;
    setLazyInlineMathEnabled(true);
    __resetRenderPumpForTest();
  });

  afterEach(() => {
    __resetRenderPumpForTest();
    setLazyInlineMathEnabled(false);
    window.requestAnimationFrame = origRaf;
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("同一波到期的降级：全部盒尺寸读完再统一写占位（一波至多一次强制布局）", () => {
    const { views, log } = armedViews();
    advance(2400);
    expect(log).toEqual([]); // 未到期：不读不写
    advance(200); // 到期 → 进共享队列 → 0 延时统一执行（同一轮推进内完成）
    expect(views.every((v) => !isRendered(v))).toBe(true);
    expect(views.map((v) => v.dom.textContent)).toEqual(["r21_wave_a", "r21_wave_b", "r21_wave_c"]);
    const reads = log.filter((x) => x.startsWith("R")).length;
    const writes = log.filter((x) => x.startsWith("W")).length;
    expect(reads).toBe(3);
    expect(writes).toBe(3);
    expect(log.slice(0, 3).every((x) => x.startsWith("R"))).toBe(true); // 读全在前
    expect(log.slice(3).every((x) => x.startsWith("W"))).toBe(true); // 写全在后
  });

  it("排队后用户又开始滚动：整批顺延一个 DEMOTE_DELAY，静止后才降级", () => {
    const { views } = armedViews();
    // 确定性模拟「入队之后、flush 执行之前」的输入：包一层 setTimeout，在 flush 定时器
    // 排程的那一刻投递滚轮事件（不依赖假时钟同刻定时器的执行顺序——有的实现同刻就跑
    // flush，有的留到下一次推进；两种情况下 flush 看到的都是「滚动中」）。
    type TimerFn = (fn: TimerHandler, ms?: number, ...rest: unknown[]) => number;
    const w = window as unknown as { setTimeout: TimerFn };
    const fakeSetTimeout = w.setTimeout;
    let armed = true;
    const wrapper: TimerFn = (fn, ms, ...rest) => {
      if (ms === 0 && armed) {
        armed = false;
        window.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
      }
      return fakeSetTimeout(fn, ms, ...rest);
    };
    w.setTimeout = wrapper;
    try {
      advance(200);
      expect(views.every(isRendered)).toBe(true); // 未到期
      advance(2300); // t=2500：到期入队；flush 若同刻执行 → 发现滚动中 → 整批顺延
      expect(views.every(isRendered)).toBe(true);
      advance(100); // t=2600：flush 若留到这一次才执行 → 同样发现滚动中 → 整批顺延
      expect(views.every(isRendered)).toBe(true);
      advance(2399); // t=4999：仍未到一个 DEMOTE_DELAY
      expect(views.every(isRendered)).toBe(true);
      advance(101); // t=5100：静止 → 统一降级
      expect(views.every((v) => !isRendered(v))).toBe(true);
    } finally {
      w.setTimeout = fakeSetTimeout;
    }
  });

  it("量后回带：读阶段在带外、落笔前回到带内 → 不降级（R6 Fix-A 双保险在写阶段仍生效）", () => {
    const { views } = armedViews();
    setTimeout(() => setVisible(views[0].dom, true), 2500); // 排在降级定时器之后、flush 之前
    advance(2600);
    expect(isRendered(views[0])).toBe(true);
    expect(views.slice(1).every((v) => !isRendered(v))).toBe(true);
  });

  it("排队后视图被销毁：残留的降级作废", () => {
    const { views, log } = armedViews();
    setTimeout(() => views[2].destroy?.(), 2500);
    advance(2600);
    expect(log.filter((x) => x === "R2" || x === "W2")).toEqual([]);
    expect(views.slice(0, 2).every((v) => !isRendered(v))).toBe(true);
  });

  it("合批降级后的占位仍是锁盒（宽高取自读阶段），回带重渲染后清锁盒", () => {
    const { views } = armedViews();
    advance(2600);
    const el = views[1].dom;
    expect(el.style.width).toBe("41px");
    expect(el.style.height).toBe("18px");
    expect(el.style.verticalAlign).toBe("bottom");
    setVisible(el, true); // 回带 → 入队重渲染
    flushFrames(1);
    expect(isRendered(views[1])).toBe(true);
    expect(el.style.width).toBe("");
    expect(el.style.height).toBe("");
  });
});
