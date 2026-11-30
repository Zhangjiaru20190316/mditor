// @vitest-environment jsdom
// R21 契约测试（cvMemory 侧）：「跳过态预绘」必须以块**真的**处于跳过态为前提。
// 背景（真实滚轮探针 perf/tmp-r21 实锤，修复前）：预绘的收集条件是「视口上方
// 600px 以外」，而 WebView2 渲染窗前沿约 2200px——渲染窗内的块早已变现，预绘是
// 真实布局变更且这条路径不带补偿。271KB 档下滚：滚轮串间隙的 idle 帧预绘了视口
// 上方 825~1108px 的三个段落，各长高 3/15/16px，视口内容整体位移 34px，下一帧才被
// 别的补偿器补回。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Schema, Node as PMNode } from "@milkdown/prose/model";
import { EditorState } from "@milkdown/prose/state";
import type { EditorView, NodeView } from "@milkdown/prose/view";
import { renderToStringCached } from "./katexCache";
import {
  __resetProactiveSweepForTest,
  __resetRenderPumpForTest,
  lazyInlineMathPlugin,
  setLazyInlineMathEnabled,
} from "./lazyInlineMath";
import { __cvWarmInternalsForTest, __resetCvWarmForTest } from "./cvMemory";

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

/** 经插件自己的 nodeView 工厂造一个行内公式占位（注册 activateFns，预绘才找得到）。 */
function makeMathSpan(src: string): HTMLElement {
  const plugin = lazyInlineMathPlugin();
  const doc = PMNode.fromJSON(schema, {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "math_inline", attrs: { value: src } }] }],
  });
  const state = EditorState.create({ doc, plugins: [plugin] });
  const factory = (
    plugin.props.nodeViews as Record<string, (n: PMNode, v: EditorView, g: () => number) => NodeView>
  ).math_inline;
  const view = factory(doc.child(0).child(0), { state } as unknown as EditorView, () => 1) as NodeView & {
    dom: HTMLElement;
  };
  return view.dom;
}

type Cv = Element & { checkVisibility?: (o?: { contentVisibilityAuto?: boolean }) => boolean };

/** 模拟 isCvSkipped 的判据：块自身按规范恒「可见」，跳过与否看第一个元素子节点。 */
function setSkipped(block: HTMLElement, skipped: boolean): void {
  (block as Cv).checkVisibility = () => true;
  (block.firstElementChild as Cv).checkVisibility = (o) => (o?.contentVisibilityAuto ? !skipped : true);
}

const isReady = (block: HTMLElement): boolean =>
  !!block.querySelector(".mditor-math-inline-lazy.mditor-math-inline-ready");

describe("R21 跳过态预绘的真跳过判定", () => {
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
    setLazyInlineMathEnabled(true);
  });

  afterEach(() => {
    __resetRenderPumpForTest();
    __resetProactiveSweepForTest();
    __resetCvWarmForTest();
    setLazyInlineMathEnabled(false);
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("已变现的块（渲染窗内、视口上方 600px 以外）：不预绘——留给公式泵（自带同帧补偿）", () => {
    const src = "r21_realized_x";
    renderToStringCached(src, false); // 预绘只画已命中缓存的公式
    const p = document.createElement("p");
    p.appendChild(makeMathSpan(src));
    document.body.appendChild(p);
    setSkipped(p, false); // 已变现
    const { prePaintSkippedOnce } = __cvWarmInternalsForTest();
    prePaintSkippedOnce(p);
    expect(isReady(p)).toBe(false);
    expect(p.firstElementChild!.textContent).toBe(src); // 仍是源码占位
    // 未被记入「已预绘」：块之后变回跳过态仍可预绘
    setSkipped(p, true);
    prePaintSkippedOnce(p);
    expect(isReady(p)).toBe(true);
  });

  it("跳过态的块：预绘已缓存公式（零冷算），且幂等", () => {
    const src = "r21_skipped_x";
    const html = renderToStringCached(src, false);
    const p = document.createElement("p");
    p.appendChild(makeMathSpan(src));
    document.body.appendChild(p);
    setSkipped(p, true);
    const { prePaintSkippedOnce } = __cvWarmInternalsForTest();
    prePaintSkippedOnce(p);
    expect(isReady(p)).toBe(true);
    expect(p.firstElementChild!.innerHTML).toBe(html);
    const spy = vi.spyOn(p.firstElementChild as HTMLElement, "innerHTML", "get");
    prePaintSkippedOnce(p);
    expect(isReady(p)).toBe(true);
    expect(spy).not.toHaveBeenCalled(); // 幂等：第二次直接早退
  });

  it("无 checkVisibility 的环境（无法判定跳过态）：不预绘", () => {
    const src = "r21_unknown_x";
    renderToStringCached(src, false);
    const p = document.createElement("p");
    p.appendChild(makeMathSpan(src));
    document.body.appendChild(p);
    __cvWarmInternalsForTest().prePaintSkippedOnce(p);
    expect(isReady(p)).toBe(false);
  });
});
