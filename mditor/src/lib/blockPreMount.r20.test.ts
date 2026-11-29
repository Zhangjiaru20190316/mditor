// blockPreMount R20 契约测试：挂载后高度定型跟踪（ResizeObserver）。
// 背景（真实滚轮探针 perf/tmp-r20 实锤）：
//  - 块级公式的 KaTeX 预览异步出现，首挂高度是中间态；语言包迟到时重校验链
//    （6 帧）盯不到，残余高度差裸奔 → 本模块用共享 ResizeObserver 跟踪到高度稳定。
//  - 第一版跟踪对同一次挂载生长和 recheck 链各补一次（+89.2/+89.2 双写）；
//    第二版把 c-v 跳过态块的「pin 改写 → 盒子尺寸变化」当成内容长高，而那次位移
//    cvdeco-comp 已补（+480/+479.4 双写）——两条都写成用例锁死。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __resetBlockPreMountForTest, setBlockPreMountEnabled } from "./blockPreMount";

function stubRect(el: HTMLElement, top: number, height: number): void {
  el.getBoundingClientRect = () =>
    ({ top, bottom: top + height, left: 0, right: 800, height, width: 800 }) as DOMRect;
}

function makeHost(docH = 20000): { host: HTMLElement; pm: HTMLElement } {
  const host = document.createElement("div");
  host.className = "mditor-editor-host";
  host.dataset.big = "";
  const milk = document.createElement("div");
  milk.className = "mditor-milkdown";
  const pm = document.createElement("div");
  pm.className = "ProseMirror";
  milk.appendChild(pm);
  host.appendChild(milk);
  document.body.appendChild(host);
  stubRect(host, 0, 800);
  Object.defineProperty(host, "clientHeight", { value: 800, configurable: true });
  Object.defineProperty(host, "scrollHeight", { value: docH, configurable: true });
  return { host, pm };
}

function makeBlock(pm: HTMLElement, top: number, height: number): HTMLElement {
  const el = document.createElement("div");
  el.className = "milkdown-code-block";
  stubRect(el, top, height);
  const pre = document.createElement("pre");
  pre.className = "milkdown-code-block-placeholder";
  el.appendChild(pre);
  pm.appendChild(el);
  return el;
}

/** 手动帧泵：flush(n) 精确推进 n 帧。 */
function manualFrames(): { flush: (frames?: number) => void; restore: () => void } {
  const q: FrameRequestCallback[] = [];
  const orig = window.requestAnimationFrame;
  window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    q.push(cb);
    return q.length;
  }) as typeof requestAnimationFrame;
  return {
    flush(frames = 1) {
      for (let i = 0; i < frames; i++) {
        const cbs = q.splice(0);
        for (const cb of cbs) cb(performance.now());
      }
    },
    restore() {
      window.requestAnimationFrame = orig;
    },
  };
}

