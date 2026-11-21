// The editor surface: mounts Milkdown (Crepe) and bridges it to the app.
//
// Responsibilities:
//   * create the Milkdown editor via useMilkdown
//   * feed loaded content in (via the `setOnLoaded` mechanism)
//   * dirty tracking + autosave wiring
//   * expose imperative handles (getValue/getHTML/previewEl) up to App for
//     export & copy
//   * forward spellcheck + theme changes
//   * the in-editor find/replace via the SearchBar panel (find() just focuses
//     the surface; the panel drives window.find on the contenteditable)

import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { useMilkdown } from "../hooks/useMilkdown";
import { useAnnotationMarkers, stampAnnotationMarkers } from "../hooks/useAnnotationMarkers";
import { useFile } from "../hooks/useFile";
import { useAutosave } from "../hooks/useAutosave";
import { useExitGhost } from "../hooks/useDelayedUnmount";
import { useFileWatcher } from "../hooks/useFileWatcher";
import { useMemoryGuard } from "../hooks/useMemoryGuard";
import { BlockContextMenu } from "./BlockContextMenu";
import { persistImage } from "../lib/imageManager";
import { attachScrollWatch, noteScrollWrite } from "../lib/scrollDebug";
// R16 fix-2：恢复落位收尾把新视口变现带的行内公式重排到泵队首（落位程序
// 写入无 wheel 打点，预测带不重建——变现先于渲染的 ±24 族主源）。
// R16 fix-3：同时以「上方优先」序重启预热（恢复落位动线=用户将向上滚，
// 先下后上的预热序让上方带永远最后被学——首滚撞冷带裸变现主源）。
import { prioritizeRestoreBandMath } from "../lib/lazyInlineMath";
import { prewarmRestoreCover, prewarmRestoreResequence } from "../lib/cvMemory";
import {
  captureViewportAnchor,
  scrollToViewportAnchor,
  type ViewportAnchor,
} from "../lib/viewportAnchor";
import { getAdapter } from "../platform";
import { basename } from "../lib/path-shim";
import {
  appendAnnotationDefinition,
  nextAnnotationId,
  parseAnnotations,
  refToken,
  removeAnnotationFromMd,
  updateAnnotationInMd,
} from "../lib/annotations";
import { withCodeLineMeta, type CodeLineMeta } from "../lib/codeAnno";
import { annoCount, annoEmit } from "../lib/annoDebug";
import { formatBytes, getHeapUsage, IS_DEV } from "../lib/memory";
import { normalizeAnchorText } from "../lib/anchorSearch";
import { logMemory } from "../lib/diagnostics";
import { saveHealSnapshot } from "../lib/session";
import { noteOpError } from "../lib/opDebug";
import type { ActiveMarks, EditMode, EditorSettings, BlockInfo, FlatHeading } from "../types";
import { EMPTY_MARKS } from "../defaults";

// 批注定点写失败诊断的限频出口：流式每帧都可能失败一次，无限频会把控制台
// 刷爆（真实环境确认失败原因用），2 秒最多一条。
let lastAnnoTargetedWarnAt = 0;
function warnAnnoTargeted(msg: string): void {
  const now = Date.now();
  if (now - lastAnnoTargetedWarnAt < 2000) return;
  lastAnnoTargetedWarnAt = now;
  console.warn(msg);
}

export interface EditorHandle {
  getValue: () => string;
  setValue: (md: string) => void;
  getHTML: () => string;
  /** EX Fix-D4：当前文档是否处于大文档减配档（编辑器关闭公式特性，
   *  getHTML() 会把公式序列化为 $/$$ 源码文本）。导出/复制富文本路径以
   *  此门控 renderDegradedMath 补渲染——普通文档的合法 $ 字面（货币等）
   *  不受影响。 */
  isBigDoc: () => boolean;
  /** Insert markdown at the cursor (used by the AI panel). */
  insertAtCursor: (md: string) => void;
  /** Replace the whole document (used by the AI panel). */
  replaceContent: (md: string) => void;
  /** The rendered preview element (for PNG snapshot). */
  previewEl: () => HTMLElement | null;
  /** sv mode: scroll the source textarea so `line` (0-based) is in view and
   *  place the caret at its start. No-op outside sv mode. Used by outline
   *  jumps, which can't target the hidden Milkdown DOM there. smooth=true
   *  scrolls smoothly (outline jump); default instant (annotation/search
   *  jumps measure rects right after landing). */
  jumpToSourceLine: (line: number, smooth?: boolean) => void;
  /** Focus the editor surface (so find/replace highlights are visible). */
  find: () => void;
  /** Current text selection inside the editor, or "" if none. */
  getSelection: () => string;
  /** Replace the current selection with `md`. Used by AI selection actions. */
  replaceSelection: (md: string) => void;
  /** Insert `md` immediately after the current selection (cursor stays after). */
  insertAfterSelection: (md: string) => void;
  /** Live selection's document positions {from,to}, or null if collapsed. */
  getSelectionRange: () => { from: number; to: number } | null;
  /** v4.7 双链补全：光标前的未闭合 `[[query` 上下文（null = 无激活）。 */
  getWikiLinkContext: () => { from: number; query: string } | null;
  /** v4.7 双链补全落盘：用 `md` 替换 [from, 光标) 区间。 */
  insertWikiLinkAt: (md: string, from: number) => void;
  /** Insert `md` at an explicit document position (independent of the live
   *  selection). Used to anchor annotations at a range captured earlier. */
  insertAtPos: (md: string, pos: number) => void;
  /** Place a `[^id]` annotation marker near the anchor (range / anchorText).
   *  Inserts inline for normal prose; when the anchor is inside a block that
   *  can't hold an inline footnote_reference (code_block / math_block / …) it
   *  places a marker paragraph right after that block. Returns false when no
   *  usable spot was found (caller falls back to appending at the tail). */
  insertAnnoMarker: (
    id: string,
    range: { from: number; to: number } | null,
    anchorText?: string
  ) => boolean;
  /** Toggle bold (strong) on the current selection. Works in rich + source modes. */
  toggleBold: () => void;
  /** Toggle ==highlight== on the current selection. Works in rich + source modes. */
  toggleHighlight: () => void;
  /** Toggle *italic* on the current selection（V3.6）. */
  toggleItalic: () => void;
  /** Toggle ~~strikethrough~~ on the current selection（V3.6）. */
  toggleStrikethrough: () => void;
  /** Toggle `inline code` on the current selection（V3.6）. */
  toggleInlineCode: () => void;
  /** Apply a link to the current selection (null removes)（V4.6.1）. */
  setLinkOnSelection: (href: string | null) => void;
  /** Toggle $inline math$ on the current selection（V4.6.1）. */
  toggleInlineMath: () => void;
  /** 把选区变成链接（或以 text 为文字在光标处插入链接）（V3.6）。 */
  insertLink: (href: string, text?: string) => void;
  /** 在光标处插入脚注并追加定义（V3.6）；返回脚注 id 或 null。 */
  insertFootnote: () => string | null;
  /** Apply a text color to the current selection (replaces any existing color).
   *  Stored as `<span style="color:…">`. Works in rich + source modes. */
  setTextColor: (color: string) => void;
  /** Remove any text color from the current selection. */
  clearTextColor: () => void;
  /** Whether the current selection/caret already carries bold / highlight / a
   *  text color, for showing the toolbar buttons' active state. */
  getActiveMarks: () => ActiveMarks;
  /** Add an annotation: inserts a `[^anno-N]` marker and appends the definition.
   *  Anchored at `range` when provided (a selection captured while it was still
   *  live — the robust path, since selections collapse once focus moves to a
   *  popover/panel); else the live selection; else the first occurrence of
   *  `anchorText`; else the cursor. Returns the new annotation id, or null if
   *  the editor isn't ready. */
  addAnnotation: (
    content: string,
    anchorText?: string,
    range?: { from: number; to: number } | null
  ) => string | null;
  /** Replace the body of an existing annotation definition. `transient: true`
   *  表示这是 AI 流式中间帧（下一帧会覆盖、收尾有权威写入）：定点失败时
   *  跳帧而不是整篇回退（整篇每帧一次 = 代码块/徽章连根重建闪烁）。 */
  updateAnnotation: (id: string, content: string, transient?: boolean) => void;
  /** Remove an annotation entirely: strips its marker(s) and definition. */
  removeAnnotation: (id: string) => void;
  /* ---- AI 写回（一步撤销）----
   * 每个方法恰好构成一个撤销步骤（见 MilkdownFacade 的契约说明）。
   * Editor 层统一补 markDirty + onInput 通知（facade 静默了内部回声）。 */
  /** 整篇 AI 写回（改动审查应用 / 替换全文）。 */
  aiWriteDoc: (md: string) => void;
  /** 区间 AI 写回（改动审查选区模式）。 */
  aiWriteRange: (from: number, to: number, md: string) => void;
  /** 光标处 AI 插入。 */
  aiWriteInsert: (md: string) => void;
  /** 批注流式写回收尾：以 baseline 为撤销基线，把批注最终内容一步落盘。 */
  finalizeAnnotation: (id: string, content: string, baseline: string) => void;
  /** 滚动到 needle 首次出现处（改动审查「查看上下文」跳转）。 */
  revealText: (needle: string) => void;
  /** 搜索结果定位（v4.0.0）：打开文件后跳到匹配处——sv 模式按行号
   *  （jumpToLine），富文本按整行文本 reveal，按触发时刻的模式二选一。
   *  执行时机是确定性的：编辑器就绪且内容已应用时立即执行；否则排队，
   *  由内容应用点（onLoaded 的同步 setValue / 未就绪缓冲的就绪重放）
   *  触发——替代调用方固定延时与编辑器重建竞速、跳转被静默吞掉的旧
   *  方案。目标随新一次文档载入作废（onLoaded 清队），不会串档。 */
  revealAfterLoad: (target: { line: number; text: string }) => void;
  /** 按内容定位文档区间（选区失效时的回退锚定）。 */
  findTextRange: (needle: string, hint?: number) => { from: number; to: number } | null;
  /** [from,to) 的纯文本（选区有效性校验）。 */
  getTextAt: (from: number, to: number) => string;
  /** Whether the editor is currently mounted and ready. */
  ready: () => boolean;
  /**
   * Switch edit mode. wysiwyg/ir share one Milkdown instance (Milkdown is a
   * live WYSIWYG, so they are visually identical); sv is a Markdown source
   * textarea that round-trips through getMarkdown()/replaceAll. Content is
   * preserved; undo history is cleared on the sv ⇄ rich transition. Driven
   * from the StatusBar mode selector and reported back through `onModeChange`.
   */
  switchMode: (m: EditMode) => void;
}

