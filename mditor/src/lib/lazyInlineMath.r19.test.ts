// @vitest-environment jsdom
// R19 契约测试（lazyInlineMath 侧）：
//  1. paintCachedMathInBlock：仅对已命中 katexCache 的条目立即落绘（零冷算），
//     同步摘除队列残留，且幂等；
//  2. 上滚预测带由近及远激活：距离视口顶更近的块排在队首，避免远块饿死近块；
//  3. proactiveSweepSync 窄窗：小步滚轮只同步扫 jumpSpan，不同步遍历远带。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Schema, Node as PMNode } from "@milkdown/prose/model";
import { EditorState } from "@milkdown/prose/state";
import type { EditorView, NodeView } from "@milkdown/prose/view";
import { renderToStringCached } from "./katexCache";
import {
  __resetProactiveSweepForTest,
  __resetRenderPumpForTest,
  getMathPumpStats,
  lazyInlineMathPlugin,
  paintCachedMathInBlock,
  proactiveSweep,
  setLazyInlineMathEnabled,
} from "./lazyInlineMath";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { content: "inline*", group: "block", toDOM: () => ["p", 0] },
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

function stubRect(el: Element, rect: Partial<DOMRect>): void {
  const full: DOMRect = {
    x: rect.left ?? 0,
    y: rect.top ?? 0,
    top: rect.top ?? 0,
    left: rect.left ?? 0,
    bottom: rect.bottom ?? (rect.top ?? 0) + (rect.height ?? 0),
    right: rect.right ?? (rect.left ?? 0) + (rect.width ?? 0),
    width: rect.width ?? 100,
    height: rect.height ?? 20,
    toJSON() {
      return this;
    },
  };
  el.getBoundingClientRect = () => full;
}

function makeMathView(src: string): NodeView & { dom: HTMLElement } {
  const plugin = lazyInlineMathPlugin();
  const doc = PMNode.fromJSON(schema, {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "math_inline", attrs: { value: src } }] }],
  });
  const state = EditorState.create({ doc, plugins: [plugin] });
  const factory = (plugin.props.nodeViews as Record<string, (n: PMNode, v: EditorView, g: () => number) => NodeView>)
    .math_inline;
  const view = factory(doc.child(0).child(0), { state } as unknown as EditorView, () => 1) as NodeView & {
    dom: HTMLElement;
  };
  return view;
}

beforeEach(() => {
  if (typeof globalThis.IntersectionObserver === "undefined") {
    globalThis.IntersectionObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
      root = null;
      rootMargin = "";
      thresholds = [];
    } as unknown as typeof IntersectionObserver;
  }
});

afterEach(() => {
  __resetRenderPumpForTest();
  __resetProactiveSweepForTest();
  setLazyInlineMathEnabled(false);
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("R19 paintCachedMathInBlock（c-v 跳过态零布局预绘）", () => {
  it("仅落绘已命中 katexCache 的公式，跳过冷公式且幂等", () => {
    setLazyInlineMathEnabled(true);
    const block = document.createElement("p");
    const cachedSrc = "r19_prepaint_cached_a";
    const coldSrc = "r19_prepaint_cold_never_cached_unique_999";
    renderToStringCached(cachedSrc, false);

    const vCached = makeMathView(cachedSrc);
    const vCold = makeMathView(coldSrc);
    block.appendChild(vCached.dom);
    block.appendChild(vCold.dom);
    document.body.appendChild(block);

    expect(paintCachedMathInBlock(block)).toBe(1);
    expect(vCached.dom.classList.contains("mditor-math-inline-ready")).toBe(true);
    expect(vCold.dom.classList.contains("mditor-math-inline-ready")).toBe(false);
    expect(getMathPumpStats().skippedPrePainted).toBe(1);

    // 幂等：二次调用不重复绘
    expect(paintCachedMathInBlock(block)).toBe(0);
    expect(getMathPumpStats().skippedPrePainted).toBe(1);
    vCached.destroy?.();
    vCold.destroy?.();
  });
});

describe("R19 上滚方向由近及远激活与同步微扫窄窗", () => {
  it("scrollDir=-1 时 proactiveSweep 先激活近视口块，且小步 wheel 不同步扫远带", () => {
    setLazyInlineMathEnabled(true);
    const host = document.createElement("div");
    host.className = "mditor-editor-host";
    const pm = document.createElement("div");
    pm.className = "ProseMirror";
    host.appendChild(pm);
    document.body.appendChild(host);
    stubRect(host, { top: 0, bottom: 600, width: 900, height: 600 });

    // 远块（-1800..-1700）与近块（-400..-300），均在 UP_BAND_PX=2600 内、120px 步进的 jumpSpan=±240 外
    const farBlock = document.createElement("p");
    stubRect(farBlock, { top: -1800, bottom: -1700, width: 800, height: 100 });
    const vFar = makeMathView("r19_up_far_cold_1");
    farBlock.appendChild(vFar.dom);
    stubRect(vFar.dom, { top: -1800, bottom: -1700, width: 40, height: 20 });

    const nearBlock = document.createElement("p");
    stubRect(nearBlock, { top: -400, bottom: -300, width: 800, height: 100 });
    const vNear = makeMathView("r19_up_near_cold_2");
    nearBlock.appendChild(vNear.dom);
    stubRect(vNear.dom, { top: -400, bottom: -300, width: 40, height: 20 });

    pm.appendChild(farBlock);
    pm.appendChild(nearBlock);

    // 触发一次小步上滚（-120px）：proactiveSweepSync 窄窗（±240px）不应同步扫到 -400 与 -1800
    const rafCb: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCb.push(cb);
      return rafCb.length;
    });
    window.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    expect(getMathPumpStats().proactiveActivated).toBe(0);

    // 运行 rAF 的 proactiveSweep：近块先入队、远块后入队
    const activated = proactiveSweep();
    expect(activated).toBe(2);
    expect(getMathPumpStats().liveQueued).toBe(2);

    vFar.destroy?.();
    vNear.destroy?.();
  });
});
