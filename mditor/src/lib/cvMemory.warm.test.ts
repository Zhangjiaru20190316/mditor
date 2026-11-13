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
  cvClearStore,
  cvHash,
  cvSizeFor,
  noteCvSize,
} from "./cvMemory";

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

function buildHost(): { host: HTMLElement; milk: HTMLElement; pm: HTMLElement } {
  document.body.replaceChildren();
  const host = document.createElement("div");
  host.className = "mditor-editor-host";
  const milk = document.createElement("div");
  milk.className = "mditor-milkdown";
  const pm = document.createElement("div");
  pm.className = "ProseMirror";
  milk.appendChild(pm);
  host.appendChild(milk);
  document.body.appendChild(host);
  return { host, milk, pm };
}

const { ensureRuler, measureByClone } = __cvWarmInternalsForTest();

afterEach(() => {
  __resetCvWarmForTest();
  cvClearStore();
  document.body.replaceChildren();
});

describe("R14 克隆量测尺（cv-warm-ruler）DOM 契约", () => {
  it("尺挂在 .mditor-milkdown 下（app 自有 DOM，PM 只辖 .ProseMirror 子树）、带 ProseMirror 类命中同排版后代选择器、懒建幂等", () => {
    const { milk } = buildHost();
    const r1 = ensureRuler();
    expect(r1).not.toBeNull();
    expect(r1!.parentElement).toBe(milk);
    expect(r1!.className).toContain("ProseMirror");
    expect(r1!.className).toContain("cv-warm-ruler");
    expect(ensureRuler()).toBe(r1); // 懒建幂等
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
    const { milk } = buildHost();
    const r1 = ensureRuler()!;
    expect(r1.parentElement).toBe(milk);
    r1.remove(); // 模拟宿主重建
    const r2 = ensureRuler()!;
    expect(r2).not.toBe(r1);
    expect(r2.parentElement).toBe(milk);
  });

  it("高度表正常写入路径不受量测尺影响（数值口径由 learnVisibleSizes/探针覆盖）", () => {
    const node = paraNode("乙");
    expect(noteCvSize(cvHash(node.type.name, node.textContent), 800, 57)).toBe(true);
    expect(cvSizeFor(cvHash(node.type.name, node.textContent))).toEqual({ w: 800, h: 57 });
  });
});
