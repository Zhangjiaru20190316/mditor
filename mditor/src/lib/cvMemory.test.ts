import { afterEach, describe, expect, it } from "vitest";
import { Schema, Node as PMNode } from "@milkdown/prose/model";
import { EditorState } from "@milkdown/prose/state";
import {
  CV_STORE_CAP,
  PREWARM_MAX_CHUNK,
  PREWARM_MIN_CHUNK,
  PREWARM_START_CHUNK,
  cvClearStore,
  cvHash,
  cvStoreSize,
  cvSizeFor,
  createCvIntrinsicPlugin,
  cvIntrinsicKey,
  intrinsicStyleOf,
  nextChunkSize,
  noteCvSize,
  prewarmOrder,
  prewarmShouldYield,
  unlearnedOrder,
  prewarmAnchorComp,
} from "./cvMemory";

afterEach(() => cvClearStore());

describe("cvHash（内容寻址键）", () => {
  it("same content + type → same key; any difference → different key", () => {
    expect(cvHash("heading", "第1章")).toBe(cvHash("heading", "第1章"));
    expect(cvHash("heading", "第1章")).not.toBe(cvHash("paragraph", "第1章"));
    expect(cvHash("heading", "第1章")).not.toBe(cvHash("heading", "第2章"));
  });
});

describe("noteCvSize / cvSizeFor（高度表）", () => {
  it("stores and returns sizes; returns true only for new/changed entries", () => {
    expect(noteCvSize("k1", 800, 112)).toBe(true);
    expect(noteCvSize("k1", 800, 112)).toBe(false); // 完全相同
    expect(noteCvSize("k1", 800, 113)).toBe(false); // ±2px 内视为未变（量测噪声）
    expect(noteCvSize("k1", 800, 120)).toBe(true); // 实质变化
    expect(cvSizeFor("k1")).toEqual({ w: 800, h: 120 });
    expect(cvStoreSize()).toBe(1);
  });

  it("rejects invalid input", () => {
    expect(noteCvSize("", 10, 10)).toBe(false);
    expect(noteCvSize("k", 0, 10)).toBe(false);
    expect(noteCvSize("k", 10, -1)).toBe(false);
    expect(cvStoreSize()).toBe(0);
  });

  it("evicts the oldest half when exceeding the cap", () => {
    for (let i = 0; i < CV_STORE_CAP; i++) noteCvSize(`k${i}`, 100, i);
    expect(cvStoreSize()).toBe(CV_STORE_CAP);
    noteCvSize("fresh", 100, 1); // 触发淘汰
    expect(cvStoreSize()).toBeLessThanOrEqual(CV_STORE_CAP);
    expect(cvSizeFor("fresh")).toBeDefined();
    expect(cvSizeFor("k0")).toBeUndefined(); // 最旧的已被淘汰
    expect(cvSizeFor(`k${CV_STORE_CAP - 1}`)).toBeDefined(); // 较新的保留
  });
});

describe("intrinsicStyleOf（装饰 style）", () => {
  it("emits a two-value contain-intrinsic-size (width + height placeholders)", () => {
    expect(intrinsicStyleOf(812.4, 520.6)).toBe("contain-intrinsic-size: 812px 521px");
    expect(intrinsicStyleOf(0, 0)).toBe("contain-intrinsic-size: 1px 0px");
  });
});

