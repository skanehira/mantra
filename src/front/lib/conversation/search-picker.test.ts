import { expect, it, vi } from "vite-plus/test";
import type { FeatureModal } from "../../buffer/controller";
import type { SearchResult } from "../lifecycle/api";
import {
  SearchPicker,
  searchEmptyMessage,
  searchHeading,
  type SearchPickerApi,
  type SearchModalController,
} from "./search-picker";
import { emptyPreviewView, type ConversationHistory } from "./types";

const result = (id: string, patch: Partial<SearchResult> = {}): SearchResult =>
  ({
    type: "conversation",
    id,
    projectId: "p1",
    kind: "chat",
    title: `会話 ${id}`,
    runState: "idle",
    closedAt: null,
    lastActivityAt: 1000,
    ...patch,
  }) as SearchResult;

const history = (id: string): ConversationHistory => ({
  id,
  cwd: "/project",
  events: [
    {
      seq: 1,
      createdAt: 0,
      type: "assistant_text",
      payload: { text: `履歴 ${id}`, parent_tool_use_id: null },
    },
  ],
});

function scheduler() {
  const timers: { at: number; run: () => void }[] = [];
  let now = 10_000;
  return {
    now: () => now,
    schedule: (run: () => void, ms: number) => {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => {
        const index = timers.indexOf(timer);
        if (index >= 0) timers.splice(index, 1);
      };
    },
    advance(ms: number) {
      now += ms;
      for (const timer of timers.filter((item) => item.at <= now)) {
        timers.splice(timers.indexOf(timer), 1);
        timer.run();
      }
    },
  };
}

