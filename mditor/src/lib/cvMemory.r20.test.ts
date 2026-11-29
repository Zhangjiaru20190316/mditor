// @vitest-environment jsdom
// R20 契约测试（cvMemory 侧）：
//  1. reserveMinHeightOf：未挂载公式块高度预留的 min-height 换算（box-sizing 感知）；
//  2. decoCompLimitFor / decoAnchorComp(limit)：派发补偿限幅按本批 pin 总高放宽，
//     瞬移防护仍在；
//  3. hydrateKnownPins：未挂载公式块以高度表为准改写克隆尺先行量到的占位 pin，并挂
//     高度预留（「跳过 / 变现未挂载 / 挂载」三态等高）；挂载后撤预留；不碰别人写的
//     min-height；普通段落永不预留；高度表没有的公式块不留痕。
// 背景：真实滚轮探针（perf/tmp-r20）实锤——块级公式 pin 取自挂载态，但变现而未挂载
// 时占位 pre 只有几十 px，167→59→167px 三态切换让视口整屏 −236/+128px 跳变。
import { afterEach, describe, expect, it, vi } from "vitest";
import { Schema, Node as PMNode } from "@milkdown/prose/model";
import { EditorState } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import {
  __resetCvWarmForTest,
  cvClearStore,
  cvHash,
  decoAnchorComp,
  decoCompLimitFor,
  hasCodeBlockReserve,
  hydrateKnownPins,
  noteCvSize,
  pruneCodeBlockReserves,
  reserveMinHeightOf,
  setCvFontsReadyForTest,
} from "./cvMemory";

function stubRect(el: Element, rect: Partial<DOMRect>): void {
  const full: DOMRect = {
    x: rect.left ?? 0,
    y: rect.top ?? 0,
    top: rect.top ?? 0,
    left: rect.left ?? 0,
    bottom: rect.bottom ?? (rect.top ?? 0) + (rect.height ?? 0),
    right: rect.right ?? (rect.left ?? 0) + (rect.width ?? 0),
    width: rect.width ?? 0,
    height: rect.height ?? 0,
    toJSON() {
      return this;
    },
  };
  el.getBoundingClientRect = () => full;
}

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { content: "inline*", group: "block", toDOM: () => ["p", 0] },
    code_block: { content: "text*", group: "block", defining: true, attrs: { language: { default: "" } } },
    text: { group: "inline" },
  },
  marks: {},
});

interface FakeBlockSpec {
  /** "code" = div.milkdown-code-block；"p" = 普通段落。 */
  kind: "code" | "p";
  /** 未挂载占位（仅 code 有意义）。 */
  placeholder?: boolean;
  /** 节点文本（决定内容哈希）。 */
  text: string;
  pin?: string;
  h: number;
}

function makeDoc(specs: FakeBlockSpec[]): { host: HTMLElement; pm: HTMLElement; els: HTMLElement[] } {
  const host = document.createElement("div");
  host.className = "mditor-editor-host";
  const milk = document.createElement("div");
  milk.className = "mditor-milkdown";
  const pm = document.createElement("div");
  pm.className = "ProseMirror";
  milk.appendChild(pm);
  host.appendChild(milk);
  document.body.appendChild(host);
  stubRect(host, { top: 0, bottom: 800, width: 900, height: 800 });
  host.scrollTop = 500;
  const els: HTMLElement[] = [];
  specs.forEach((s, i) => {
    const el = document.createElement(s.kind === "code" ? "div" : "p");
    if (s.kind === "code") el.className = "milkdown-code-block";
    if (s.pin) el.style.setProperty("contain-intrinsic-size", s.pin);
    if (s.placeholder) {
      const pre = document.createElement("pre");
      pre.className = "milkdown-code-block-placeholder";
      el.appendChild(pre);
    }
    stubRect(el, { top: i * 300, bottom: i * 300 + s.h, width: 800, height: s.h });
    pm.appendChild(el);
    els.push(el);
  });
  return { host, pm, els };
}