interface Props {
  /** P10：窄切片——App 侧按消费字段 memo，无关设置变化不再重渲染编辑器。 */
  settings: EditorSettings;
  fileApi: ReturnType<typeof useFile>;
  /** Live markdown change (for outline + word count). */
  onInput?: (md: string) => void;
  /** Live document headings from the ProseMirror doc (rich-mode outline). */
  onHeadings?: (flat: FlatHeading[]) => void;
  onAutosaved?: () => void;
  /** Status-line flash from the file watcher ("已从外部同步" etc). */
  onWatcherStatus?: (msg: string, kind: "sync" | "warn") => void;
  /**
   * v5.3.x 外部关联订阅判定（App 稳定回调）：false → useFileWatcher 不订阅
   * （断开的文件夹 / 类型不在生效集合）。缺省 = 全部订阅（既有行为）。
   */
  shouldWatchFile?: (path: string) => boolean;
  /** Fires with the active mode after the editor (re)builds, for StatusBar. */
  onModeChange?: (m: EditMode) => void;
  /** P11：编辑器 ready 翻真时回调（重建也会再触发——等待队列语义见 App）。
   *  替代启动路径的 80×50ms 轮询。 */
  onReady?: () => void;
}

const EDITOR_ID = "mditor-editor";

// memo: App re-renders on every keystroke (word count / dirty state); Editor
// is by far the heaviest child, and its props are all stable across those
// re-renders (fileApi is memoised by useFile; the callbacks come from App as
// useCallback refs), so skipping the reconcile of the whole Milkdown subtree
// on every keystroke is the single biggest typing-path win. [handle] in the
// imperative handle below still refreshes on editor rebuilds as before.
export const Editor = memo(
  forwardRef<EditorHandle, Props>(function Editor(
    { settings, fileApi, onInput, onHeadings, onAutosaved, onWatcherStatus, shouldWatchFile, onModeChange, onReady },
    ref
  ) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  // 根 div .mditor-editor-host —— 富文本/IR 真正滚动的容器（scrollDebug 观察器挂载点）。
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const sourceRef = useRef<HTMLTextAreaElement | null>(null);
  // sv 模式的 CodeMirror 宿主（V3.6）。
  const svHostRef = useRef<HTMLDivElement | null>(null);
  const getContentRef = useRef<() => string>(() => "");
  const onInputRef = useRef(onInput);
  onInputRef.current = onInput;
  const onModeChangeRef = useRef(onModeChange);
  onModeChangeRef.current = onModeChange;
  // True while a save write is in flight, so the file watcher ignores events
  // mid-write. Our own write's echo AFTER completion is recognized by content
  // signature (watcherApi.noteSaved), not by this flag — so the flag resets
  // exactly when the write settles instead of after a fixed grace period,
  // which used to swallow a genuine external change landing within it.
  const isSavingRef = useRef(false);
  // Content that arrived via fileApi.onLoaded while Milkdown was still
  // initializing. Replayed into the editor once it becomes ready.
  const pendingContentRef = useRef<string | null>(null);
  // 排队中的搜索定位（revealAfterLoad）：待文档内容在编辑器里确定落地后
  // 执行（见 execPendingReveal 的两个触发点）。
  const pendingRevealRef = useRef<{ line: number; text: string } | null>(null);
  // 批注流式热路径的代码行元数据缓存（id → meta，undefined = 未解析过）：
  // 首帧整篇解析一次，后续帧直接复用（见 updateAnnotation）。
  const annoMetaCacheRef = useRef(new Map<string, CodeLineMeta | null>());
  // 定点写批注失败的断路器状态（流式跳帧守卫，见 updateAnnotation）：
  // - no-parse（定义体形态解析不出节点）→ 一律跳帧，绝不整篇回退——
  //   下一帧还是同形态，整篇重写不解决问题，v3.9.2 的「连续 3 帧失败
  //   整篇自愈」在持续失败形态下退化为 1/3 帧率的整篇重写死循环
  //   （徽章无编号 + 下方代码块连片闪的直接来源，v3.9.3 断路器终结）；
  // - no-def（定义节点不在文档）→ 整篇自愈至多一次，再失败进 degraded
  //   静默跳帧，等收尾 finalizeAnnotationBody 权威写入。
  const annoHealRef = useRef(
    new Map<string, { heals: number; degraded: boolean }>()
  );

  // fileApi is consumed through a ref so effects below don't re-subscribe on
  // every fileApi identity change. CRITICAL: useFile memoises fileApi on
  // [..., onLoaded, ...], and onLoaded changes on every setOnLoaded call. An
  // effect that calls fileApi.setOnLoaded and also lists `fileApi` as a dep
  // forms a self-sustaining loop (setOnLoaded → onLoaded changes → fileApi
  // rebuilt → effect re-runs → setOnLoaded → …) that pins React in a render
  // storm and leaks the fileApi useMemo factory closure at ~MB/s — this was
  // the heap leak. setOnLoaded itself is referentially stable, so reading it
  // through a ref breaks the cycle without changing behaviour.
  const fileApiRef = useRef(fileApi);
  fileApiRef.current = fileApi;

  const handle = useMilkdown({
    hostRef,
    sourceRef,
    svHostRef,
    // v4.12.3：doc 是 React state——openPath 同步触发 onLoaded→setValue→节点视图
    // 创建时，提交尚未发生，.doc 还是上一篇文档。图片 src 在节点视图创建时按
    // docPath 解析，必须读 ref 同步值，否则相对引用按旧目录拼接 → 裂图。
    docPath: () => fileApi.docPathSync(),
    onInput: (md) => {
      fileApi.markDirty();
      // keep our content mirror in sync for save-without-editor-ready races
      getContentRef.current = () => md;
      onInputRef.current?.(md);
    },
    // I1：sv 连击期只置脏（全文镜像在 useMilkdown 内 150ms 停顿合并）。
    onInputLight: () => {
      fileApi.markDirty();
    },
    onHeadings,
    settings,
  });

  // Stamp annotation marker/def attributes after every editor DOM change so
  // CSS can restyle markers into badges and hide their definition blocks.
  useAnnotationMarkers(handle.ready);

  // P11：ready 翻真（含重建后再翻真）时通知 App——启动/自愈路径据此等待，
  // 不再 80×50ms 盲轮询。
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  useEffect(() => {
    if (handle.ready) onReadyRef.current?.();
  }, [handle.ready]);

  // 执行排队中的搜索定位（见 revealAfterLoad）。模式在触发时刻读取——
  // 排队期间用户可能切换了 sv/富文本，按当下模式选行号或文本定位。
  const execPendingReveal = useCallback(() => {
    const t = pendingRevealRef.current;
    if (!t) return;
    pendingRevealRef.current = null;
    noteScrollWrite("search-jump");
    if (handle.mode === "sv") handle.editor?.jumpToLine(t.line);
    else if (t.text) handle.editor?.revealText(t.text);
  }, [handle]);

  // ---- per-tab 视口记忆 + 载入归零（v4.1.3）------------------------------
  // 换文档从不重置滚动容器（.mditor-editor-host / .cm-scroller 均常驻），
  // 旧文档的 scrollTop 原样残留 —— 「打开新文件不从开头载入」的根因。
  // 会话级 Map 按 App 层 tab key（file-*/untitled-*）记忆两套容器各自的
  // scrollTop：离开的标签（onLoaded 开头，内容尚未替换）捕获，新文档归零，
  // 切回的标签恢复。rich 侧同时捕获「视口顶锚块」（v4.2.2）：big 文档重建
  // 后视口上方全是 3em 占位，纯 scrollTop 恢复内容错位数千 px，锚块指纹把
  // 落位与占位高度解耦（见 lib/viewportAnchor.ts）。条目是双数字 + 锚点对
  // 象，会话量级可忽略，关闭标签不清理（同 key 重开自然复用）。
  const scrollMemoRef = useRef(
    new Map<string, { rich: number; sv: number; anchor: ViewportAnchor | null }>()
  );
  const lastTabKeyRef = useRef<string | null>(null);
  // 恢复重试梯子的活动句柄（大文档高度未稳时恢复被钳制，等高度长齐补写）。
  const viewportRetryRef = useRef<number | null>(null);
  // 载入后兜底盖章的定时器句柄。
  const stampFallbackTimerRef = useRef<number | null>(null);

  const svScrollerEl = useCallback(
    (): HTMLElement | null =>
      svHostRef.current?.querySelector<HTMLElement>(".cm-scroller") ?? null,
    []
  );

  /** 把离开的文档（lastTabKey）此刻的视口位置存入记忆。必须在 setValue
   *  之前调用：内容一换视口即被按新文档高度钳制，旧位置读不回来。 */
  const captureScrollMemo = useCallback(() => {
    const key = lastTabKeyRef.current;
    if (!key) return;
    scrollMemoRef.current.set(key, {
      rich: scrollerRef.current?.scrollTop ?? 0,
      sv: svScrollerEl()?.scrollTop ?? 0,
      anchor: captureViewportAnchor(scrollerRef.current),
    });
  }, [svScrollerEl]);

  /** 写视口顶部。恢复（>0）时挂 smoothJump 标志 —— 在位期间 anchor-comp
   *  绝不补偿（scrollDebug 惯例），重试窗口内的文档高度震荡不会被误补偿
   *  成反向位移；收尾（锚块精落地/达标/放弃/被人滚动）删除。
   *
   *  v4.2.2：带锚点时优先按「块身份」精落地——先写近似 scrollTop 落到大
   *  致区域，重试里按指纹找回锚块并拉回捕获偏移（与视口上方 3em 占位高
   *  度解耦）；找不到锚块退回旧的 scrollTop 重试梯子。 */
  const writeViewportTop = useCallback(
    (richTop: number, svTop: number, anchor?: ViewportAnchor | null) => {
      // 换目标前先撤旧梯子：定时器与 smoothJump 残留会让 anchor-comp
      // 永久静默（快速连续切标签场景）。
      if (viewportRetryRef.current != null) {
        window.clearTimeout(viewportRetryRef.current);
        viewportRetryRef.current = null;
        if (scrollerRef.current) delete scrollerRef.current.dataset.smoothJump;
      }
      const host = scrollerRef.current;
      if (host) {
        noteScrollWrite(richTop > 0 ? "tab-restore" : "file-open");
        host.scrollTop = richTop;
      }
      const sv = svScrollerEl();
      if (sv) {
        // sv 表面 scrollDebug 观察器休眠（挂在宿主），打点无归因副作用，
        // 与 rich 保持对称便于日志对齐。
        noteScrollWrite(svTop > 0 ? "tab-restore" : "file-open");
        sv.scrollTop = svTop;
      }
      // 大文档恢复可能被当前高度钳制（代码块懒挂载/cvMemory 预热完成前
      // 高度不足）：先试锚块精落地，不行再走 300ms×8 重试梯子补写；目标 0
      // 永远可达，无需梯子。
      if (richTop > 0 && host) {
        let tries = 0;
        let lastLanded = host.scrollTop; // 初次写入后的实际落点（可能被钳）
        // R17 fix-8：内容生长观测——重解析/懒挂载未完成时 scrollHeight 持续
        // 增长，8 次×300ms 的梯子寿命（~2.5s）在慢解析下等不到高度长齐，
        // 放弃时落点被钳在半途乃至 0（r17 探针「落位放弃 scrollTop=0」轮，
        // r16G-A1/r16SM-A1 同款）。生长窗内延长重试（独立预算 40×300ms），
        // untouched/settled 判据不变——用户一滚即尊重现状放弃。
        let lastH = host.scrollHeight;
        let extendedTries = 0;
        const retry = () => {
          viewportRetryRef.current = null;
          const el = scrollerRef.current;
          if (!el) return;
          // 锚块找回：big 文档重建期间内容可能还没落地（root-swap 异步），
          // 找回成功即精确落位收尾；此后上方块变现由 prewarm-comp /
          // anchor-comp 兜底。
          if (anchor && scrollToViewportAnchor(el, anchor, "tab-restore")) {
            delete el.dataset.smoothJump;
            prioritizeRestoreBandMath();
            prewarmRestoreResequence();
            return;
          }
          // 有人滚动过 → 尊重现状放弃；达标或次数用尽 → 收尾。
          const untouched = Math.abs(el.scrollTop - lastLanded) <= 2;
          const settled = Math.abs(el.scrollTop - richTop) <= 2;
          const growing = el.scrollHeight - lastH > 500;
          lastH = el.scrollHeight;
          const budgetLeft =
            tries < 8 || (growing && extendedTries < 40);
          if (!untouched || settled || !budgetLeft) {
            delete el.dataset.smoothJump;
            prioritizeRestoreBandMath();
            prewarmRestoreResequence();
            return;
          }
          if (tries >= 8) extendedTries++;
          tries++;
          noteScrollWrite("tab-restore");
          el.scrollTop = richTop;
          lastLanded = el.scrollTop;
          viewportRetryRef.current = window.setTimeout(retry, 300);
        };
        host.dataset.smoothJump = "1";
        // R17 fix-9：预量测随梯子起飞——梯子飞行期（80ms~2.5s）覆盖链只
        // 量测/入队不派发（warmDecoTick/flush 对 sj 让位），收尾时带内块
        // 已量完，首拍派发 1-2 个大段即完成变现带装饰（长梯=慢解析场景
        // 的免费量测窗；窗口给 4s 容忍长梯）。
        prewarmRestoreCover(4000);
        // 首次重试收紧到 80ms：内容已就位的常规切换（big→big 换标签）一跳
        // 即精确落位，不给用户看到近似位置的机会。
        viewportRetryRef.current = window.setTimeout(retry, 80);
      }
    },
    [svScrollerEl]
  );

  /** 换文档后的视口落位：记忆有此 key（切回的标签）恢复各自位置，否则
   *  （新文档/未命名）归零 —— 从开头载入。 */
  const applyViewportForTab = useCallback(
    (tabKey: string | null) => {
      const memo = tabKey != null ? scrollMemoRef.current.get(tabKey) : undefined;
      lastTabKeyRef.current = tabKey;
      writeViewportTop(memo ? memo.rich : 0, memo ? memo.sv : 0, memo?.anchor ?? null);
    },
    [writeViewportTop]
  );

  /** 载入后的兜底盖章：300ms 再盖一次（覆盖 big 档位重建/异步渲染路径），
   *  盖过仍缺号则发诊断事件留证（自愈 + 定罪证据）。 */
  const scheduleStampFallback = useCallback(() => {
    if (stampFallbackTimerRef.current != null) {
      window.clearTimeout(stampFallbackTimerRef.current);
    }
    stampFallbackTimerRef.current = window.setTimeout(() => {
      stampFallbackTimerRef.current = null;
      if (!stampAnnotationMarkers()) return;
      const bare = document.querySelectorAll(
        'sup[data-type="footnote_reference"][data-label^="anno-"]:not([data-anno-num])'
      ).length;
      if (bare > 0) {
        annoEmit("stamp.bare-after-load", `载入兜底后仍有 ${bare} 个徽章缺编号`, {
          level: "warn",
        });
      }
    }, 300);
  }, []);

  // 会话级定时器收尾（Editor 是应用级常驻组件，纯防御性清理）。
  useEffect(
    () => () => {
      if (viewportRetryRef.current != null) {
        window.clearTimeout(viewportRetryRef.current);
      }
      if (stampFallbackTimerRef.current != null) {
        window.clearTimeout(stampFallbackTimerRef.current);
      }
    },
    []
  );

  // Wire fileApi.onLoaded so opening a file pushes content into the editor.
  // `fileApi` is deliberately NOT in the dep array — see fileApiRef above. The
  // callback only closes over handle.editor + refs, so re-subscribing purely
  // when the editor instance changes is both correct and loop-free.
  useEffect(() => {
    fileApiRef.current.setOnLoaded((content, tabKey) => {
      // 换了文档：代码行批注的元数据缓存按批注 id（anno-N）索引，不清空
      // 会把上一篇文档同号批注的 codeLine 注入新文档（v3.9.1）。
      annoMetaCacheRef.current.clear();
      annoHealRef.current.clear();
      // 新文档落地：上一文档遗留的排队定位作废（本回调先于调用方的
      // revealAfterLoad 请求执行——fileApi.openPath 内同步触发 onLoaded，
      // 调用方在 await 之后才排队，故这里清的只可能是过期目标）。
      pendingRevealRef.current = null;
      // 离开的文档此刻的视口位置存入记忆 —— 必须在 setValue 之前（内容
      // 一换位置即被钳制丢失）。
      captureScrollMemo();
      const ed = handle.editor;
      if (ed) {
        // 整篇文档载入：clearStack=true 清空 undo/redo 栈（Milkdown 的
        // replaceAll flush 重建 state，history 随之重置）。
        ed.setValue(content, true);
        pendingContentRef.current = null;
      } else {
        // Editor not ready yet. Buffer the latest content and replay it once
        // ready — otherwise the open is lost and the editor stays blank.
        pendingContentRef.current = content;
      }
      // 视口落位：新文档归零（宿主容器常驻、旧 scrollTop 残留是本 bug
      // 根因），切回的标签恢复记忆位置。缓冲路径此处写下的值会在 ready
      // 重放后再确认一次。
      applyViewportForTab(tabKey);
      // 载入后同步盖章：数字不赌 MutationObserver 的 60ms 防抖 —— 载入那
      // 批 records 一旦没触发 stamp，静止文档永远不会补盖（正式版「圆形
      // 无数字」的根因）。PM updateState 同步写 DOM，此刻 sup 已在；幂等
      // 有早退，顺带消灭首帧空药丸一拍。
      stampAnnotationMarkers();
      scheduleStampFallback();
      getContentRef.current = () => content;
      // setValue does NOT echo through the onInput listener (it is suppressed),
      // so push the content up manually so the outline / word count update.
      onInputRef.current?.(content);
      void logMemory("file-load");
    });
  }, [
    handle.editor,
    handle.ready,
    captureScrollMemo,
    applyViewportForTab,
    scheduleStampFallback,
  ]);

  // Replay buffered content once Milkdown finishes initializing.
  useEffect(() => {
    if (handle.ready && pendingContentRef.current != null) {
      handle.editor?.setValue(pendingContentRef.current, true);
      pendingContentRef.current = null;
      // 缓冲重放路径补齐视口落位与盖章（onLoaded 触发时编辑器未就绪，
      // 内容此刻才真正进 DOM）。execPendingReveal 随后执行，搜索定位
      // 晚于归零/恢复，顺序天然正确。
      applyViewportForTab(lastTabKeyRef.current);
      stampAnnotationMarkers();
      scheduleStampFallback();
    }
    // 就绪即触发排队中的搜索定位：缓冲重放后内容确定落地；重建但无缓冲
    // （内容随新实例种子就位）时同样成立。onLoaded 已清队，剩下的排队
    // 目标必然属于当前文档。
    if (handle.ready) execPendingReveal();
  }, [handle.ready, handle.editor, execPendingReveal, applyViewportForTab, scheduleStampFallback]);

  // 滚动观察器（scrollDebug）：会话归因 / 视口位移哨兵 / 高度突变 / 长任务。
  // 常驻（每帧常数次属性读取，亚毫秒级），窗口失焦 rAF 自动暂停。
  // 必须挂真正滚动的根 div（.mditor-editor-host）——hostRef 指向的
  // .mditor-milkdown 是内容层，scrollTop 恒 0：挂它归因哑火、正常滚动
  // 每帧误报 layout:shift。sv 模式下 host 不滚（.cm-scroller 内滚），
  // 观察器自然休眠（见 scrollDebug.ts 头注）。
  // v3.9.5：依赖改 []（整个 Editor 生命周期挂一次）。此前依赖 [handle.ready]
  // ——mount（ready=false）与 ready 翻真各挂一次，一次正常会话出现
  // watch:attach=2 而 editor.ready=1，看起来像「宿主重建」实则是观察器
  // 自己卸了重挂（还顺带重置 prevH/prevSt，可能制造假 layout 事件）。宿主
  // div 在 Editor 生命周期内不变；编辑器重建只换 .mditor-milkdown 内部，
  // 观察器无需重挂（PM 根更换由 scrollDebug 的 500ms 探测跟进并报
  // pm:root-swap）。
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    return attachScrollWatch(scroller);
  }, []);

  // Apply theme whenever settings change.
  useEffect(() => {
    handle.applyTheme(settings);
  }, [settings, handle]);

  // Spellcheck on the editable surface (Milkdown's ProseMirror + the sv surface).
  useEffect(() => {
    const el = document.querySelector<HTMLElement>(".mditor-milkdown .ProseMirror");
    if (el) el.setAttribute("spellcheck", String(settings.spellcheck));
    if (sourceRef.current) sourceRef.current.setAttribute("spellcheck", String(settings.spellcheck));
    // CodeMirror 的可编辑层是 .cm-content（contenteditable）。
    const cm = svHostRef.current?.querySelector<HTMLElement>(".cm-content");
    if (cm) cm.setAttribute("spellcheck", String(settings.spellcheck));
  }, [settings.spellcheck, handle.ready, handle.mode, handle.svCm]);

  // 打字机模式（富文本路径，V3.6）：光标行保持在视口中部。sv 模式由
  // CodeMirror 的 isTypewriter 钩子在编辑器内部处理。
  // v3.9.4：让位从「wheel 后 350ms 黑out」改为「滚动静止检测」。wheel 时间
  // 戳盖不住触摸板/滚轮的惯性期（WebView2 上惯性可远超 350ms）——黑out
  // 一到、惯性未止，任何 selectionchange（点击残留选区被 PM 重读、AI 写入
  // 等）触发的居中都会反向拽 scrollTop，与用户惯性对拉 =「页面自己动」。
  // scroll 事件在整个惯性期持续触发，以其静止 400ms 作为恢复条件天然覆盖
  // 全程（也顺带覆盖键盘滚动 PageDown/空格：滚动进行中绝不居中）。
  // centerCaret 自己写 scrollTop 也会触发 scroll → 自我抑制一拍，防自激。
  useEffect(() => {
    if (!settings.typewriterMode || handle.mode === "sv") return;
    let raf: number | null = null;
    let lastScrollAt = 0;
    const onScroll = () => {
      lastScrollAt = performance.now();
    };
    const centerCaret = () => {
      raf = null;
      if (performance.now() - lastScrollAt < 400) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const node = sel.anchorNode;
      const el =
        node && node.nodeType === Node.ELEMENT_NODE
          ? (node as Element)
          : node?.parentElement ?? null;
      if (!el?.closest(".ProseMirror")) return;
      const host = document.querySelector<HTMLElement>(".mditor-editor-host");
      if (!host) return;
      // 大纲平滑跳转进行中（App.jumpToHeading 在 host 上置的标记）：
      // 跳转落点已按打字机对齐到中部，这里的瞬时居中只会掐断平滑动画。
      if (host.dataset.smoothJump) return;
      const range = sel.getRangeAt(0).cloneRange();
      range.collapse(false); // 光标端（选区拖动时跟随活动端）
      const rects = range.getClientRects();
      const rect =
        rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
      if (!rect || (rect.top === 0 && rect.bottom === 0)) return;
      const hostRect = host.getBoundingClientRect();
      const delta = rect.top + rect.height / 2 - (hostRect.top + host.clientHeight / 2);
      // 死区：半个行高以内不滚，避免每个字符的微抖。
      if (Math.abs(delta) < 16) return;
      noteScrollWrite("typewriter");
      host.scrollTop += delta;
    };
    const schedule = () => {
      if (raf != null) return;
      raf = requestAnimationFrame(centerCaret);
    };
    const hostEl = document.querySelector<HTMLElement>(".mditor-editor-host");
    hostEl?.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("selectionchange", schedule);
    return () => {
      hostEl?.removeEventListener("scroll", onScroll);
      document.removeEventListener("selectionchange", schedule);
      if (raf != null) cancelAnimationFrame(raf);
    };
  }, [settings.typewriterMode, handle.mode, handle.ready]);

  // Report the active mode up to App (for the StatusBar selector) whenever the
  // editor (re)builds / mode changes.
  useEffect(() => {
    onModeChangeRef.current?.(handle.mode);
    void logMemory("mode-switch", { mode: handle.mode });
  }, [handle.mode]);

  // Surface big-document preview degradation as a one-shot status flash each
  // time a freshly built instance lands in degraded mode.
  useEffect(() => {
    if (handle.ready && handle.bigDoc) {
      onWatcherStatus?.(
        "大文档性能模式：已关闭代码高亮与公式渲染以降低内存占用",
        "warn"
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle.ready, handle.bigDoc]);

  // Dev-only heap probe: log JS heap size every 30s to characterise growth
  // across idle / typing / mode-switch. performance.memory is Chromium-only.
  useEffect(() => {
    if (!IS_DEV) return;
    const id = window.setInterval(() => {
      const h = getHeapUsage();
      if (!h) return;
       
      console.debug(
        `[mditor:mem] used=${formatBytes(h.used)} total=${formatBytes(h.total)} limit=${formatBytes(h.limit)}`
      );
    }, 30_000);
    return () => window.clearInterval(id);
  }, []);

  // Live reload when the open file is modified externally.
  const watcherApi = useFileWatcher({
    path: fileApi.doc.path,
    dirty: fileApi.doc.dirty,
    getContent: () => handle.editor?.getValue() ?? getContentRef.current(),
    onReload: (content) => {
      handle.editor?.setValue(content, true);
      onInputRef.current?.(content);
      // Record content too (not just clean): snapshotActiveTab trusts
      // doc.content for clean tabs and skips the O(n) serialize.
      fileApi.noteExternalReload(content);
    },
    onStatus: onWatcherStatus,
    isSavingRef,
    shouldWatch: shouldWatchFile,
  });

  // Autosave.
  useAutosave({
    intervalMs: settings.autosaveIntervalMs,
    dirty: fileApi.doc.dirty,
    hasPath: !!fileApi.doc.path,
    // Fall back to the input mirror when the editor is briefly null during a
    // rebuild, so we never autosave an empty buffer.
    getContent: () => handle.editor?.getValue() ?? getContentRef.current() ?? "",
    doSave: async (getContent) => {
      isSavingRef.current = true;
      try {
        const content = getContent();
        const ok = await fileApi.writeOnly(() => content);
        if (ok) {
          watcherApi.noteSaved(content);
        } else if (fileApi.docPathSync()) {
          // v5.3.x 保存防护拦截（断开外部关联的文件夹被外部改动）：静默
          // 跳过写入必须让用户知道——否则未持久化的编辑会被悄悄丢掉。
          onWatcherStatus?.("文件已被外部修改，自动保存已暂停（Ctrl+S 可确认覆盖）", "warn");
        }
        return ok;
      } finally {
        isSavingRef.current = false;
      }
    },
    onSaved: onAutosaved,
  });

  // Persist current content now. Shared by the memory guard's threshold heal.
  const saveNow = useCallback(async (): Promise<boolean> => {
    isSavingRef.current = true;
    try {
      const content = handle.editor?.getValue() ?? getContentRef.current() ?? "";
      // 手动保存：外部修改冲突时弹确认（用户显式按键，可覆盖）。
      const ok = await fileApi.writeOnly(() => content, true);
      if (ok) watcherApi.noteSaved(content);
      return ok;
    } finally {
      setTimeout(() => { isSavingRef.current = false; }, 600);
    }
  }, [fileApi, handle, watcherApi]);

  // Tier-2 heal escape hatch: a full webview reload tears down the whole V8
  // context. Snapshot the session first so App can rehydrate (reopen the file
  // or restore untitled content + mode + scroll) after the page reloads. The
  // memory guard escalates to this once a soft recreate fails to dent usage.
  const reloadForHeal = useCallback(() => {
    const ed = handle.editor;
    const path = fileApi.doc.path;
    const scrollEl = document.querySelector<HTMLElement>(".mditor-editor-host");
    saveHealSnapshot({
      path,
      mode: handle.mode,
      scrollTop: scrollEl ? scrollEl.scrollTop : 0,
      untitledContent: path
        ? null
        : ed?.getValue() ?? getContentRef.current() ?? null,
    });
    window.location.reload();
  }, [handle, fileApi]);

  // Memory self-heal, decoupled from autosave. Milkdown has no GopherJS heap,
  // so this is far less likely to fire than under Vditor — but the subsystem
  // is retained (per the migration plan) and stays functional.
  useMemoryGuard({
    enabled: settings.memoryGuard,
    thresholdMb: settings.memoryGuardThresholdMb,
    recreate: handle.recreate,
    reload: reloadForHeal,
    canSave: () => fileApi.doc.dirty && !!fileApi.doc.path,
    save: saveNow,
    onStatus: onWatcherStatus,
  });

  /* ---- 块级右键菜单（仅 wysiwyg/ir；sv 保留 WebView2 原生菜单） ---- */
  const [blockMenu, setBlockMenu] = useState<{ x: number; y: number; info: BlockInfo } | null>(
    null
  );
  // v5.3.2 弹层退场：关闭后保挂快照 140ms 播 .closing（此前瞬灭）。
  const blockMenuGhost = useExitGhost(blockMenu, 140);

  // 右键 → 解析点击处的块并弹菜单。目标进入 .ProseMirror（且非输入框）即
  // preventDefault：块解析失败只是不弹菜单，绝不让 WebView2 原生菜单从编辑
  // 区漏出（其余区域的兜底见 main.tsx）。文档级监听沿用 SelectionToolbar 的
  // hit-test 范式；handle 仅在 ready/mode/bigDoc 变化时重建，监听器随其重挂。
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      if (handle.mode === "sv") return;
      const t = e.target as HTMLElement | null;
      if (!t || !t.closest(".ProseMirror")) return;
      // 输入框（如 Crepe link-tooltip 的链接输入框）保留原生复制/粘贴菜单。
      if (t.closest("input, textarea")) return;
      e.preventDefault();
      const ed = handle.editor;
      if (!ed) return;
      const info = ed.getBlockInfoAt(e.clientX, e.clientY);
      if (!info) return;
      setBlockMenu({ x: e.clientX, y: e.clientY, info });
    };
    document.addEventListener("contextmenu", onContextMenu);
    return () => document.removeEventListener("contextmenu", onContextMenu);
  }, [handle]);

  // Ctrl+Shift+↑/↓：块级移动（Notion 手势）。仅富文本模式且焦点在编辑区时
  // 拦截，避免影响 textarea 与其它面板。
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (handle.mode === "sv") return;
      if (!(e.ctrlKey || e.metaKey) || !e.shiftKey) return;
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
      const t = e.target as HTMLElement | null;
      if (!t || !t.closest(".ProseMirror")) return;
      const ed = handle.editor;
      if (!ed) return;
      e.preventDefault();
      ed.moveBlock(e.key === "ArrowUp" ? "up" : "down");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handle]);

  // 用系统浏览器打开链接（shell:allow-open 已在 capability 中授予）。
  const openExternal = useCallback(async (url: string) => {
    if (!/^(https?:|mailto:)/i.test(url)) return;
    try {
      await getAdapter().app.openExternal(url);
    } catch {
      // silent: 外链打开不可用（平台限制）——无用户可执行的动作，不弹窗。
    }
  }, []);

  // 「更换图片」：选文件 → 按文档规则持久化（assets/…）→ 写回可移植引用。
  // 图片节点位置在菜单打开时快照在 info 里；即便文档已变，setImageSrc 会
  // 校验目标仍是 image 节点。
  const replaceImage = useCallback(
    async (pos: number) => {
      const ed = handle.editor;
      if (!ed) return;
      try {
        const picked = await getAdapter().dialog.pickOpenFile([
          { name: "图片", extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp"] },
        ]);
        if (!picked) return;
        const bytes = await getAdapter().fs.readFile(picked);
        const file = new File([bytes], basename(String(picked)));
        const r = await persistImage(file, fileApiRef.current.doc.path);
        ed.setImageSrc(pos, r.ref);
      } catch (e) {
        // E9：用户已选文件、替换却失败——此前完全静默（看起来像成功了）。
        // 选择器取消不进 catch（pickOpenFile 返回 null 提前 return）。
        noteOpError("replace-image", e);
      }
    },
    [handle]
  );

  const closeBlockMenu = useCallback(() => setBlockMenu(null), []);

  useImperativeHandle(
    ref,
    (): EditorHandle => ({
      getValue: () => handle.editor?.getValue() ?? "",
      // v3.9.1：与 replaceContent 同路径补 markDirty + onInput。setValue 的
      // 编辑器侧监听被抑制（不回声），若不手动置脏，「全部替换」后的内容
      // 既不进自动保存，切标签时还会被旧快照静默回滚（数据丢失）。
      setValue: (md) => {
        const ed = handle.editor;
        if (!ed) return;
        ed.setValue(md, true);
        fileApiRef.current.markDirty();
        onInputRef.current?.(md);
      },
      getHTML: () => handle.editor?.getHTML() ?? "",
      isBigDoc: () => handle.bigDoc,
      insertAtCursor: (md) => {
        const ed = handle.editor;
        if (!ed) return;
        // milkdown 的 insert() 事务带 scrollIntoView；调用方可能是异步回调
        //（图片上传完成等），届时已无用户输入——不打点会被判成 ghost。
        noteScrollWrite("pm-insert");
        ed.focus();
        ed.insertValue(md);
        // insertValue is suppressed on the listener; mark dirty so the change
        // flows into autosave / outline.
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      replaceContent: (md) => {
        const ed = handle.editor;
        if (!ed) return;
        ed.setValue(md, true);
        fileApiRef.current.markDirty();
        onInputRef.current?.(md);
      },
      getSelection: () => handle.editor?.getSelection() ?? "",
      replaceSelection: (md) => {
        const ed = handle.editor;
        if (!ed) return;
        ed.focus();
        ed.updateValue(md);
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      insertAfterSelection: (md) => {
        const ed = handle.editor;
        if (!ed) return;
        ed.focus();
        ed.insertAfter(`\n\n${md}`);
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      getSelectionRange: () => handle.editor?.getSelectionRange() ?? null,
      getWikiLinkContext: () => handle.editor?.getWikiLinkContext() ?? null,
      insertWikiLinkAt: (md, from) => {
        handle.editor?.insertWikiLinkAt(md, from);
        fileApiRef.current.markDirty();
        onInputRef.current?.(handle.editor?.getValue() ?? "");
      },
      insertAtPos: (md, pos) => {
        const ed = handle.editor;
        if (!ed) return;
        ed.insertAtPos(md, pos);
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      insertAnnoMarker: (id, range, anchorText) => {
        const ed = handle.editor;
        if (!ed) return false;
        const ok = ed.insertAnnoMarker(id, range, anchorText);
        if (ok) {
          fileApiRef.current.markDirty();
          onInputRef.current?.(ed.getValue());
        }
        return ok;
      },
      toggleBold: () => {
        const ed = handle.editor;
        if (!ed) return;
        ed.focus();
        ed.toggleBold();
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      toggleHighlight: () => {
        const ed = handle.editor;
        if (!ed) return;
        ed.focus();
        ed.toggleHighlight();
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      toggleItalic: () => {
        const ed = handle.editor;
        if (!ed) return;
        ed.focus();
        ed.toggleItalic();
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      toggleStrikethrough: () => {
        const ed = handle.editor;
        if (!ed) return;
        ed.focus();
        ed.toggleStrikethrough();
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      toggleInlineCode: () => {
        const ed = handle.editor;
        if (!ed) return;
        ed.focus();
        ed.toggleInlineCode();
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      insertLink: (href, text) => {
        const ed = handle.editor;
        if (!ed) return;
        ed.focus();
        ed.insertLink(href, text);
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      setLinkOnSelection: (href) => {
        const ed = handle.editor;
        if (!ed) return;
        ed.focus();
        ed.setLinkOnSelection(href);
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      toggleInlineMath: () => {
        const ed = handle.editor;
        if (!ed) return;
        ed.focus();
        ed.toggleInlineMath();
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      insertFootnote: () => {
        const ed = handle.editor;
        if (!ed) return null;
        ed.focus();
        const id = ed.insertFootnote();
        if (id) {
          fileApiRef.current.markDirty();
          onInputRef.current?.(ed.getValue());
        }
        return id;
      },
      setTextColor: (color: string) => {
        const ed = handle.editor;
        if (!ed) return;
        ed.focus();
        ed.setTextColor(color);
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      clearTextColor: () => {
        const ed = handle.editor;
        if (!ed) return;
        ed.focus();
        ed.clearTextColor();
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
            getActiveMarks: () => handle.editor?.getActiveMarks() ?? { ...EMPTY_MARKS },
      addAnnotation: (content, anchorText, range) => {
        const ed = handle.editor;
        if (!ed) return null;
        ed.focus();
        const before = ed.getValue() ?? "";
        const num = nextAnnotationId(before);
        const id = `anno-${num}`;
        const token = refToken(id);
        // 代码行级批注：锚定选区仍与 anchorText 吻合时，若它落在代码块内，
        // 捕获块内行号锚（随定义持久化为 <!--md:line …--> 元数据）。
        let codeLine: CodeLineMeta | null = null;
        if (
          range &&
          (!anchorText ||
            normalizeAnchorText(ed.getTextAt(range.from, range.to)) ===
              normalizeAnchorText(anchorText))
        ) {
          codeLine = ed.getCodeAnchorAt(range);
        } else if (!range) {
          codeLine = ed.getCodeAnchorAt(ed.getSelectionRange());
        }
        let withMarker: string | null = null;
        // Place the marker via the unified resolver. It inserts inline for
        // normal prose, and — when the anchor sits inside a block that can't
        // hold an inline footnote_reference (code_block / math_block / …) —
        // drops a marker paragraph right after that block (an inside insert is
        // silently rejected by the schema, which is why annotating code used
        // to leave a dangling definition with no badge). Returns false when
        // no usable spot exists, in which case we fall back to the tail below.
        // v3.9.1：marker 与定义都定点写入（appendAnnoDefinition），不再整篇
        // setValue —— 创建批注的瞬间代码块 CodeMirror 子编辑器不重建（不闪）。
        const markerOk = ed.insertAnnoMarker(id, range ?? null, anchorText);
        if (markerOk && ed.appendAnnoDefinition(id, content, codeLine)) {
          annoEmit("anno.append.targeted", `创建 ${id}（定点，代码块不重建）`, {
            data: { id, codeLine: !!codeLine },
          });
          fileApiRef.current.markDirty();
          onInputRef.current?.(ed.getValue());
          return id;
        }
        annoEmit("anno.append.full", `创建 ${id} 回退整篇重写`, {
          level: "warn",
          data: { id, markerOk },
        });
        // 定点路径失败（定义解析不了/sv 之外的边缘）→ 整篇回退（旧行为）。
        if (markerOk) {
          withMarker = ed.getValue() ?? "";
        }
        // No usable anchor — append the marker to the end of the body so it
        // never appears "at the beginning" unexpectedly.
        if (withMarker === null) {
          const trimmed = before.replace(/\s+$/, "");
          withMarker = trimmed === "" ? token : `${trimmed}${token}`;
        }
        // Append the definition block and re-set the whole doc. flush=false：
        // 保留撤销历史，marker 插入与本事务相邻合并为一步撤销（AI 写回契约）。
        ed.setValue(appendAnnotationDefinition(withMarker, id, content, codeLine));
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
        return id;
      },
      updateAnnotation: (id, content, transient = false) => {
        const ed = handle.editor;
        if (!ed) return;
        // 流式精炼热路径（v3.9）：定点替换 footnote_definition 节点 ——
        // 代码块（CodeMirror 子编辑器）与其余块的 DOM 不重建，消除
        // “代码块批注流式期间乱闪”。代码行元数据首帧整篇解析一次并缓存
        // （O(doc) 只付一次），后续帧零解析。markdownUpdated 监听器负责
        // markDirty + 上抛镜像（与用户输入同一条路径）。
        let meta = annoMetaCacheRef.current.get(id);
        if (meta === undefined) {
          meta =
            parseAnnotations(ed.getValue() ?? "").find((a) => a.id === id)
              ?.codeLine ?? null;
          annoMetaCacheRef.current.set(id, meta);
        }
        const body = withCodeLineMeta(content, meta);
        const r = ed.updateAnnotationBody(id, body, meta);
        if (r.ok) {
          annoHealRef.current.delete(id);
          annoCount("stream.targeted.ok");
          return;
        }
        const reasonLabel =
          r.reason === "no-def" ? "定义未找到" : r.reason === "no-parse" ? "解析失败" : "表面不支持";
        // sv 等表面：定点操作本来就不适用，整篇写回代价低（单 CM 实例，
        // 无代码块子编辑器可重建），照旧回退。
        if (r.reason !== "surface" && transient) {
          // rich 模式流式帧断路器（v3.9.3）：
          //  * no-parse —— 定义体形态解析不出节点。整篇 setValue 走的是
          //    同一个解析器，下一帧同形态还会失败：v3.9.2 的「连续 ≥3 帧
          //    失败整篇自愈」在这种持续失败形态下变成 1/3 帧率的整篇重写
          //    死循环——所有代码块的 CodeMirror 子编辑器连根重建（占位符
          //    ↔CM 闪烁）+ 全部徽章重建（编号 60ms 内补不回 = 无编号、
          //    悬停闪烁）。流式中间态本就可能解析不出：跳帧，等下一帧或
          //    收尾 finalizeAnnotation 的权威写入。
          //  * no-def —— 定义节点不在文档（孤儿/被解析丢弃）。整篇自愈
          //    至多一次；再失败说明自愈无效（解析器持续丢弃该形态），
          //    进 degraded 静默跳帧，同样等收尾。
          if (r.reason === "no-parse") {
            annoCount("stream.skip.no-parse");
            warnAnnoTargeted(
              `[mditor] updateAnnotationBody 跳帧（${reasonLabel}，id=${id}）——流式中间态，等待后续帧/收尾（不整篇回退）`
            );
            return;
          }
          const st = annoHealRef.current.get(id) ?? { heals: 0, degraded: false };
          if (st.degraded) {
            annoCount("stream.skip.degraded");
            return;
          }
          if (st.heals >= 1) {
            st.degraded = true;
            annoHealRef.current.set(id, st);
            annoEmit("stream.degraded", `流式 ${id} 自愈无效，进入降级跳帧（等收尾）`, {
              level: "warn",
              data: { id },
            });
            return;
          }
          st.heals += 1;
          annoHealRef.current.set(id, st);
          annoEmit("stream.heal", `流式 ${id} 定义缺失，整篇自愈一次`, {
            level: "warn",
            data: { id },
          });
        } else {
          annoHealRef.current.delete(id);
        }
        // 手动保存（非流式）/ surface / no-def 首次自愈：整篇回退（旧行为）。
        // warn 限频，便于在真实环境确认回退频率与原因。
        annoEmit("anno.update.full", `更新 ${id} 整篇重写（${reasonLabel}${transient ? "，自愈" : ""}）`, {
          level: "warn",
          data: { id, reason: r.reason, transient },
        });
        warnAnnoTargeted(
          `[mditor] updateAnnotationBody 回退整篇重写（${reasonLabel}，id=${id}）`
        );
        const md = ed.getValue() ?? "";
        const next = updateAnnotationInMd(md, id, content);
        if (next === md) return;
        // flush=false：流式更新按相邻合并进同一撤销组；收尾（finalizeAnnotation）
        // 用 baseline 收束为一步。
        ed.setValue(next);
        annoCount("fulldoc.setValue");
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      removeAnnotation: (id) => {
        const ed = handle.editor;
        if (!ed) return;
        // 定点删除：单事务删定义 + 引用（代码块不重建，删除不闪）。
        // 定义已不存在（孤儿标记）时返回 false → 整篇回退清残留引用。
        if (ed.removeAnno(id)) {
          annoEmit("anno.remove.targeted", `删除 ${id}（定点）`, { data: { id } });
          return;
        }
        annoEmit("anno.remove.full", `删除 ${id} 回退整篇重写（孤儿标记清理）`, {
          level: "warn",
          data: { id },
        });
        const md = ed.getValue() ?? "";
        const next = removeAnnotationFromMd(md, id);
        if (next === md) return;
        ed.setValue(next);
        annoCount("fulldoc.setValue");
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      /* ---- AI 写回（一步撤销）---- */
      aiWriteDoc: (md) => {
        const ed = handle.editor;
        if (!ed) return;
        ed.aiWriteDoc(md);
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      aiWriteRange: (from, to, md) => {
        const ed = handle.editor;
        if (!ed) return;
        ed.aiWriteRange(from, to, md);
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      aiWriteInsert: (md) => {
        const ed = handle.editor;
        if (!ed) return;
        ed.focus();
        ed.aiWriteInsert(md);
        fileApiRef.current.markDirty();
        onInputRef.current?.(ed.getValue());
      },
      finalizeAnnotation: (id, content, baseline) => {
        const ed = handle.editor;
        if (!ed) return;
        const md = ed.getValue() ?? "";
        const next = updateAnnotationInMd(md, id, content);
        if (next === md) {
          // 批注定义已不在（被删除）或内容本就相同：不动文档——
          // 此时走 baseline 回卷会把流式期间的其他编辑一并卷掉。
          return;
        }
        // v3.9.1 定点收尾（不再依赖 baseline——真实调用链的 baseline 捕获于
        // 创建之前，旧实现从中找不到本批注定义、必然回退整篇 aiWriteFinalize，
        // 代码块被重建两遍，即「收尾闪烁」）：无痕删除批注落点 + 原位放回
        // marker 与最终定义。两步都只触碰批注自己的节点。一次 Ctrl+Z 仍回到
        // 批注前。失败回退整篇路径（保留 aiWriteFinalize 语义作安全网）。
        let meta = annoMetaCacheRef.current.get(id);
        if (meta === undefined) {
          meta =
            parseAnnotations(md).find((a) => a.id === id)?.codeLine ?? null;
          annoMetaCacheRef.current.set(id, meta);
        }
        if (ed.finalizeAnnotationBody(id, content, meta)) {
          annoEmit(
            "anno.finalize.targeted",
            `收尾 ${id}（定点，代码块不重建）`,
            { data: { id } }
          );
          // 定点路径抑制了内部回声，统一补一次桥接（与 aiWrite* 同款）。
          fileApiRef.current.markDirty();
          onInputRef.current?.(ed.getValue());
          return;
        }
        annoEmit("anno.finalize.full", `收尾 ${id} 回退 aiWriteFinalize（整篇×2，一次性）`, {
          level: "warn",
          data: { id },
        });
        ed.aiWriteFinalize(baseline, next);
        fileApiRef.current.markDirty();
        onInputRef.current?.(next);
      },
      revealText: (needle) => handle.editor?.revealText(needle),
      revealAfterLoad: (target) => {
        pendingRevealRef.current = target;
        // onLoaded 在 fileApi.openPath 内同步触发：编辑器就绪时内容此刻已
        // 同步应用（setValue），立即定位；未就绪 → 排队，等就绪重放落地
        // 后由 execPendingReveal 触发。
        if (handle.ready) execPendingReveal();
      },
      findTextRange: (needle, hint) =>
        handle.editor?.findTextRange(needle, hint) ?? null,
      getTextAt: (from, to) => handle.editor?.getTextAt(from, to) ?? "",
      previewEl: () => {
        if (handle.mode === "sv") return null;
        return (
          document.querySelector<HTMLElement>(".mditor-milkdown .ProseMirror") ||
          null
        );
      },
      jumpToSourceLine: (line, smooth) => {
        if (handle.mode !== "sv") return;
        if (line < 0) return;
        // CodeMirror 优先（居中滚动 + 光标落位），回退旧 textarea 的 focus 滚动。
        handle.editor?.jumpToLine(line, smooth);
      },
      ready: () => handle.ready,
      switchMode: (m) => handle.switchMode(m),
      find: () => handle.editor?.focus(),
    }),
    // fileApi 经 fileApiRef.current 读取：markDirty 目前是稳定回调，但走 ref
    // 让「工厂体永不闭包过期的 fileApi」显式成立——未来往工厂里加任何
    // fileApi 依赖都不会静默过期。handle 是唯一真正变化的依赖（编辑器重建）。
    [handle, execPendingReveal]
  );

  return (
    <div
      ref={scrollerRef}
      id={EDITOR_ID}
      className="mditor-editor-host"
      data-big={handle.bigDocViewport ? "" : undefined}
    >
      <div
        ref={hostRef}
        className="mditor-milkdown"
        data-mode={handle.mode}
        hidden={handle.mode === "sv"}
      />
      <div
        ref={svHostRef}
        className="mditor-sv"
        data-mode={handle.mode}
        hidden={handle.mode !== "sv"}
      />
      <textarea
        ref={sourceRef}
        className="mditor-source"
        data-mode={handle.mode}
        hidden={handle.mode !== "sv" || handle.svCm}
        placeholder="开始书写…  (源码模式 · Ctrl+S 保存，Ctrl+F 查找)"
      />
      {/* 块级右键菜单：portal 到 body，Editor 仅承载状态与命令桥接 */}
      {blockMenuGhost && handle.editor && (
        <BlockContextMenu
          x={blockMenuGhost.x}
          y={blockMenuGhost.y}
          info={blockMenuGhost.info}
          facade={handle.editor}
          onClose={closeBlockMenu}
          closing={blockMenu === null}
          onOpenExternal={(u) => void openExternal(u)}
          onReplaceImage={(p) => void replaceImage(p)}
        />
      )}
    </div>
  );
  })
);
