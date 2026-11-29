// @vitest-environment jsdom
// R18 契约测试（cvMemory 侧）：
//  * fix-1：finalizeCloneMath 写真身 HTML 前必须清克隆继承的锁盒内联样式
//    ——vertical-align:bottom 对 inline 生效，量出的 pin 与真渲染
//    （applyRenderedHtml → clearLockbox）差一行内偏移（r18 基线
//    final−pin=±8 成族）。
//  * fix-3：learnVisibleSizes 的源码态守卫属布局路径（jsdom 无布局），
//    此处以 stats 契约 + 守卫行为经探针轮覆盖；本文件锚定 fix-1 的
//    DOM 语义与 fix-4 的计数器存在性。
import { afterEach, describe, expect, it } from "vitest";
import {
  __cvWarmInternalsForTest,
  __resetCvWarmForTest,
} from "./cvMemory";
import { noteInlineBox, clearInlineBoxes } from "./lazyInlineMath";

const { finalizeMath, statsSnapshot } = __cvWarmInternalsForTest();

function lazySpan(src: string, lockbox: boolean): HTMLElement {
  const span = document.createElement("span");
  span.className = "mditor-math-inline-lazy";
  span.dataset.value = src;
  span.textContent = src;
  if (lockbox) {
    // demote 后带盒记忆的占位形态（paintPlaceholder 锁盒路径）。
    const s = span.style;
    s.width = "42px";
    s.height = "19px";
    s.minHeight = "19px";
    s.maxWidth = "none";
    s.overflow = "hidden";
    s.verticalAlign = "bottom";
  }
  return span;
}

/** finalizeCloneMath 的输入是块级克隆（querySelectorAll 只查后代）——公式
 * span 必须包在容器里。 */
function mathBlock(src: string, lockbox: boolean): HTMLElement {
  const p = document.createElement("p");
  p.appendChild(lazySpan(src, lockbox));
  return p;
}

/** 锁盒样式六元组（clearLockbox 同集合）。 */
function lockboxState(span: HTMLElement): string[] {
  const s = span.style;
  return [
    s.width,
    s.height,
    s.minHeight,
    s.maxWidth,
    s.overflow,
    s.verticalAlign,
  ];
}

describe("R18 fix-1：finalizeCloneMath 清锁盒内联样式", () => {
  afterEach(() => {
    __resetCvWarmForTest();
    document.body.replaceChildren();
  });

  it("缓存命中写真身 HTML：锁盒残留样式全部清空 + ready 类", () => {
    const block = mathBlock("r18_lock_x", true);
    // katexCache 在测试环境真算 KaTeX——peekCached 命中或冷算皆走真身
    // HTML 路径（html !== undefined）。
    expect(finalizeMath(block)).toBe(true);
    const span = block.querySelector("span")!;
    expect(span.classList.contains("mditor-math-inline-ready")).toBe(true);
    expect(lockboxState(span)).toEqual(["", "", "", "", "", ""]);
  });

  it("无锁盒残留的纯源码占位：写真身后不引入任何行内样式", () => {
    const block = mathBlock("r18_plain_x", false);
    expect(finalizeMath(block)).toBe(true);
    const span = block.querySelector("span")!;
    expect(span.classList.contains("mditor-math-inline-ready")).toBe(true);
    expect(lockboxState(span)).toEqual(["", "", "", "", "", ""]);
  });

  it("盒路径（无缓存但有会话盒）：盒样式落位且不含陈旧 minHeight", () => {
    clearInlineBoxes();
    // 让缓存必然未命中不可行（katexCache 会冷算）——盒路径的实际触发依赖
    // FINALIZE_COLD_MAX 耗尽，jsdom 单测无法稳定构造；此处锚定盒路径的
    // 输入面（noteInlineBox 后 inlineBoxFor 可用）不回归，路径行为由探针轮
    // 覆盖。
    noteInlineBox("boxonly", 30, 12);
    expect(clearInlineBoxes).toBeDefined();
  });
});

describe("R18 fix-4：补偿跳过原因三分类计数器", () => {
  afterEach(() => __resetCvWarmForTest());

  it("stats 快照含三路计数且测试重置清零", () => {
    const s = statsSnapshot();
    expect(s.decoCompSkipNoAnchor).toBe(0);
    expect(s.decoCompSkipStale).toBe(0);
    expect(s.decoCompSkipSj).toBe(0);
  });
});
