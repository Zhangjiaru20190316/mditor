// @vitest-environment jsdom
// R16 契约测试：克隆净化（fix-1）、上方优先预热序（fix-3）。
// 背景：perf/results/r16-phase1-attribution.md——表格块克隆高 ~2 倍系统性
// 偏高（编辑器 UI 挂件逃逸进克隆布局）→ pin 高估 → 变现收缩跳变；恢复
// 落位场景的「先下后上」预热序与用户「落位即上滚」动线相反。
import { describe, expect, it } from "vitest";
import { prewarmOrder, prewarmOrderAboveFirst, __cvWarmInternalsForTest } from "./cvMemory";

describe("R16 fix-3：prewarmOrderAboveFirst（恢复落位：视口带→上方由近及远→向下）", () => {
  it("带内段与 prewarmOrder 一致，②③段互换（上方先）", () => {
    expect(prewarmOrderAboveFirst(10, 4, 7)).toEqual([4, 5, 6, 3, 2, 1, 0, 7, 8, 9]);
  });
  it("对照：prewarmOrder 保持先下后上（R15 行为不回归）", () => {
    expect(prewarmOrder(10, 4, 7)).toEqual([4, 5, 6, 7, 8, 9, 3, 2, 1, 0]);
  });
  it("bandStart 越界钳制（负值/超 total）", () => {
    expect(prewarmOrderAboveFirst(5, -3, 3)).toEqual([0, 1, 2, 3, 4]);
    expect(prewarmOrderAboveFirst(5, 3, 99)).toEqual([3, 4, 2, 1, 0]);
  });
  it("band 区间倒置时（bandEnd ≤ bandStart 钳成同点）带内空，上方先行", () => {
    // bs=be=3：① 空带；② 上方 2..0；③ 下方 3..3
    expect(prewarmOrderAboveFirst(4, 3, 1)).toEqual([2, 1, 0, 3]);
  });
});

describe("R16 fix-1：sanitizeCloneWidgets（克隆净化——UI 挂件剔除）", () => {
  const { sanitizeCloneWidgets } = __cvWarmInternalsForTest();

  it("删除全部编辑器 UI 挂件（隐藏态/拖拽手柄/复制按钮/块手柄），保留内容", () => {
    const root = document.createElement("div");
    root.innerHTML = [
      '<div data-show="false" data-role="col-drag-handle" class="handle cell-handle"><svg></svg></div>',
      '<div data-show="false" class="drag-preview" data-direction="vertical"><table><tbody></tbody></table></div>',
      '<button type="button" class="copy-button">Copy</button>',
      '<div class="milkdown-block-handle"></div>',
      '<div class="table-wrapper"><table class="children"><tbody><tr><td><p>内容</p></td></tr></tbody></table></div>',
    ].join("");
    sanitizeCloneWidgets(root);
    expect(root.querySelector('[data-role="col-drag-handle"]')).toBeNull();
    expect(root.querySelector(".drag-preview")).toBeNull();
    expect(root.querySelector(".copy-button")).toBeNull();
    expect(root.querySelector(".milkdown-block-handle")).toBeNull();
    // 内容原样保留
    expect(root.querySelector("table.children td p")?.textContent).toBe("内容");
  });

  it("row-drag-handle 与 x/y-line-drag-handle（data-role 全族）同样剔除", () => {
    const root = document.createElement("div");
    root.innerHTML =
      '<div data-role="row-drag-handle"></div><div data-role="x-line-drag-handle"></div><p>x</p>';
    sanitizeCloneWidgets(root);
    expect(root.querySelectorAll("[data-role]").length).toBe(0);
    expect(root.querySelector("p")?.textContent).toBe("x");
  });

  it("无挂件时零改动（幂等安全）", () => {
    const root = document.createElement("div");
    root.innerHTML = "<p>纯内容</p>";
    sanitizeCloneWidgets(root);
    expect(root.children.length).toBe(1);
  });
});
