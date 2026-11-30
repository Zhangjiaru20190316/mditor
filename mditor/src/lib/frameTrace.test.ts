// @vitest-environment jsdom
// R21 观测补点 frameTrace 的契约：默认关零开销直通；开启后按帧桶累加、异常
// 原样上抛、快照行与相位表同序。
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachFrameTraceGlobal,
  frameTraceAdd,
  frameTraceOn,
  frameTraceReset,
  frameTraceStats,
  span,
} from "./frameTrace";

type Win = Window & { __frameTraceCfg?: { on?: boolean } };

let rafQueue: FrameRequestCallback[] = [];
let rafSpy: ReturnType<typeof vi.spyOn> | null = null;

function flushRaf(t = 1000): void {
  const q = rafQueue;
  rafQueue = [];
  for (const cb of q) cb(t);
}

afterEach(() => {
  delete (window as Win).__frameTraceCfg;
  frameTraceReset();
  rafSpy?.mockRestore();
  rafSpy = null;
  rafQueue = [];
});

describe("frameTrace（R21 观测补点）", () => {
  it("默认关：span 直通——不读时钟、不起 rAF、返回值与异常原样透传", () => {
    const nowSpy = vi.spyOn(performance, "now");
    expect(frameTraceOn()).toBe(false);
    expect(span("x", () => 7)).toBe(7);
    expect(() => span("x", () => {
      throw new Error("boom");
    })).toThrow("boom");
    expect(nowSpy).not.toHaveBeenCalled();
    const s = frameTraceStats();
    expect(s.on).toBe(false);
    expect(s.phases).toEqual([]);
    expect(s.frames).toEqual([]);
    nowSpy.mockRestore();
  });

  it("开启后：耗时记进当前帧桶，rAF 回调划分帧；快照行与相位表同序", () => {
    (window as Win).__frameTraceCfg = { on: true };
    rafQueue = [];
    rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
    expect(frameTraceOn()).toBe(true);

    span("warm.scroll", () => 1);
    span("pump.frame", () => 2);
    span("warm.scroll", () => 3);
    flushRaf(1000); // 第一帧结束
    span("pump.frame", () => 4);
    flushRaf(1016); // 第二帧结束

    const s = frameTraceStats();
    expect(s.on).toBe(true);
    expect(s.frames.length).toBe(2);
    const wi = s.phases.indexOf("warm.scroll");
    const pi = s.phases.indexOf("pump.frame");
    expect(wi).toBeGreaterThanOrEqual(0);
    expect(pi).toBeGreaterThanOrEqual(0);
    // 第一帧：warm.scroll 两次、pump.frame 一次；第二帧：只有 pump.frame
    expect(s.frames[0][1][wi]).toBeGreaterThan(0);
    expect(s.frames[0][1][pi]).toBeGreaterThan(0);
    expect(s.frames[1][1][wi]).toBe(0);
    expect(s.frames[1][1][pi]).toBeGreaterThan(0);
    expect(s.totals["warm.scroll"].n).toBe(2);
    expect(s.totals["pump.frame"].n).toBe(2);
  });

  it("开启后 fn 抛错：异常上抛且这一笔仍被记录", () => {
    (window as Win).__frameTraceCfg = { on: true };
    rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
    expect(() => span("bad", () => {
      throw new Error("x");
    })).toThrow("x");
    expect(frameTraceStats().totals.bad.n).toBe(1);
  });

  it("frameTraceAdd 忽略非法耗时；reset 清空累计与帧", () => {
    (window as Win).__frameTraceCfg = { on: true };
    rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    frameTraceAdd("k", 5);
    frameTraceAdd("k", Number.NaN);
    frameTraceAdd("k", -1);
    expect(frameTraceStats().totals.k).toEqual({ n: 1, ms: 5, max: 5 });
    frameTraceReset();
    expect(frameTraceStats().totals).toEqual({});
  });

  it("attachFrameTraceGlobal 挂 window.__frameTraceStats / __frameTraceReset", () => {
    attachFrameTraceGlobal();
    const w = window as unknown as Record<string, unknown>;
    expect(typeof w.__frameTraceStats).toBe("function");
    expect(typeof w.__frameTraceReset).toBe("function");
    delete w.__frameTraceStats;
    delete w.__frameTraceReset;
  });
});
