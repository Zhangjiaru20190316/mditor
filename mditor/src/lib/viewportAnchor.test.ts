// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { matchAnchorIndex, __fingerprintForTest } from "./viewportAnchor";

describe("matchAnchorIndex（P1-4 恢复落点锚块匹配）", () => {
  const texts = [
    null, // widget（无指纹）
    "第一章 引言",
    "正文 A",
    "正文 B",
    "第二章 方法",
    null,
    "正文 C",
  ];
  const get = (i: number) => texts[i] ?? null;

  it("hits at the recorded index（无编辑的常规切回）", () => {
    expect(matchAnchorIndex(get, { text: "第二章 方法", index: 4 })).toBe(4);
    expect(matchAnchorIndex(get, { text: "第一章 引言", index: 1 })).toBe(1);
  });

  it("recovers when the index shifted（恢复前上方有过编辑）", () => {
    // 索引偏移 +2（上方插入两块）
    expect(matchAnchorIndex(get, { text: "第二章 方法", index: 6 })).toBe(4);
    // 索引偏移 -2（上方删了两块）
    expect(matchAnchorIndex(get, { text: "正文 A", index: 0 })).toBe(2);
  });

  it("probes near-before-far（等距时先验上方近邻）", () => {
    const dup = ["X", "A", "B", "target", "target", "C"];
    // 索引 3、4 同文：先验 3 直接命中。
    expect(matchAnchorIndex((i) => dup[i] ?? null, { text: "target", index: 3 })).toBe(3);
    // 先验 2 → 邻域扫描 d=1 先探 3（上方近邻）。
    expect(matchAnchorIndex((i) => dup[i] ?? null, { text: "target", index: 2 })).toBe(3);
  });

  it("gives up beyond the window or when the text is gone", () => {
    expect(matchAnchorIndex(get, { text: "已被删除的块", index: 3 })).toBe(-1);
    const far = Array.from({ length: 80 }, (_, i) => `块 ${i}`);
    expect(
      matchAnchorIndex((i) => far[i] ?? null, { text: "块 79", index: 0 }, 32)
    ).toBe(-1);
    // 放宽窗口后可达。
    expect(
      matchAnchorIndex((i) => far[i] ?? null, { text: "块 79", index: 0 }, 79)
    ).toBe(79);
  });

  it("empty anchor text never matches", () => {
    expect(matchAnchorIndex(get, { text: "", index: 1 })).toBe(-1);
  });
});

// R17 fix-10：渲染不变指纹——懒公式占位态与 KaTeX 渲染态 textContent 不同
// （源码文本 ↔ 字形文本），指纹必须归一到 data-value 源码，否则锚块找回
// 在「重解析 + 泵未渲染」窗口必然失配 → 纯 scrollTop 梯子被未长齐高度
// 钳制（落点漂移/落 0）。
describe("R17 fix-10：anchorFingerprint 渲染不变性", () => {
  function blockWithMath(inner: string): HTMLElement {
    const el = document.createElement("p");
    el.innerHTML = `在 x_0 处 <span class="mditor-math-inline-lazy" data-value="f(x_0)\\neq 0">${inner}</span> 连续`;
    return el;
  }

  it("占位态（源码文本）与渲染态（KaTeX 字形文本）指纹一致", () => {
    const placeholder = blockWithMath("f(x_0)\neq 0");
    const rendered = blockWithMath("<span class=\"katex\"><math><semantics>x</semantics></math>(x_0)≠0</span>");
    const fp1 = __fingerprintForTest(placeholder);
    const fp2 = __fingerprintForTest(rendered);
    expect(fp1).toBeTruthy();
    expect(fp1).toBe(fp2);
  });

  it("公式段在指纹中以源码出现（而非渲染态字形）", () => {
    const rendered = blockWithMath("<b>KaTeX 字形</b>");
    const fp = __fingerprintForTest(rendered);
    expect(fp).toContain("f(x_0)\\neq 0");
    expect(fp).not.toContain("KaTeX 字形");
  });

  it("无公式块行为不变（纯文本规范化）", () => {
    const el = document.createElement("p");
    el.textContent = "  普通   文本  ";
    expect(__fingerprintForTest(el)).toBe("普通 文本");
  });
});
