// @vitest-environment jsdom
// R17 契约测试（cvMemory 侧）：恢复覆盖窗快车道（fix-6）。
// 背景：r17baseA2 precheck 实锤——落位收尾后首滚前上方带装饰覆盖仅 15/35
// （r16G-A3 轮 6/17），recurring 跳变值 64/81.5/180.3/228.5 均为
// real−48（3em 占位裸变现）指纹；根修 = 覆盖窗内量测/派发走专用预算
// （用户未交互长帧不可见，yield 即退回普通节拍）。
import { beforeEach, describe, expect, it } from "vitest";
import {
  __cvWarmInternalsForTest,
  __resetCvWarmForTest,
  prewarmShouldYield,
} from "./cvMemory";

describe("R17 fix-6：覆盖窗观测口径（statsSnapshot 字段只增不破）", () => {
  beforeEach(() => {
    __resetCvWarmForTest();
  });

  it("restoreCoverFlushes / restoreSweeps 存在且复位归零", () => {
    const { statsSnapshot } = __cvWarmInternalsForTest();
    const s = statsSnapshot();
    expect(typeof s.restoreCoverFlushes).toBe("number");
    expect(typeof s.restoreSweeps).toBe("number");
    expect(s.restoreCoverFlushes).toBe(0);
    expect(s.restoreSweeps).toBe(0);
  });
});

describe("R17 语义回归：覆盖窗让位判定沿用用户输入口径", () => {
  it("prewarmShouldYield 只认用户输入时间戳（程序化落位写入不触发让位）", () => {
    // hookUserScrollOnce 只挂 wheel/touchmove/keydown——scrollTop 写入不
    // 进此路径；覆盖窗的 yield 终止条件因此不会被落位自身的滚动事件误触。
    expect(prewarmShouldYield(1000, 1000)).toBe(true); // 刚输入
    expect(prewarmShouldYield(1000, 1000 + 499)).toBe(true); // 窗内
    expect(prewarmShouldYield(1000, 1000 + 501)).toBe(false); // 窗外
  });
});
