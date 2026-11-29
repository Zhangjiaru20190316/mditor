// R18/R19 契约测试（lazyInlineMath 侧）：上向激活/渲染带覆盖渲染窗前沿。
// R18 曾因 cvMemory ProseMirror DecorationSet 的 O(N×M) 200ms 阻塞导致 rAF
// 饥饿而将 2400 回滚回 1800；R19 彻底移除 DecorationSet 通道解除帧预算竞争后，
// UP_BAND_PX 提升至 2600，稳定覆盖 WebView2 154 实测 ~2200px 渲染窗前沿。
import { describe, expect, it } from "vitest";
import { UP_BAND_PX } from "./lazyInlineMath";

describe("R19：UP_BAND_PX 对齐并越过 ~2200px 浏览器渲染窗", () => {
  it("上带 = 2600（覆盖 WebView2 154 实测 1941~2209px 变现前沿）", () => {
    expect(UP_BAND_PX).toBe(2600);
  });

  it("上向带显著宽于下向带（FORWARD_BAND 800）：变现前沿只在上向构成风险", () => {
    expect(UP_BAND_PX).toBeGreaterThan(2200);
  });
});
