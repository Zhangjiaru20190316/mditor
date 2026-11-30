// blockPreMount R21 契约测试：跳过态预挂载块的「变现长高」必须被定型跟踪补上。
// 背景（真实滚轮探针 perf/tmp-r21 实锤，修复前）：开档后位置未稳时，预挂载把视口
// 上方 1300~2300px 的块级公式在 c-v 跳过态就挂好了；跳过态的盒子由 pin + min-height
// 预留决定，而这个 pin 是占位高（refreshCvPinForBlock 对跳过态早退，挂载态真实高度
// 没量到）。旧逻辑挂载 4s 后一律收尾——用户停顿几秒再上滚，块进入渲染窗变现时从
// 59px 长到 116~162px，无人补偿：68KB 档一次上滚 12 处、视口内容顺向多走 678px。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Schema, Node as PMNode } from "@milkdown/prose/model";
import { EditorState } from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import { __resetBlockPreMountForTest, setBlockPreMountEnabled } from "./blockPreMount";
import {
  __resetCvWarmForTest,
  createCvIntrinsicPlugin,
  cvClearStore,
  cvHash,
  hasCodeBlockReserve,
  noteCvSize,
  setCvFontsReadyForTest,
} from "./cvMemory";

const SRC = "x^2 + y^2 = z^2";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { content: "inline*", group: "block", toDOM: () => ["p", 0] },
    code_block: { content: "text*", group: "block", defining: true },
    text: { group: "inline" },
  },
  marks: {},
});

type Cv = Element & {
  checkVisibility?: (o?: { contentVisibilityAuto?: boolean }) => boolean;
};

function stubRect(el: Element, top: number, height: number): void {
  el.getBoundingClientRect = () =>
    ({ top, bottom: top + height, left: 0, right: 800, height, width: 800 }) as DOMRect;
}