function makeView(pm: HTMLElement, els: HTMLElement[], specs: FakeBlockSpec[]): EditorView {
  const doc = PMNode.fromJSON(schema, {
    type: "doc",
    content: specs.map((s) => ({
      type: s.kind === "code" ? "code_block" : "paragraph",
      content: s.text ? [{ type: "text", text: s.text }] : undefined,
    })),
  });
  const posOf: number[] = [];
  let pos = 0;
  doc.forEach((node) => {
    posOf.push(pos);
    pos += node.nodeSize;
  });
  const stop = vi.fn();
  const start = vi.fn();
  return {
    dom: pm,
    state: EditorState.create({ doc }),
    composing: false,
    dispatch: vi.fn(),
    domObserver: { stop, start },
    posAtDOM: (el: Element) => {
      const idx = els.indexOf(el as HTMLElement);
      return idx >= 0 ? posOf[idx] + 1 : 0;
    },
    nodeDOM: (p: number) => {
      const idx = posOf.indexOf(p);
      return idx >= 0 ? els[idx] : null;
    },
  } as unknown as EditorView;
}

/** 把一个未挂载占位块变成「已挂载」：占位 pre 换成编辑器 DOM。 */
function mountFake(el: HTMLElement): void {
  el.querySelector(":scope > pre.milkdown-code-block-placeholder")?.remove();
  const tools = document.createElement("div");
  tools.className = "tools";
  el.appendChild(tools);
}

