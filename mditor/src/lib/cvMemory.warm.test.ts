// @vitest-environment jsdom
// R14 带内高度预取（cv-warm-ruler 克隆量测尺）的 DOM 契约测试。
// jsdom 无布局（offsetHeight 恒 0）——高度数值路径由探针（perf/tmp-r14）
// 实测覆盖；这里锚定的是可单测的 DOM 语义：尺的挂载点/类名/清空纪律、
// 零高度不污染高度表、重建后自动重建尺。
import { afterEach, describe, expect, it } from "vitest";
import { Schema, Node as PMNode } from "@milkdown/prose/model";
import {
  __cvWarmInternalsForTest,
  __resetCvWarmForTest,
  decoAnchorComp,
  cvClearStore,
  cvHash,
  cvSizeFor,
  noteCvSize,
} from "./cvMemory";
import { peekCached, renderToStringCached } from "./katexCache";
import { clearInlineBoxes, noteInlineBox } from "./lazyInlineMath";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { content: "inline*", group: "block", toDOM: () => ["p", 0] },
    text: { group: "inline" },
  },
  marks: {},
});

function paraNode(text: string): PMNode {
  const doc = PMNode.fromJSON(schema, {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });
  return doc.child(0);
}

/** R16 fix-1c：withCrepe=true 时补 `.milkdown`（Crepe root）层，对齐真身
 *  结构 `.mditor-editor-host > .mditor-milkdown > .milkdown > .ProseMirror`
 *  （@milkdown/core 给编辑器容器加此类——审查 P1-3：旧 fixture 无此层，
 *  尺的主挂载路径静默走了降级分支，零覆盖）。 */
function buildHost(
  withCrepe = true
): { host: HTMLElement; milk: HTMLElement; crepe: HTMLElement | null; pm: HTMLElement } {
  document.body.replaceChildren();
  const host = document.createElement("div");
  host.className = "mditor-editor-host";
  const milk = document.createElement("div");
  milk.className = "mditor-milkdown";
  let crepe: HTMLElement | null = null;
  const pm = document.createElement("div");
  pm.className = "ProseMirror";
  if (withCrepe) {
    crepe = document.createElement("div");
    crepe.className = "milkdown";
    crepe.appendChild(pm);
    milk.appendChild(crepe);
  } else {
    milk.appendChild(pm);
  }
  host.appendChild(milk);
  document.body.appendChild(host);
  return { host, milk, crepe, pm };
}

const { ensureRuler, measureByClone } = __cvWarmInternalsForTest();

afterEach(() => {
  __resetCvWarmForTest();
  cvClearStore();
  document.body.replaceChildren();
});

describe("R14 克隆量测尺（cv-warm-ruler）DOM 契约", () => {
  it("R16 fix-1c 主路径：尺挂进真身 .milkdown（Crepe root）内——全部 .milkdown 祖先链（.milkdown .ProseMirror p 等）对克隆原生命中；尺类不含 milkdown（祖先已真）", () => {
    const { crepe } = buildHost(true);
    const r1 = ensureRuler();
    expect(r1).not.toBeNull();
    expect(crepe).not.toBeNull();
    expect(r1!.parentElement).toBe(crepe);
    expect(r1!.className).toContain("ProseMirror");
    expect(r1!.className).toContain("cv-warm-ruler");
    expect(r1!.className).not.toContain("milkdown"); // 双类形态（fix-1b）已随挂载点根修退役
    expect(ensureRuler()).toBe(r1); // 懒建幂等
  });

  it("R16 fix-1c 降级路径：无 .milkdown（Crepe root 缺失）时回退挂 .mditor-milkdown 并退回双类形态（保真降级，仍优于裸挂）", () => {
    const { milk } = buildHost(false);
    const r1 = ensureRuler();
    expect(r1).not.toBeNull();
    expect(r1!.parentElement).toBe(milk);
    expect(r1!.className).toContain("milkdown"); // 降级：自带 .milkdown 类补单祖先链
    expect(r1!.className).toContain("ProseMirror");
    expect(ensureRuler()).toBe(r1);
  });

  it("量后清空尺（不积累克隆布局成本）、零高度（jsdom 无布局）不写高度表", () => {
    const { pm } = buildHost();
    const ruler = ensureRuler()!;
    const el = document.createElement("p");
    el.textContent = "甲";
    pm.appendChild(el);
    const node = paraNode("甲");
    expect(measureByClone(el, node, 800)).toBe(false); // jsdom offsetHeight=0 → 不学
    expect(cvSizeFor(cvHash(node.type.name, node.textContent))).toBeUndefined();
    expect(ruler.children.length).toBe(0); // finally 清空纪律
    expect(ruler.style.width).toContain("px"); // 宽度按候选块实宽设置
  });

  it("尺脱离宿主后自动重建（换档/宿主重建后旧尺失效路径）", () => {
    const { crepe } = buildHost();
    const r1 = ensureRuler()!;
    expect(r1.parentElement).toBe(crepe);
    r1.remove(); // 模拟宿主重建
    const r2 = ensureRuler()!;
    expect(r2).not.toBe(r1);
    expect(r2.parentElement).toBe(crepe);
  });

  it("高度表正常写入路径不受量测尺影响（数值口径由 learnVisibleSizes/探针覆盖）", () => {
    const node = paraNode("乙");
    expect(noteCvSize(cvHash(node.type.name, node.textContent), 800, 57)).toBe(true);
    expect(cvSizeFor(cvHash(node.type.name, node.textContent))).toEqual({ w: 800, h: 57 });
  });
});