/** 视口顶上方 1500px 的未挂载公式块（占位高 59.2 = 预留）+ 视口内一个普通段落。 */
function makeScene(): { host: HTMLElement; pm: HTMLElement; el: HTMLElement; view: EditorView } {
  document.body.innerHTML = "";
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
  Object.defineProperty(host, "scrollHeight", { value: 20000, configurable: true });
  host.scrollTop = 5000;

  const el = document.createElement("div");
  el.className = "milkdown-code-block";
  const pre = document.createElement("pre");
  pre.className = "milkdown-code-block-placeholder";
  el.appendChild(pre);
  pm.appendChild(el);
  const p = document.createElement("p");
  pm.appendChild(p);
  stubRect(el, -1500, 59.2);
  stubRect(p, 0, 32);

  const doc = PMNode.fromJSON(schema, {
    type: "doc",
    content: [
      { type: "code_block", content: [{ type: "text", text: SRC }] },
      { type: "paragraph", content: [{ type: "text", text: "段落" }] },
    ],
  });
  const posOf = [0, doc.child(0).nodeSize];
  const els: Element[] = [el, p];
  const view = {
    dom: pm,
    state: EditorState.create({ doc }),
    composing: false,
    dispatch: vi.fn(),
    domObserver: { stop: vi.fn(), start: vi.fn() },
    posAtDOM: (node: Element) => {
      const i = els.indexOf(node);
      return i >= 0 ? posOf[i] + 1 : 0;
    },
    nodeDOM: (pos: number) => {
      const i = posOf.indexOf(pos);
      return i >= 0 ? els[i] : null;
    },
  } as unknown as EditorView;
  return { host, pm, el, view };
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

type Stats = { compCount: number; settleResizes: number; settleComps: number; mounted: number };
const stats = (): Stats =>
  (window as unknown as { __blockPreMountStats: () => Stats }).__blockPreMountStats();

describe("blockPreMount R21（跳过态预挂载块的变现长高）", () => {
  let ro: { targets: Set<Element>; fire: (el: Element) => void };
  let frames: ReturnType<typeof manualFrames>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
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
    ro = {
      targets,
      fire: (el: Element) => lastCb?.([{ target: el } as ResizeObserverEntry], null as unknown as ResizeObserver),
    };
    __resetBlockPreMountForTest();
    __resetCvWarmForTest();
    cvClearStore();
    setCvFontsReadyForTest(true);
    (window as unknown as Record<string, unknown>).__blockPreMountCfg = {
      on: true,
      bandPx: 2000,
      perFrame: 4,
    };
  });

  afterEach(() => {
    frames?.restore();
    __resetBlockPreMountForTest();
    __resetCvWarmForTest();
    cvClearStore();
    setCvFontsReadyForTest(true);
    (window as unknown as Record<string, unknown>).__blockPreMountCfg = undefined;
    (window as unknown as Record<string, unknown>).__codeBlockPreMount = undefined;
    document.body.replaceChildren();
    delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
    vi.useRealTimers();
  });

  /** 预挂载的微任务段（refresh + 补偿 + watch）跑完，并让 6 帧重校验链自行摘除。 */
  async function settleMount(): Promise<void> {
    await Promise.resolve();
    frames.flush(8);
  }

  /** 落地场景：占位块带表内高度 → 水合出预留 → 预挂载在跳过态挂好（盒子高度不变）。 */
  function mountWhileSkipped(): { host: HTMLElement; el: HTMLElement } {
    noteCvSize(cvHash("code_block", SRC), 800, 30.1); // 克隆尺量到的占位自然高（content-box）
    const { host, el, view } = makeScene();
    const plugin = createCvIntrinsicPlugin();
    const handle = plugin.spec.view?.(view); // armCvWarm + hydrateKnownPins：落 pin + min-height 预留
    if (!handle) throw new Error("cvIntrinsicPlugin 未提供 view 钩子");
    expect(hasCodeBlockReserve(el)).toBe(true);
    // jsdom 不解析 box-sizing（按 content-box）、padding/border 取 0 → 预留 = content-box 高
    expect(el.style.getPropertyValue("min-height")).toBe("30.1px");
    // 块在视口上方 1500px：仍在浏览器渲染窗之外（c-v 跳过态）
    (el as Cv).checkVisibility = (o) => (o?.contentVisibilityAuto ? false : true);
    (window as unknown as Record<string, unknown>).__codeBlockPreMount = (target: Element) => {
      target.removeChild(target.firstChild!);
      const tools = document.createElement("div");
      tools.className = "tools";
      target.appendChild(tools);
      return true; // 跳过态：挂载不改变盒子高度（仍由 pin/预留决定）
    };
    setBlockPreMountEnabled(true);
    frames = manualFrames();
    window.dispatchEvent(new WheelEvent("wheel", { deltaY: -300 }));
    frames.flush(1);
    return { host, el };
  }

  it("挂载 4s 后仍在跳过态且预留未撤：定型跟踪不收尾（续观察）", async () => {
    const { el } = mountWhileSkipped();
    await settleMount();
    expect(ro.targets.has(el)).toBe(true);
    expect(hasCodeBlockReserve(el)).toBe(true); // 跳过态：挂载态高度没量到，预留还在
    vi.advanceTimersByTime(4100); // 旧逻辑在此收尾
    expect(ro.targets.has(el)).toBe(true);
    vi.advanceTimersByTime(4100); // 再过一个观察窗：仍未变现，继续观察
    expect(ro.targets.has(el)).toBe(true);
  });

  it("变现长高（视口上方）：paint 前同帧补写 scrollTop，并把挂载态高度写回（撤预留）；随后收尾", async () => {
    const { host, el } = mountWhileSkipped();
    await settleMount();
    vi.advanceTimersByTime(4100); // 用户停顿几秒后才滚到
    expect(ro.targets.has(el)).toBe(true);
    // 块进入渲染窗变现：盒子从预留 59.2 长到挂载态真实高度 148.4
    (el as Cv).checkVisibility = () => true;
    stubRect(el, -1500, 148.4);
    ro.fire(el);
    expect(host.scrollTop).toBe(5089.2); // +89.2：视口内容视觉零位移
    expect(stats()).toMatchObject({ compCount: 1, settleResizes: 1, settleComps: 1 });
    expect(hasCodeBlockReserve(el)).toBe(false); // 预留撤掉，由真实内容定高
    expect(el.style.getPropertyValue("min-height")).toBe("");
    expect(el.style.getPropertyValue("contain-intrinsic-size")).toBe("800px 148.4px"); // pin = 挂载态高度
    vi.advanceTimersByTime(900); // 静默 800ms 后收尾
    expect(ro.targets.has(el)).toBe(false);
  });

  it("变现长高但块在视口下方（下滚进入）：不写 scrollTop，同样刷新高度表并撤预留", async () => {
    const { host, el } = mountWhileSkipped();
    await settleMount();
    stubRect(el, 1200, 59.2); // 块在视口下方
    vi.advanceTimersByTime(4100);
    expect(ro.targets.has(el)).toBe(true);
    (el as Cv).checkVisibility = () => true;
    stubRect(el, 1200, 148.4);
    ro.fire(el);
    expect(host.scrollTop).toBe(5000);
    expect(stats()).toMatchObject({ settleComps: 0, settleResizes: 1 });
    expect(hasCodeBlockReserve(el)).toBe(false);
    expect(el.style.getPropertyValue("contain-intrinsic-size")).toBe("800px 148.4px");
  });

  it("观察期内被拆回占位（teardown）：到期照常收尾，不滞留观察", async () => {
    const { el } = mountWhileSkipped();
    await settleMount();
    const pre = document.createElement("pre");
    pre.className = "milkdown-code-block-placeholder";
    el.replaceChildren(pre);
    vi.advanceTimersByTime(4100);
    expect(ro.targets.has(el)).toBe(false);
  });

  it("回滚守卫（变异检查锚点）：跳过态期间 RO 通知只更新基线、不补偿", async () => {
    const { host, el } = mountWhileSkipped();
    await settleMount();
    stubRect(el, -1500, 75); // 跳过态改 pin → 盒子尺寸变化（cvdeco-comp 已补）
    ro.fire(el);
    expect(host.scrollTop).toBe(5000);
    expect(stats()).toMatchObject({ settleComps: 0, settleResizes: 1 });
    expect(ro.targets.has(el)).toBe(true); // 观察窗保持全长
  });
});