function controller() {
  let modal: FeatureModal | null = null;
  const listeners = new Set<() => void>();
  const navigate = vi.fn();
  const notify = vi.fn();
  const emit = () => listeners.forEach((listener) => listener());
  const value: SearchModalController = {
    openModal(next) {
      if (modal) return false;
      modal = next;
      emit();
      return true;
    },
    closeModal(next, restore = true) {
      if (modal !== next) return;
      modal = null;
      emit();
      void restore;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => ({ modal }),
    navigate,
    notify,
  };
  return {
    value,
    navigate,
    notify,
    get modal() {
      return modal;
    },
    closeFromOutside() {
      modal = null;
      emit();
    },
  };
}

function setup(overrides: Partial<SearchPickerApi> = {}) {
  const clock = scheduler();
  const ctrl = controller();
  const search = vi.fn<SearchPickerApi["search"]>(
    overrides.search ?? (async () => ({ results: [result("a"), result("b")], truncated: false })),
  );
  const projects = vi.fn<SearchPickerApi["projects"]>(
    overrides.projects ?? (async () => [{ id: "p1", name: "予約" }]),
  );
  const preview = vi.fn<SearchPickerApi["preview"]>(
    overrides.preview ?? (async (id) => history(id)),
  );
  const toolResultContent = vi.fn<SearchPickerApi["toolResultContent"]>(
    overrides.toolResultContent ?? (async () => ({ content: "" })),
  );
  const api: SearchPickerApi = { search, projects, preview, toolResultContent };
  const onClosed = vi.fn();
  const picker = new SearchPicker(ctrl.value, api, clock, () => null, { onClosed });
  return { clock, ctrl, api, picker, onClosed, search, projects, preview };
}

it("入力が止まってから 150ms 後に検索し、語が変わると前の要求を取り消して古い応答を捨てる", async () => {
  const { clock, picker, search, preview } = setup({
    search: vi.fn<SearchPickerApi["search"]>(async (query, signal) => {
      await Promise.resolve();
      signal?.throwIfAborted();
      return { results: [result(query)], truncated: false };
    }),
  });
  picker.open();
  picker.input("在");
  clock.advance(149);
  expect(search).not.toHaveBeenCalled();
  picker.input("在庫");
  clock.advance(149);
  expect(search).not.toHaveBeenCalled();
  clock.advance(1);
  expect(search).toHaveBeenCalledTimes(1);
  expect(search.mock.calls[0]?.[0]).toBe("在庫");
  expect(picker.snapshot().load.search).toBe("loading");
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(picker.snapshot().results.map(({ id }) => id)).toEqual(["在庫"]);
  expect(picker.snapshot().selected?.id).toBe("在庫");
  expect(preview).toHaveBeenCalledWith("在庫", expect.any(AbortSignal));
  await Promise.resolve();
  await Promise.resolve();
  expect(picker.snapshot().preview?.id).toBe("在庫");
});

it("かな漢字変換の確定までは検索しない", () => {
  const { clock, picker, search } = setup();
  picker.open();
  picker.composeStart();
  picker.input("在庫");
  clock.advance(150);
  expect(search).not.toHaveBeenCalled();
  expect(picker.snapshot().query).toBe("在庫");
  picker.composeEnd("在庫");
  clock.advance(149);
  expect(search).not.toHaveBeenCalled();
  clock.advance(1);
  expect(search).toHaveBeenCalledTimes(1);
  expect(search.mock.calls[0]?.[0]).toBe("在庫");
});

it("空・200 文字超えは検索せず、理由を出す", () => {
  const { clock, picker, search } = setup();
  picker.open();
  expect(searchEmptyMessage(picker.snapshot())).toBe("検索する語を入れてください");
  clock.advance(200);
  expect(search).not.toHaveBeenCalled();
  picker.input("😀".repeat(200));
  expect(searchEmptyMessage(picker.snapshot())).toBeNull();
  clock.advance(150);
  expect(search).toHaveBeenCalledTimes(1);
  picker.input("😀".repeat(201));
  clock.advance(150);
  expect(searchEmptyMessage(picker.snapshot())).toBe("検索する語は 200 文字までです");
  expect(search).toHaveBeenCalledTimes(1);
});

it("閉じると進行中の検索と履歴の読み取りを中止し、後から届いた応答を使わない", async () => {
  let resolveSearch!: (value: { results: SearchResult[]; truncated: boolean }) => void;
  const signals: (AbortSignal | undefined)[] = [];
  const { clock, ctrl, picker, onClosed } = setup({
    search: vi.fn<SearchPickerApi["search"]>((_query, signal) => {
      signals.push(signal);
      return new Promise((resolve) => {
        resolveSearch = resolve;
      });
    }),
  });
  picker.open();
  picker.input("在庫");
  clock.advance(150);
  const modal = ctrl.modal!;
  picker.close();
  expect(ctrl.modal).toBeNull();
  expect(signals[0]?.aborted).toBe(true);
  expect(onClosed).toHaveBeenCalledTimes(1);
  resolveSearch({ results: [result("a")], truncated: false });
  await Promise.resolve();
  expect(picker.snapshot().results).toEqual([]);
  expect(modal).toBeDefined();
});

it("画面が移るとモーダルを閉じて読み取りを中止し、検索語と状態を残す", () => {
  const { clock, ctrl, picker } = setup();
  picker.open();
  picker.input("在庫");
  clock.advance(150);
  ctrl.closeFromOutside();
  expect(picker.snapshot().query).toBe("在庫");
  expect(picker.snapshot().load.search).toBe("loading");
});

it("候補の見出しとプロジェクト名をプロジェクトの一覧から作る", async () => {
  const { clock, picker, projects } = setup({
    search: vi.fn<SearchPickerApi["search"]>(async () => ({
      results: [
        result("a", { lastActivityAt: 1000 }),
        result("b", { kind: "thread", parentId: "a", title: "在庫の質問", lastActivityAt: 1000 }),
      ],
      truncated: true,
    })),
  });
  picker.open();
  picker.input("在庫");
  clock.advance(150);
  await Promise.resolve();
  await Promise.resolve();
  const state = picker.snapshot();
  expect(searchHeading(state)).toBe("「在庫」を含む会話   2 件 (100 件まで)");
  expect(picker.meta(state.results[0]!)).toBe("指示待ち · 予約 · 9秒前");
  expect(picker.meta(state.results[1]!)).toBe("返事待ち · 予約 · 9秒前");
  expect(projects).toHaveBeenCalledTimes(1);
});

it("プロジェクトの一覧を読めないときは projectId を出し、画面の移動で会話を開く", async () => {
  const { clock, ctrl, picker } = setup({
    projects: vi.fn<SearchPickerApi["projects"]>(async () => {
      throw new Error("offline");
    }),
  });
  picker.open();
  picker.input("在庫");
  clock.advance(150);
  await Promise.resolve();
  await Promise.resolve();
  expect(picker.meta(picker.snapshot().results[0]!)).toContain("p1");
  picker.confirm();
  expect(ctrl.navigate).toHaveBeenCalledWith("/conversations/a");
  expect(ctrl.modal).toBeNull();
});

it("開いているときの開き直しは検索語と候補を保ち、二重に開かない", () => {
  const { ctrl, picker } = setup();
  expect(picker.open("在庫")).toBe(true);
  expect(picker.open("別の語")).toBe(true);
  expect(picker.snapshot().query).toBe("在庫");
  expect(ctrl.modal).toBe(picker.modal);
});

it("候補や検索語を変えると前の履歴の読み取りを取り消し、古い応答を使わない", async () => {
  const replies = new Map<
    string,
    { resolve: (value: ConversationHistory) => void; signal?: AbortSignal }
  >();
  const preview = vi.fn<SearchPickerApi["preview"]>(
    (id, signal) =>
      new Promise((resolve) => {
        replies.set(id, { resolve, signal });
      }),
  );
  const search = vi.fn<SearchPickerApi["search"]>(async (query) => ({
    results: [result(`${query}-a`), result(`${query}-b`)],
    truncated: false,
  }));
  const { clock, picker } = setup({ search, preview });
  picker.open();
  picker.input("在庫");
  clock.advance(150);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  const first = replies.get("在庫-a");
  expect(first).toBeDefined();
  expect(first?.signal?.aborted).toBe(false);
  picker.pick(picker.snapshot().results[1]!);
  expect(first?.signal?.aborted).toBe(true);
  const second = replies.get("在庫-b");
  expect(second).toBeDefined();
  first?.resolve(history("在庫-a"));
  await Promise.resolve();
  await Promise.resolve();
  expect(picker.snapshot().selected?.id).toBe("在庫-b");
  expect(picker.snapshot().preview).toBeNull();
  picker.input("予約");
  expect(second?.signal?.aborted).toBe(true);
  clock.advance(150);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  const third = replies.get("予約-a");
  expect(third).toBeDefined();
  second?.resolve(history("在庫-b"));
  await Promise.resolve();
  await Promise.resolve();
  expect(picker.snapshot().selected?.id).toBe("予約-a");
  expect(picker.snapshot().preview).toBeNull();
  third?.resolve(history("予約-a"));
  await Promise.resolve();
  await Promise.resolve();
  expect(picker.snapshot().preview?.id).toBe("予約-a");
});

it("閉じて開き直すと検索語・候補・選んでいる候補・プレビューを戻し、読み終えた要求は送り直さない", async () => {
  const { clock, ctrl, picker, search, preview, projects } = setup();
  picker.open();
  picker.input("在庫");
  clock.advance(150);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  picker.pick(picker.snapshot().results[1]!);
  await Promise.resolve();
  await Promise.resolve();
  const previewView = { topLine: 12, folds: { groups: [1], results: [2], diffs: [3] } };
  picker.setPreviewView(previewView);
  picker.close();
  expect(ctrl.modal).toBeNull();
  expect(picker.open()).toBe(true);
  expect({
    query: picker.snapshot().query,
    results: picker.snapshot().results.map(({ id }) => id),
    selected: picker.snapshot().selected?.id,
    previewId: picker.snapshot().preview?.id,
    previewView: picker.snapshot().previewView,
    searchCalls: search.mock.calls.length,
    previewCalls: preview.mock.calls.length,
    projectCalls: projects.mock.calls.length,
  }).toEqual({
    query: "在庫",
    results: ["a", "b"],
    selected: "b",
    previewId: "b",
    previewView,
    searchCalls: 1,
    previewCalls: 2,
    projectCalls: 1,
  });
});

it("閉じたときに読み込み中だった検索・プレビュー・プロジェクトの一覧は開き直すと読み直す", async () => {
  const searchResolvers: ((value: { results: SearchResult[]; truncated: boolean }) => void)[] = [];
  const previewResolvers: ((value: ConversationHistory) => void)[] = [];
  const projectResolvers: ((value: { id: string; name: string }[]) => void)[] = [];
  const { clock, picker } = setup({
    search: vi.fn<SearchPickerApi["search"]>(
      () => new Promise((resolve) => searchResolvers.push(resolve)),
    ),
    preview: vi.fn<SearchPickerApi["preview"]>(
      (id) =>
        new Promise((resolve) => previewResolvers.push((value) => resolve(value ?? history(id)))),
    ),
    projects: vi.fn<SearchPickerApi["projects"]>(
      () => new Promise((resolve) => projectResolvers.push(resolve)),
    ),
  });
  picker.open();
  picker.input("在庫");
  clock.advance(150);
  expect({ search: searchResolvers.length, projects: projectResolvers.length }).toEqual({
    search: 1,
    projects: 1,
  });
  picker.close();
  picker.open();
  expect({ search: searchResolvers.length, projects: projectResolvers.length }).toEqual({
    search: 2,
    projects: 2,
  });
  searchResolvers[1]!({ results: [result("a")], truncated: false });
  await Promise.resolve();
  await Promise.resolve();
  expect(previewResolvers).toHaveLength(1);
  picker.close();
  picker.open();
  expect(previewResolvers).toHaveLength(2);
  previewResolvers[1]!(history("a"));
  projectResolvers.at(-1)!([{ id: "p1", name: "予約" }]);
  await Promise.resolve();
  await Promise.resolve();
  expect({
    selected: picker.snapshot().selected?.id,
    preview: picker.snapshot().preview?.id,
    meta: picker.meta(picker.snapshot().results[0]!),
  }).toEqual({ selected: "a", preview: "a", meta: "指示待ち · 予約 · 9秒前" });
});

it("検索とプレビューの失敗は閉じて開き直しても残し、再試行で読み直す", async () => {
  const search = vi
    .fn<SearchPickerApi["search"]>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ results: [result("a")], truncated: false });
  const preview = vi
    .fn<SearchPickerApi["preview"]>()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(history("a"));
  const { clock, picker } = setup({ search, preview });
  picker.open();
  picker.input("在庫");
  clock.advance(150);
  await Promise.resolve();
  await Promise.resolve();
  expect(picker.snapshot().load.search).toBe("failed");
  picker.close();
  picker.open();
  expect(picker.snapshot().load.search).toBe("failed");
  expect(search).toHaveBeenCalledTimes(1);
  picker.retrySearch();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(picker.snapshot().load.search).toBe("ready");
  expect(picker.snapshot().load.preview).toBe("failed");
  picker.close();
  picker.open();
  expect(picker.snapshot().load.preview).toBe("failed");
  expect(preview).toHaveBeenCalledTimes(1);
  picker.retryPreview();
  await Promise.resolve();
  await Promise.resolve();
  expect(picker.snapshot().preview?.id).toBe("a");
});

