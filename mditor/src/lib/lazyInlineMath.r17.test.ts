// R17 契约测试（lazyInlineMath 侧）：恢复覆盖窗内的泵帧预算提升（fix-7）。
// 背景：r16 终轮 P 族 n=69-117 / Σ780-1300 的 ±24 族 = 「变现先于渲染」
// ——pin 只能保住布局高度，公式后渲染照样移位；覆盖窗内泵提速是
// 「变现即终高」的另一半前提（只在静止补渲染路径生效，用户一滚即回）。
import { beforeEach, describe, expect, it } from "vitest";
import {
  __resetRenderPumpForTest,
  pumpFrameBudget,
  prioritizeRestoreBandMath,
  setLazyInlineMathEnabled,
} from "./lazyInlineMath";

describe("R17 fix-7：pumpFrameBudget（覆盖窗内泵帧预算提升）", () => {
  beforeEach(() => {
    __resetRenderPumpForTest();
    setLazyInlineMathEnabled(true);
  });

  it("窗外 = 普通档，窗内 = 恢复档，边界时刻已出窗（< 严格小于）", () => {
    const NORMAL = pumpFrameBudget(1000, 0);
    const RESTORE = pumpFrameBudget(1000, 2000);
    expect(RESTORE).toBeGreaterThan(NORMAL); // 提速档必须真的更快
    expect(pumpFrameBudget(1999, 2000)).toBe(RESTORE); // 窗内
    expect(pumpFrameBudget(2000, 2000)).toBe(NORMAL); // 边界出窗（严格小于）
    expect(pumpFrameBudget(2001, 2000)).toBe(NORMAL); // 出窗回落
  });

  it("prioritizeRestoreBandMath 后幂等安全（jsdom 无布局，逐帧重扫不抛）", () => {
    expect(() => prioritizeRestoreBandMath()).not.toThrow();
    expect(() => prioritizeRestoreBandMath()).not.toThrow();
  });
});