describe("prewarmOrder（P0-1 预热顺序：视口优先、先下后上）", () => {
  it("band asc → doc end → band start-1 back to 0", () => {
    expect(prewarmOrder(10, 4, 7)).toEqual([4, 5, 6, 7, 8, 9, 3, 2, 1, 0]);
  });

  it("clamps out-of-range band", () => {
    // 负起点夹到 0：纯自顶向下（退化 = 旧行为）。
    expect(prewarmOrder(5, -3, 3)).toEqual([0, 1, 2, 3, 4]);
    // 带尾越过文末：向上段仍从带首前一块开始。
    expect(prewarmOrder(5, 3, 99)).toEqual([3, 4, 2, 1, 0]);
    // end < start：夹到空带，起点保持在视口处向上收尾。
    expect(prewarmOrder(4, 3, 1)).toEqual([3, 2, 1, 0]);
  });

  it("empty band degrades to pure top-down (old behavior)", () => {
    expect(prewarmOrder(6, 0, 0)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("covers every index exactly once regardless of band", () => {
    for (const [total, s, e] of [
      [100, 37, 42],
      [8088, 0, 0],
      [50, 48, 60],
      [1, 0, 1],
    ] as const) {
      const order = prewarmOrder(total, s, e);
      expect(order).toHaveLength(total);
      expect(new Set(order).size).toBe(total);
      expect(Math.min(...order)).toBe(0);
      expect(Math.max(...order)).toBe(total - 1);
    }
  });
});

describe("nextChunkSize（P0-2 批大小自适应：预算内提效、超预算让出）", () => {
  it("well under half budget → double, capped at MAX", () => {
    expect(nextChunkSize(12, 2, 8)).toBe(24);
    expect(nextChunkSize(50, 1, 8)).toBe(PREWARM_MAX_CHUNK);
  });

  it("over budget → halve, floored at MIN", () => {
    expect(nextChunkSize(100, 30, 8)).toBe(50);
    expect(nextChunkSize(3, 30, 8)).toBe(2);
    expect(nextChunkSize(2, 30, 8)).toBe(1);
    expect(nextChunkSize(1, 30, 8)).toBe(PREWARM_MIN_CHUNK);
  });

  it("middle band (half budget..budget) → keep current size", () => {
    expect(nextChunkSize(24, 5, 8)).toBe(24);
    expect(nextChunkSize(PREWARM_START_CHUNK, 6, 8)).toBe(PREWARM_START_CHUNK);
  });
});

/* -------------------------------------------------------------------------- */
/* R19 零 DecorationSet 契约：彻底消除 prosemirror-view O(N×M) forChild 阻塞    */
/*                                                                            */
/* R19 归因实锤：将 11,629 个顶层块 Decoration.node 放入 ProseMirror 根        */
/* DecorationSet.local 后，prosemirror-view 在每次 dispatch 都会对全树跑       */
/* N×M 线性扫描（150-575ms 长任务，滚动跌至 3-6 FPS）。R19 改为暂停            */
/* domObserver 直写内联 contain-intrinsic-size（DOM 契约见 cvMemory.r19.test） */
/* ——本组锚定插件不再挂 props.decorations、不随事务重建装饰集。                  */
/* -------------------------------------------------------------------------- */

const pluginSchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { content: "inline*", group: "block", toDOM: () => ["p", 0] },
    text: { group: "inline" },
  },
  marks: {},
});

function stateWithDocs(paragraphTexts: string[]) {
  const doc = PMNode.fromJSON(pluginSchema, {
    type: "doc",
    content: paragraphTexts.map((t) => ({
      type: "paragraph",
      content: t ? [{ type: "text", text: t }] : [],
    })),
  });
  doc.forEach((node, _offset, i) => {
    noteCvSize(cvHash(node.type.name, node.textContent), 800, 100 + i);
  });
  return EditorState.create({ doc, plugins: [createCvIntrinsicPlugin()] });
}

describe("cvIntrinsic 插件（R19 零 DecorationSet 契约）", () => {
  it("不再注册 props.decorations（零 ProseMirror DecorationSet 对账开销）", () => {
    const plugin = createCvIntrinsicPlugin();
    expect(plugin.props.decorations).toBeUndefined();
  });

  it("插件 state 保持空稳态：初始化、编辑、纯选区事务均不分配 DecorationSet", () => {
    const st = stateWithDocs(["甲", "乙", "丙"]);
    expect(cvIntrinsicKey.getState(st)).toBeNull();
    const edited = st.apply(st.tr.insertText("新增", st.doc.content.child(0).content.size + 1));
    expect(cvIntrinsicKey.getState(edited)).toBeNull();
    const selOnly = edited.apply(edited.tr.setSelection(edited.selection));
    expect(cvIntrinsicKey.getState(selOnly)).toBeNull();
  });

  it("跨 EditorState 重建后会话级内容寻址高度表（store）保持存活", () => {
    const st = stateWithDocs(["甲", "乙", "丙"]);
    const rebuilt = EditorState.create({ doc: st.doc, plugins: [createCvIntrinsicPlugin()] });
    expect(cvIntrinsicKey.getState(rebuilt)).toBeNull();
    st.doc.forEach((node, _offset, i) => {
      expect(cvSizeFor(cvHash(node.type.name, node.textContent))).toEqual({ w: 800, h: 100 + i });
    });
  });
});

describe("prewarmShouldYield（G6 预热让路判定）", () => {
  it("用户滚动窗口内让出，窗口外放行；未来时刻（时钟回拨防御）放行", () => {
    // 0 = 从未滚动（模块初值语义）
    expect(prewarmShouldYield(0, 0)).toBe(true);
    expect(prewarmShouldYield(0, 10_000)).toBe(false);
    // t=1000 滚动：500ms 窗口内让出
    expect(prewarmShouldYield(1000, 1200)).toBe(true);
    expect(prewarmShouldYield(1000, 1499)).toBe(true);
    expect(prewarmShouldYield(1000, 1500)).toBe(false);
    expect(prewarmShouldYield(1000, 60_000)).toBe(false);
    // lastUserScrollAt 在未来（异常时钟）→ 放行，不无限让出
    expect(prewarmShouldYield(2000, 1000)).toBe(false);
  });
});

