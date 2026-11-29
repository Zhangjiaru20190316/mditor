// @vitest-environment jsdom
// R19 契约测试（cvMemory 侧）：
//  1. measureContentBox：准确扣减 padding + border，消灭 p(-8) / h1-h6(-4) /
//     blockquote(-12) / pre(-26) 变现缩水跳变；
//  2. applyPinToEl：幂等写入、0.1px 亚像素精度、不抹除元素其他内联样式；
//  3. withViewObserverPaused：包住 domObserver.stop()/start()、异常也必恢复、
//     IME 组合态（view.composing）让位；
//  4. hydrateKnownPins：零 PM dispatch 直接水合已知高度到 DOM；
//  5. isCvRestoreCoverActive：覆盖窗活跃态供背景预热协同让路。
import { afterEach, describe, expect, it, vi } from "vitest";
import { Schema, Node as PMNode } from "@milkdown/prose/model";
import { EditorState } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import {
  applyPinToEl,
  createCvIntrinsicPlugin,
  cvClearStore,
  cvHash,
  hashNode,
  hydrateKnownPins,
  isCvRestoreCoverActive,
  isCvSkipped,
  measureContentBox,
  noteCvSize,
  prewarmRestoreCover,
  withViewObserverPaused,
  __resetCvWarmForTest,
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
    text: { group: "inline" },
  },
  marks: {},
});