it(":find の語で開き直すと前の状態を捨てて検索し直す", async () => {
  const { clock, picker, search, preview, projects } = setup();
  picker.open();
  picker.input("在庫");
  clock.advance(150);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  picker.setPreviewView({ topLine: 5, folds: { groups: [1], results: [2], diffs: [3] } });
  picker.close();
  search.mockClear();
  preview.mockClear();
  projects.mockClear();
  picker.open("予約");
  expect({
    query: picker.snapshot().query,
    results: picker.snapshot().results,
    preview: picker.snapshot().preview,
    previewView: picker.snapshot().previewView,
    searched: search.mock.calls[0]?.[0],
    projects: projects.mock.calls.length,
  }).toEqual({
    query: "予約",
    results: [],
    preview: null,
    previewView: emptyPreviewView(),
    searched: "予約",
    projects: 1,
  });
});

it("会話の候補を分割で開くときはモーダルを閉じて開く口を呼び、スレッドや候補が無いときは何もしない", async () => {
  const openSplit = vi.fn();
  const clock = scheduler();
  const ctrl = controller();
  const search = vi.fn<SearchPickerApi["search"]>(async () => ({
    results: [result("a"), result("t", { kind: "thread", parentId: "a" })],
    truncated: false,
  }));
  const picker = new SearchPicker(
    ctrl.value,
    {
      search,
      projects: async () => [],
      preview: async (id) => history(id),
      toolResultContent: async () => ({ content: "" }),
    },
    clock,
    () => null,
    { openSplit },
  );
  picker.open();
  picker.input("在庫");
  clock.advance(150);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  picker.split("horizontal");
  expect({ modal: ctrl.modal, openSplit: openSplit.mock.calls }).toEqual({
    modal: null,
    openSplit: [["horizontal", "a"]],
  });
  openSplit.mockClear();
  picker.open();
  picker.pick(picker.snapshot().results[1]!);
  picker.split("vertical");
  expect({ modal: ctrl.modal === picker.modal, openSplit: openSplit.mock.calls }).toEqual({
    modal: true,
    openSplit: [],
  });
  picker.input("");
  picker.split("horizontal");
  expect({ modal: ctrl.modal === picker.modal, openSplit: openSplit.mock.calls }).toEqual({
    modal: true,
    openSplit: [],
  });
  picker.close();
  picker.open();
  picker.input("在庫");
  clock.advance(150);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  const before = picker.snapshot().results[0]!;
  picker.input("日本語");
  picker.split("vertical", before);
  expect({ modal: ctrl.modal, openSplit: openSplit.mock.calls }).toEqual({
    modal: null,
    openSplit: [["vertical", "a"]],
  });
});

it("候補を確定して会話を開いた後も状態を残し、開き直すと戻す", async () => {
  const { clock, ctrl, picker, search, preview } = setup();
  picker.open();
  picker.input("在庫");
  clock.advance(150);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  picker.confirm();
  expect(ctrl.navigate).toHaveBeenCalledWith("/conversations/a");
  expect(ctrl.modal).toBeNull();
  expect(picker.open()).toBe(true);
  expect({
    query: picker.snapshot().query,
    results: picker.snapshot().results.map(({ id }) => id),
    selected: picker.snapshot().selected?.id,
    previewId: picker.snapshot().preview?.id,
    searchCalls: search.mock.calls.length,
    previewCalls: preview.mock.calls.length,
  }).toEqual({
    query: "在庫",
    results: ["a", "b"],
    selected: "a",
    previewId: "a",
    searchCalls: 1,
    previewCalls: 1,
  });
});