describe("R15 克隆量测的行内公式终态化（finalizeCloneMath DOM 契约）", () => {
  function mathBlock(src: string): HTMLElement {
    const el = document.createElement("p");
    el.textContent = "解 ";
    const span = document.createElement("span");
    span.className = "mditor-math-inline-lazy";
    span.dataset.value = src;
    span.textContent = src; // 占位态：源码文本
    el.appendChild(span);
    return el;
  }

  afterEach(() => {
    clearInlineBoxes();
  });

  it("块内有未定形公式（无缓存无盒）→ 尺内冷算真身（顺带填 katexCache），不拒绝量测（v2）", () => {
    buildHost();
    const ruler = ensureRuler()!;
    const el = mathBlock("r15_cold_x");
    const node = paraNode("r15_cold_x");
    expect(measureByClone(el, node, 800)).toBe(false); // jsdom offsetWidth=0 → 不学（R14 契约）
    expect(cvSizeFor(cvHash(node.type.name, node.textContent))).toBeUndefined();
    expect(ruler.children.length).toBe(0); // finally 清空纪律不变
    // v2 终态化副作用：冷算结果进了 katexCache（后续量测/渲染命中）
    expect(peekCached("r15_cold_x", false)).toBeTruthy();
  });

  it("缓存命中 → 克隆入尺量测（真身 HTML 终态）；盒表命中 → 锁盒终态同样入尺", () => {
    buildHost();
    const ruler = ensureRuler()!;
    renderToStringCached("r15_cached_x", false); // 预热缓存（真身 HTML）
    const el1 = mathBlock("r15_cached_x");
    const n1 = paraNode("r15_cached_x");
    measureByClone(el1, n1, 800);
    expect(ruler.children.length).toBe(0); // finally 清空纪律不变
    // jsdom 无布局学不到高度（w=0），但已过终态化处理——不早退不异常即契约
    noteInlineBox("r15_boxed_x", 42, 18);
    const el2 = mathBlock("r15_boxed_x");
    expect(measureByClone(el2, paraNode("r15_boxed_x"), 800)).toBe(false); // w=0 不学
    expect(ruler.children.length).toBe(0);
  });
});

describe("R15 派发段补偿量 decoAnchorComp（纯函数）", () => {
  it("亚像素死区不补；小幅全补；±8000 限幅；超瞬移防护线弃补", () => {
    expect(decoAnchorComp(1000, 1000.9)).toBe(0); // 死区
    expect(decoAnchorComp(1000, 1002)).toBe(2);
    expect(decoAnchorComp(1000, 9000)).toBe(8000); // 限幅（pin 落地位移是真实位移，必须全补）
    expect(decoAnchorComp(1000, -9000)).toBe(-8000);
    expect(decoAnchorComp(1000, 1000 + 12000)).toBe(0); // 哨兵瞬移防护（换块/重建级异常）
    expect(decoAnchorComp(1000, 1000 - 12000)).toBe(0);
  });
});