afterEach(() => {
  __resetCvWarmForTest();
  cvClearStore();
  setCvFontsReadyForTest(true);
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("R20 reserveMinHeightOf（高度预留的 min-height 换算）", () => {
  it("content-box 原样；border-box 叠加纵向 padding + border；0.1px 精度；负数钳 0", () => {
    expect(reserveMinHeightOf(119.3, "content-box", 29.1)).toBe(119.3);
    expect(reserveMinHeightOf(119.3, "border-box", 29.1)).toBe(148.4);
    expect(reserveMinHeightOf(119.26, "border-box", 29.1)).toBe(148.4);
    expect(reserveMinHeightOf(119.24, "border-box", 0)).toBe(119.2);
    expect(reserveMinHeightOf(-5, "content-box", 0)).toBe(0);
  });
});

describe("R20 decoCompLimitFor / decoAnchorComp(limit)（补偿限幅按本批 pin 总高放宽）", () => {
  it("限幅 = max(8000, 本批 pin 总高 + 4000)；负高不计", () => {
    expect(decoCompLimitFor([])).toBe(8000);
    expect(decoCompLimitFor([{ h: 100 }, { h: 200 }])).toBe(8000);
    expect(decoCompLimitFor([{ h: 9000 }, { h: 6000 }, { h: -50 }])).toBe(19000);
  });

  it("放宽后的限幅把合法大位移补全；瞬移防护 = max(12000, 限幅 + 4000)；默认限幅行为不变", () => {
    expect(decoAnchorComp(1000, 16000, 19000)).toBe(15000); // 271KB 档切回实测 +9166/+10869px/帧
    expect(decoAnchorComp(1000, -14000, 19000)).toBe(-15000);
    expect(decoAnchorComp(1000, 23000, 19000)).toBe(19000); // 防护线内：按限幅截
    expect(decoAnchorComp(1000, 24000, 19000)).toBe(0); // ≥ 19000 + 4000：哨兵失效
    // 不传限幅 = R15 原语义：±8000 限幅、12000 瞬移防护线一字不动
    expect(decoAnchorComp(1000, 9000)).toBe(8000);
    expect(decoAnchorComp(1000, 12999)).toBe(8000);
    expect(decoAnchorComp(1000, 13000)).toBe(0);
    expect(decoAnchorComp(1000, 16000)).toBe(0); // 同一笔 15000 位移：默认限幅下按防护线弃补
    expect(decoAnchorComp(1000, 1000.9, 19000)).toBe(0); // 死区
  });
});

describe("R20 hydrateKnownPins（未挂载公式块：以表为准 + 高度预留）", () => {
  it("高度表里的挂载态高度改写克隆尺先行量到的占位 pin，并挂上等高的 min-height 预留", () => {
    const src = "E = mc^2";
    noteCvSize(cvHash("code_block", src), 800, 120); // 挂载态高度（content-box）——占位态不入表
    const specs: FakeBlockSpec[] = [
      { kind: "code", placeholder: true, text: src, pin: "815.9px 30.1px", h: 59.2 }, // 克隆尺量到的占位自然高
      { kind: "p", text: "普通段落", pin: "857px 24px", h: 32 },
    ];
    const { host, pm, els } = makeDoc(specs);
    const view = makeView(pm, els, specs);
    hydrateKnownPins(view);
    const code = els[0];
    expect(code.style.getPropertyValue("contain-intrinsic-size")).toBe("800px 120px");
    expect(hasCodeBlockReserve(code)).toBe(true);
    // jsdom 不解析 box-sizing（空串按 content-box）、padding/border 取 0
    expect(code.style.getPropertyValue("min-height")).toBe("120px");
    // 普通段落：pin 不动、永不预留
    expect(els[1].style.getPropertyValue("contain-intrinsic-size")).toBe("857px 24px");
    expect(hasCodeBlockReserve(els[1])).toBe(false);
    expect(els[1].style.getPropertyValue("min-height")).toBe("");
    expect(host.scrollTop).toBe(500); // 桩几何无位移：不产生补偿写
  });

  it("挂载完成（占位 pre 消失）后撤掉预留，由真实内容定高；pin 保留", () => {
    const src = "\\lim_{n\\to\\infty} a_n";
    noteCvSize(cvHash("code_block", src), 800, 120);
    const specs: FakeBlockSpec[] = [{ kind: "code", placeholder: true, text: src, h: 59.2 }];
    const { pm, els } = makeDoc(specs);
    const view = makeView(pm, els, specs);
    hydrateKnownPins(view);
    expect(hasCodeBlockReserve(els[0])).toBe(true);
    mountFake(els[0]);
    stubRect(els[0], { top: 0, bottom: 149, width: 800, height: 149 });
    hydrateKnownPins(view);
    expect(hasCodeBlockReserve(els[0])).toBe(false);
    expect(els[0].style.getPropertyValue("min-height")).toBe("");
    expect(els[0].style.getPropertyValue("contain-intrinsic-size")).toBe("800px 120px");
  });

  it("只撤自己写的 min-height：组件/用户设在挂载块上的 min-height 原样保留", () => {
    const src = "x^2";
    noteCvSize(cvHash("code_block", src), 800, 120);
    const specs: FakeBlockSpec[] = [{ kind: "code", placeholder: false, text: src, h: 149 }];
    const { pm, els } = makeDoc(specs);
    els[0].style.minHeight = "999px"; // 别人写的（从未经本模块预留）
    const view = makeView(pm, els, specs);
    hydrateKnownPins(view);
    expect(els[0].style.getPropertyValue("min-height")).toBe("999px");
    expect(hasCodeBlockReserve(els[0])).toBe(false);
  });

  it("高度表里没有的公式块（本会话从未挂载）：不留 pin、不留预留", () => {
    const specs: FakeBlockSpec[] = [{ kind: "code", placeholder: true, text: "从未挂载", h: 59.2 }];
    const { pm, els } = makeDoc(specs);
    const view = makeView(pm, els, specs);
    hydrateKnownPins(view);
    expect(els[0].style.getPropertyValue("contain-intrinsic-size")).toBe("");
    expect(els[0].style.getPropertyValue("min-height")).toBe("");
    expect(hasCodeBlockReserve(els[0])).toBe(false);
  });

  it("带预留的块被移出文档后：下次水合清掉它的记账（不滞留强引用）", () => {
    const src = "a+b";
    const src2 = "c+d";
    noteCvSize(cvHash("code_block", src), 800, 120);
    noteCvSize(cvHash("code_block", src2), 800, 140);
    const specs: FakeBlockSpec[] = [
      { kind: "code", placeholder: true, text: src, h: 59.2 },
      { kind: "code", placeholder: true, text: src2, h: 59.2 },
    ];
    const { pm, els } = makeDoc(specs);
    const view = makeView(pm, els, specs);
    hydrateKnownPins(view);
    expect(hasCodeBlockReserve(els[0])).toBe(true);
    els[0].remove(); // 节点视图被销毁（没再经过写入口）
    // 另一份文档的水合：已脱离的清掉，仍在文档里的保留
    expect(pruneCodeBlockReserves()).toBe(1);
    expect(hasCodeBlockReserve(els[0])).toBe(false);
    expect(hasCodeBlockReserve(els[1])).toBe(true);
  });
});