afterEach(() => {
  __resetCvWarmForTest();
  cvClearStore();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("R19 measureContentBox（CSS Sizing 4 content-box 扣减 padding/border）", () => {
  it("段落 p（padding: 4px 0）：从 border-box 33px 扣减 8px → content-box 25px", () => {
    const p = document.createElement("p");
    p.style.padding = "4px 0";
    document.body.appendChild(p);
    stubRect(p, { width: 800, height: 33 });
    expect(measureContentBox(p)).toEqual({ w: 800, h: 25 });
  });

  it("标题 h2（padding: 2px 0）与引用 blockquote（padding: 6px 14px, border-left: 4px）", () => {
    const h2 = document.createElement("h2");
    h2.style.padding = "2px 0";
    document.body.appendChild(h2);
    stubRect(h2, { width: 800, height: 48 });
    expect(measureContentBox(h2)).toEqual({ w: 800, h: 44 });

    const bq = document.createElement("blockquote");
    bq.style.padding = "6px 14px";
    bq.style.borderLeft = "4px solid #333";
    document.body.appendChild(bq);
    stubRect(bq, { width: 800, height: 72 });
    expect(measureContentBox(bq)).toEqual({ w: 768, h: 60 });
  });

  it("代码块 pre（padding: 12px 14px, border: 1px solid）：纵向扣减 26px、横向扣减 30px", () => {
    const pre = document.createElement("pre");
    pre.style.padding = "12px 14px";
    pre.style.border = "1px solid #ccc";
    document.body.appendChild(pre);
    stubRect(pre, { width: 800, height: 126.7 });
    expect(measureContentBox(pre)).toEqual({ w: 770, h: 100.7 });
  });

  it("零宽度（隐藏/无布局）返回 null，不污染高度表", () => {
    const p = document.createElement("p");
    document.body.appendChild(p);
    stubRect(p, { width: 0, height: 40 });
    expect(measureContentBox(p)).toBeNull();
  });
});

describe("R19 applyPinToEl（受控内联写入与幂等性）", () => {
  it("首次写入返回 true，重复同值返回 false，且保留元素其他内联样式", () => {
    const el = document.createElement("p");
    el.style.color = "red";
    expect(applyPinToEl(el, 800, 124.7)).toBe(true);
    expect(el.style.getPropertyValue("contain-intrinsic-size")).toBe("800px 124.7px");
    expect(el.style.color).toBe("red");
    expect(applyPinToEl(el, 800, 124.7)).toBe(false);
    expect(applyPinToEl(el, 800, 130)).toBe(true);
    expect(el.style.getPropertyValue("contain-intrinsic-size")).toBe("800px 130px");
  });
});

describe("R19 withViewObserverPaused（PM DOMObserver 暂停窗与 IME 安全）", () => {
  it("写入前后严格配对 stop()/start()，即使回调抛错也必恢复 start()", () => {
    const pm = document.createElement("div");
    document.body.appendChild(pm);
    const events: string[] = [];
    const fakeView = {
      dom: pm,
      composing: false,
      domObserver: {
        stop: () => events.push("stop"),
        start: () => events.push("start"),
      },
    } as unknown as EditorView;

    expect(withViewObserverPaused(fakeView, () => events.push("write"))).toBe(true);
    expect(events).toEqual(["stop", "write", "start"]);

    events.length = 0;
    expect(() =>
      withViewObserverPaused(fakeView, () => {
        events.push("boom");
        throw new Error("test");
      })
    ).toThrow("test");
    expect(events).toEqual(["stop", "boom", "start"]);
  });

  it("IME 组合态（view.composing=true）安全让位，不触碰 domObserver 或 DOM", () => {
    const pm = document.createElement("div");
    document.body.appendChild(pm);
    const stop = vi.fn();
    const fn = vi.fn();
    const fakeView = {
      dom: pm,
      composing: true,
      domObserver: { stop, start: vi.fn() },
    } as unknown as EditorView;

    expect(withViewObserverPaused(fakeView, fn)).toBe(false);
    expect(stop).not.toHaveBeenCalled();
    expect(fn).not.toHaveBeenCalled();
  });
});

describe("R19 hydrateKnownPins（零 PM dispatch 已知高度直接水合）", () => {
  it("将 store 中已知的块尺寸直接挂到 .ProseMirror 子节点，且不调用 view.dispatch", () => {
    const host = document.createElement("div");
    host.className = "mditor-editor-host";
    const pm = document.createElement("div");
    pm.className = "ProseMirror";
    host.appendChild(pm);
    document.body.appendChild(host);
    stubRect(host, { top: 0, bottom: 800, width: 900, height: 800 });

    const texts = ["第一段", "第二段", "第三段"];
    const doc = PMNode.fromJSON(schema, {
      type: "doc",
      content: texts.map((t) => ({ type: "paragraph", content: [{ type: "text", text: t }] })),
    });
    const els: HTMLElement[] = [];
    const posOf: number[] = [];
    let pos = 0;
    doc.forEach((node, _o, idx) => {
      posOf.push(pos);
      const p = document.createElement("p");
      p.textContent = texts[idx];
      stubRect(p, { top: idx * 50, bottom: (idx + 1) * 50, width: 800, height: 50 });
      pm.appendChild(p);
      els.push(p);
      if (idx !== 1) {
        noteCvSize(cvHash(node.type.name, node.textContent), 780, 40 + idx * 10);
      }
      pos += node.nodeSize;
    });

    const state = EditorState.create({ doc, plugins: [createCvIntrinsicPlugin()] });
    const dispatch = vi.fn();
    const stop = vi.fn();
    const start = vi.fn();
    const fakeView = {
      dom: pm,
      state,
      composing: false,
      dispatch,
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

    hydrateKnownPins(fakeView);
    expect(dispatch).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
    expect(els[0].style.getPropertyValue("contain-intrinsic-size")).toBe("780px 40px");
    expect(els[1].style.getPropertyValue("contain-intrinsic-size")).toBe("");
    expect(els[2].style.getPropertyValue("contain-intrinsic-size")).toBe("780px 60px");
  });
});

describe("R19 isCvRestoreCoverActive（后台预热协同让路信号）", () => {
  it("未开窗时为 false，prewarmRestoreCover 期间为 true，重置后回 false", () => {
    expect(isCvRestoreCoverActive()).toBe(false);
    prewarmRestoreCover(1200);
    expect(isCvRestoreCoverActive()).toBe(true);
    __resetCvWarmForTest();
    expect(isCvRestoreCoverActive()).toBe(false);
  });
});

describe("R19 isCvSkipped（c-v:auto 跳过态判定防 3em 污染）", () => {
  it("支持检测元素自身跳过、子元素跳过（c-v 根自身 checkVisibility 恒 true 场景）与纯文本块 0 高 Range", () => {
    const el = document.createElement("h3");
    expect(isCvSkipped(el)).toBe(false); // jsdom 无 checkVisibility：保守放行
    (el as unknown as { checkVisibility: (o?: { contentVisibilityAuto?: boolean }) => boolean }).checkVisibility =
      (o) => (o?.contentVisibilityAuto ? false : true);
    expect(isCvSkipped(el)).toBe(true);

    // c-v 根自身返回 true，但子元素返回 false → 判跳过
    (el as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
    const child = document.createElement("span");
    (child as unknown as { checkVisibility: (o?: { contentVisibilityAuto?: boolean }) => boolean }).checkVisibility =
      (o) => (o?.contentVisibilityAuto ? false : true);
    el.appendChild(child);
    expect(isCvSkipped(el)).toBe(true);

    // 子元素返回 true → 判已渲染
    (child as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
    expect(isCvSkipped(el)).toBe(false);
  });
});

describe("R19 hashNode（原子节点与结构感知，防独立公式段落全碰撞 1q6zwe3）", () => {
  const richSchema = new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: { content: "inline*", group: "block" },
      heading: {
        content: "inline*",
        group: "block",
        attrs: { level: { default: 2 } },
      },
      bullet_list: { content: "list_item+", group: "block" },
      list_item: { content: "paragraph+" },
      math_inline: {
        inline: true,
        group: "inline",
        atom: true,
        attrs: { value: { default: "" } },
      },
      text: { group: "inline" },
    },
  });

  it("纯文本段落与旧 cvHash(type, textContent) 完全兼容", () => {
    const p = richSchema.node("paragraph", null, [richSchema.text("普通段落文本")]);
    expect(hashNode(p)).toBe(cvHash("paragraph", "普通段落文本"));
  });

  it("独立公式段落按 math_inline.attrs.value 区分，不再碰撞到空段落 1q6zwe3", () => {
    const emptyP = richSchema.node("paragraph");
    const m1 = richSchema.node("paragraph", null, [
      richSchema.node("math_inline", { value: "\\lim_{n\\to\\infty}D(r_n)=1" }),
    ]);
    const m2 = richSchema.node("paragraph", null, [
      richSchema.node("math_inline", { value: "\\sum_{k=0}^{n}\\frac{1}{k!}" }),
    ]);
    const m1Same = richSchema.node("paragraph", null, [
      richSchema.node("math_inline", { value: "\\lim_{n\\to\\infty}D(r_n)=1" }),
    ]);
    expect(hashNode(emptyP)).toBe(cvHash("paragraph", ""));
    expect(hashNode(m1)).not.toBe(hashNode(emptyP));
    expect(hashNode(m1)).not.toBe(hashNode(m2));
    expect(hashNode(m1)).toBe(hashNode(m1Same));
  });

  it("不同级别标题与不同项拆分的列表不再碰撞", () => {
    const h2 = richSchema.node("heading", { level: 2 }, [richSchema.text("小结")]);
    const h3 = richSchema.node("heading", { level: 3 }, [richSchema.text("小结")]);
    expect(hashNode(h2)).not.toBe(hashNode(h3));

    const l1 = richSchema.node("bullet_list", null, [
      richSchema.node("list_item", null, [richSchema.node("paragraph", null, [richSchema.text("abc")])]),
    ]);
    const l2 = richSchema.node("bullet_list", null, [
      richSchema.node("list_item", null, [richSchema.node("paragraph", null, [richSchema.text("a")])]),
      richSchema.node("list_item", null, [richSchema.node("paragraph", null, [richSchema.text("bc")])]),
    ]);
    expect(hashNode(l1)).not.toBe(hashNode(l2));
  });
});