/** 假 ResizeObserver：记录被观察元素，fire(el) 手动派发一次尺寸变化通知。 */
function installFakeRO(): { targets: Set<Element>; fire: (el: Element) => void } {
  const targets = new Set<Element>();
  let lastCb: ResizeObserverCallback | null = null;
  class FakeRO {
    constructor(cb: ResizeObserverCallback) {
      lastCb = cb;
    }
    observe(el: Element) {
      targets.add(el);
    }
    unobserve(el: Element) {
      targets.delete(el);
    }
    disconnect() {
      targets.clear();
    }
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeRO;
  return {
    targets,
    fire(el: Element) {
      lastCb?.([{ target: el } as ResizeObserverEntry], null as unknown as ResizeObserver);
    },
  };
}

type Stats = {
  compCount: number;
  settleResizes: number;
  settleComps: number;
};
const stats = (): Stats =>
  (window as unknown as { __blockPreMountStats: () => Stats }).__blockPreMountStats();

/** 上滚冷块首挂的标准场景：视口顶上方 500px 的冷块，挂载同步完成时高度未变。 */
function armColdAboveMount(): { host: HTMLElement; el: HTMLElement } {
  const { host, pm } = makeHost();
  const el = makeBlock(pm, -500, 70);
  host.scrollTop = 5000;
  (window as unknown as Record<string, unknown>).__codeBlockPreMount = (target: Element) => {
    target.removeChild(target.firstChild!);
    stubRect(target as HTMLElement, -500, 70);
    return true;
  };
  (window as unknown as Record<string, unknown>).__blockPreMountCfg = { on: true, bandPx: 800, perFrame: 4 };
  setBlockPreMountEnabled(true);
  return { host, el };
}

const microtask = () => Promise.resolve();

describe("blockPreMount R20（挂载后高度定型跟踪）", () => {
  beforeEach(() => {
    __resetBlockPreMountForTest();
    document.body.innerHTML = "";
    (window as unknown as Record<string, unknown>).__blockPreMountCfg = undefined;
    (window as unknown as Record<string, unknown>).__codeBlockPreMount = undefined;
  });
  afterEach(() => {
    __resetBlockPreMountForTest();
    delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
  });

  it("挂载后开始跟踪该块（ResizeObserver.observe）", async () => {
    const ro = installFakeRO();
    const { el } = armColdAboveMount();
    const frames = manualFrames();
    try {
      window.dispatchEvent(new WheelEvent("wheel", { deltaY: -300 }));
      frames.flush(1);
      await microtask();
      expect(ro.targets.has(el)).toBe(true);
    } finally {
      frames.restore();
    }
  });

  it("预览迟到超出重校验窗：定型跟踪补差，且同一次变化只补一次", async () => {
    const ro = installFakeRO();
    const { host, el } = armColdAboveMount();
    const frames = manualFrames();
    try {
      window.dispatchEvent(new WheelEvent("wheel", { deltaY: -300 }));
      frames.flush(1);
      await microtask();
      // 重校验链只盯 6 帧：期间高度未变 → 链自行摘除（未补）
      frames.flush(8);
      expect(host.scrollTop).toBe(5000);
      expect(stats().compCount).toBe(0);
      // 预览迟到（语言包首次加载）：70 → 138，差 +68
      stubRect(el, -500, 138);
      ro.fire(el);
      expect(host.scrollTop).toBe(5068);
      expect(stats()).toMatchObject({ compCount: 1, settleResizes: 1, settleComps: 1 });
      // 无变化的通知：不再写
      ro.fire(el);
      expect(host.scrollTop).toBe(5068);
      expect(stats().compCount).toBe(1);
    } finally {
      frames.restore();
    }
  });

  it("重校验窗内已有链盯着：定型跟踪不重复补偿（同一次生长只补一次）", async () => {
    const ro = installFakeRO();
    const { host, el } = armColdAboveMount();
    const frames = manualFrames();
    try {
      window.dispatchEvent(new WheelEvent("wheel", { deltaY: -300 }));
      frames.flush(1);
      await microtask();
      stubRect(el, -500, 138); // 语言包很快到（窗内）
      ro.fire(el); // RO 通知先到：有 pending → 只跟高度，不补
      expect(host.scrollTop).toBe(5000);
      // 通知确实到了处理器（防「假观察器没接上」造成的空过）
      expect(stats().settleResizes).toBe(1);
      frames.flush(1); // sweep → processUpPending 补 +68
      expect(host.scrollTop).toBe(5068);
      ro.fire(el);
      frames.flush(8);
      expect(host.scrollTop).toBe(5068);
      expect(stats()).toMatchObject({ compCount: 1, settleComps: 0 });
    } finally {
      frames.restore();
    }
  });

  it("c-v 跳过态的块：pin 改写造成的盒子尺寸变化不补偿；回到变现态后继续跟踪真实生长", async () => {
    const ro = installFakeRO();
    const { host, el } = armColdAboveMount();
    const frames = manualFrames();
    try {
      window.dispatchEvent(new WheelEvent("wheel", { deltaY: -300 }));
      frames.flush(1);
      await microtask();
      frames.flush(8); // 重校验链摘除
      expect(host.scrollTop).toBe(5000);
      // 块滚出渲染窗、被 c-v:auto 跳过：改 pin 让它的盒子从 70 变 200
      (
        el as unknown as { checkVisibility: (o?: { contentVisibilityAuto?: boolean }) => boolean }
      ).checkVisibility = (o) => (o?.contentVisibilityAuto ? false : true);
      stubRect(el, -500, 200);
      ro.fire(el);
      expect(host.scrollTop).toBe(5000);
      expect(stats()).toMatchObject({ settleResizes: 1, settleComps: 0 }); // 通知到了、按规则不补
      // 回到变现态后内容继续长高 200 → 260：按「跳过态后的新基线」补差
      (el as unknown as { checkVisibility: () => boolean }).checkVisibility = () => true;
      stubRect(el, -500, 260);
      ro.fire(el);
      expect(host.scrollTop).toBe(5060);
    } finally {
      frames.restore();
    }
  });

  it("块整体在视口内（落点挂载）时长高：只刷新高度表，不写 scrollTop", async () => {
    const ro = installFakeRO();
    const { host, pm } = makeHost();
    const el = makeBlock(pm, 200, 70); // 视口内冷块
    host.scrollTop = 5000;
    (window as unknown as Record<string, unknown>).__codeBlockPreMount = (target: Element) => {
      target.removeChild(target.firstChild!);
      stubRect(target as HTMLElement, 200, 70);
      return true;
    };
    (window as unknown as Record<string, unknown>).__blockPreMountCfg = { on: true, bandPx: 800, perFrame: 4 };
    setBlockPreMountEnabled(true);
    const frames = manualFrames();
    try {
      host.scrollTop = 6000; // 程序化大跳 → 跳落点例外
      host.dispatchEvent(new Event("scroll"));
      frames.flush(1);
      await microtask();
      expect(ro.targets.has(el)).toBe(true);
      stubRect(el, 200, 171); // 预览出现 +101
      ro.fire(el);
      expect(host.scrollTop).toBe(6000); // 视口内生长无法补偿（推下方内容）
      expect(stats()).toMatchObject({ settleResizes: 1, settleComps: 0, compCount: 0 });
    } finally {
      frames.restore();
    }
  });
});