describe("R5 Fix-C：unlearnedOrder 只学冷块", () => {
  const docOf = (texts: string[]) =>
    PMNode.fromJSON(pluginSchema, {
      type: "doc",
      content: texts.map((t) => ({ type: "paragraph", content: t ? [{ type: "text", text: t }] : [] })),
    });

  it("高度表命中的块被滤掉，段界按剩余块重算", () => {
    cvClearStore();
    const doc = docOf(["甲", "乙", "丙", "丁", "戊", "己"]);
    // 预热序：band=[2,4)（块 2、3 先），带下 4、5，带上 1、0
    const orderAll = [2, 3, 4, 5, 1, 0];
    // 块 2、4、0 已学
    for (const i of [2, 4, 0]) {
      const n = doc.child(i);
      noteCvSize(cvHash(n.type.name, n.textContent), 800, 100);
    }
    const { order, seg1, seg2 } = unlearnedOrder(doc, orderAll, 2, 4);
    expect(order).toEqual([3, 5, 1]); // 2/4/0 被滤
    expect(seg1).toBe(1); // 剩余 band 内：3
    expect(seg2).toBe(1); // 剩余带下：5
  });

  it("全部已知 → order 为空（切回已知文档预热瞬时完成）", () => {
    cvClearStore();
    const doc = docOf(["甲", "乙", "丙"]);
    doc.forEach((n) => noteCvSize(cvHash(n.type.name, n.textContent), 800, 100));
    const { order, seg1, seg2 } = unlearnedOrder(doc, [0, 1, 2], 1, 2);
    expect(order).toEqual([]);
    expect(seg1).toBe(0);
    expect(seg2).toBe(0);
  });
});

describe("R5 Fix-D：视口学习字体门控", () => {
  it("node 环境无 document → 门控默认放行（视口学习由集成路径保证）；setCvFontsReadyForTest 可翻转", async () => {
    // node 测试环境无 document.fonts，模块加载时 cvFontsReady 初值 false，
    // 但 learnVisibleSizes 只在真实编辑器里被调——这里验证钩子可用。
    const { setCvFontsReadyForTest } = await import("./cvMemory");
    expect(() => setCvFontsReadyForTest(true)).not.toThrow();
    expect(() => setCvFontsReadyForTest(false)).not.toThrow();
  });
});

describe("R7 Fix-B v2：预热批哨兵差值补偿量（prewarmAnchorComp）", () => {
  it("上方内容位移多少补多少（正负双向），与位移源无关（断批/混合批天然覆盖）", () => {
    expect(prewarmAnchorComp(1000, 1122.4, 8000)).toBeCloseTo(122.4, 5);
    expect(prewarmAnchorComp(1000, 877.6, 8000)).toBeCloseTo(-122.4, 5);
    expect(prewarmAnchorComp(1000, 1000, 8000)).toBe(0);
  });

  it("真实大批位移（数百 px）全量补——半屏级阈值会拒补（r7fixb 臂实测 +580px）", () => {
    expect(prewarmAnchorComp(1000, 1580, 8000)).toBeCloseTo(580, 5);
  });

  it("亚像素死区（<1px）不补——避免逐批噪声写入", () => {
    expect(prewarmAnchorComp(1000, 1000.9, 8000)).toBe(0);
    expect(prewarmAnchorComp(1000, 999.1, 8000)).toBe(0);
    expect(prewarmAnchorComp(1000, 1001, 8000)).toBe(1);
  });

  it("哨兵瞬移防护（≥3000px，scrollDebug pickSentinel 同量级）：不补，残差交 anchor-comp 兜底", () => {
    expect(prewarmAnchorComp(1000, 4000, 8000)).toBe(0);
    expect(prewarmAnchorComp(4000, 1000, 8000)).toBe(0);
    expect(prewarmAnchorComp(1000, 3999, 8000)).toBe(2999); // 界内仍全补
  });

  it("限幅 ±max（防护 3000px 优先于限幅；max < 防护阈值时可观测）", () => {
    expect(prewarmAnchorComp(1000, 1300, 250)).toBe(250);
    expect(prewarmAnchorComp(1300, 1000, 250)).toBe(-250);
    expect(prewarmAnchorComp(1000, 1100, 8000)).toBe(100); // max ≥ 防护时位移全补
  });
});
