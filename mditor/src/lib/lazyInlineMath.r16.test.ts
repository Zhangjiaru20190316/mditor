// R16 契约测试：恢复落位收尾的行内公式「变现带激活 + 队首重排」（fix-2b）。
// jsdom 无布局（gBCR 全 0）：数值路径由探针覆盖，此处钉「无文档/空队列下
// 的安全性契约」与统计出口字段（restorePrioritized 只增不破——ABAB 语义）。
import { beforeEach, describe, expect, it } from "vitest";
import {
  __resetRenderPumpForTest,
  getMathPumpStats,
  prioritizeRestoreBandMath,
  setLazyInlineMathEnabled,
} from "./lazyInlineMath";

describe("R16 fix-2b：prioritizeRestoreBandMath（落位收尾变现带优先）", () => {
  beforeEach(() => {
    __resetRenderPumpForTest();
    setLazyInlineMathEnabled(true);
  });

  it("无编辑器 DOM / 空队列时静默不抛（幂等安全）", () => {
    expect(() => prioritizeRestoreBandMath()).not.toThrow();
  });

  it("getMathPumpStats 含 restorePrioritized 字段（统计出口只增不破）", () => {
    const s = getMathPumpStats();
    expect(typeof s.restorePrioritized).toBe("number");
    expect(s.restorePrioritized).toBeGreaterThanOrEqual(0);
  });
});
