import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { fc, test } from "@fast-check/vitest";
import {
  apiProviderKeyMissingMessage,
  claudeDefaultModelLabel,
  claudeModelList,
  codexDefaultModelLabel,
  fireworksDefaultModel,
  fireworksDefaultModelLabel,
  ollamaDefaultModel,
  ollamaDefaultModelLabel,
  type Agent,
  type AgentModels,
  type ApiProvider,
} from "../../../shared/agent";
import type { ScheduleDeliveryView, ScheduleTaskView } from "../../../shared/schedule/api";
import type { ServerMessage } from "../../../shared/ws";
import { BufferController } from "../../buffer/controller";
import type { KeymapConfig } from "../../buffer/keymap/registry";
import { Layout } from "../../buffer/Layout";
import { press } from "../../items/item-window.test-support";
import { deferred } from "../../deferred.test-support";
import { ScheduleApiError, type ScheduleApi } from "../../lib/schedule/api";
import type { ConversationSession } from "../../lib/conversation/session";
import type { Event } from "../../lib/conversation/types";
import { EditorView } from "@codemirror/view";
import {
  createEditConversationSession,
  editConversationMessage,
  editConversationSnapshot,
  fakeConversationApi,
} from "../../components/schedule/EditConversation.test-support";
import { createScheduleStore } from "../../lib/schedule/store";
import { createConversationWorkspace } from "../../lib/conversation/workspace";
import type { StockApi } from "../../lib/stock/api";
import type { RealtimeSocket } from "../../lib/realtime";
import { createFilesApi } from "../../lib/files/api";
import type { StockItem } from "../../../shared/stock";
import { formatStockInstructions } from "../../../shared/stock-message";
import { SchedulePage } from "./schedule-page";
import {
  ScheduleDetailPage,
  ScheduleNewPage,
  scheduleNewInitialProject,
  scheduleTabFromQuery,
} from "./schedule-detail-page";
import {
  buildCreateSend,
  buildUpdateSend,
  conflictMessage,
  defaultNewValues,
  deletedMessage,
  editorOpen,
  editorTransition,
  editorValuesChanged,
  sameEditorValues,
  saveFailedMessage,
  valuesFromTask,
  type EditorEffect,
  type EditorEvent,
  type EditorState,
  type EditorValues,
} from "./editor-state";

const TZ = "Asia/Tokyo";
const NOW = Date.parse("2026-12-27T17:30:00+09:00");

function taskView(overrides: Partial<ScheduleTaskView> = {}): ScheduleTaskView {
  return {
    id: "t1",
    title: "デプロイの確認",
    prompt: "デプロイの状態を確認してください。",
    timing: { kind: "daily", time: "09:00" },
    target: {
      kind: "new_once",
      conversationId: "c1",
      projectId: "p",
      projectName: "shop-api",
      conversationTitle: "デプロイの確認",
      conversationExists: true,
      conversationEnded: false,
      projectRemoved: false,
    },
    agent: null,
    apiProvider: null,
    model: null,
    status: "active",
    revision: 3,
    nextRunAt: Date.parse("2026-12-27T19:30:00+09:00"),
    lastDeliveredAt: Date.parse("2026-12-27T09:00:00+09:00"),
    lastError: null,
    historyPruned: false,
    editConversationId: null,
    createdAt: Date.parse("2026-12-27T08:00:00+09:00"),
    updatedAt: Date.parse("2026-12-27T08:00:00+09:00"),
    lastDelivery: {
      occurrenceAt: Date.parse("2026-12-27T09:00:00+09:00"),
      deliveredAt: Date.parse("2026-12-27T09:00:00+09:00"),
      conversationId: "c1",
      conversationTitle: "デプロイの確認",
      conversationAvailable: true,
    },
    runNowAvailableAt: Date.parse("2026-12-27T09:01:00+09:00"),
    ...overrides,
  };
}

function delivery(
  seq: number,
  overrides: Partial<ScheduleDeliveryView> = {},
): ScheduleDeliveryView {
  return {
    seq,
    occurrenceAt: Date.parse("2026-12-27T09:00:00+09:00") - (25 - seq) * 86_400_000,
    deliveredAt: Date.parse("2026-12-27T09:00:00+09:00") - (25 - seq) * 86_400_000,
    conversationId: "c1",
    conversationTitle: "デプロイの確認",
    conversationAvailable: true,
    prompt: "状態を確認してください。",
    ...overrides,
  };
}

function modelsResponse(overrides: Partial<AgentModels> = {}): AgentModels {
  return {
    models: [],
    apiProviders: [
      { id: "default", available: true },
      { id: "ollama-cloud", available: true },
      { id: "fireworks", available: true },
    ],
    ...overrides,
  };
}

function apiMock(overrides: Partial<ScheduleApi> = {}): ScheduleApi {
  return {
    list: vi.fn(async () => []),
    get: vi.fn(async (id: string) => taskView({ id })),
    deliveries: vi.fn(async () => ({ deliveries: [], hasMore: false, historyPruned: false })),
    create: vi.fn(async () => taskView({ id: "created" })),
    patch: vi.fn(async () => taskView()),
    run: vi.fn(async () => ({
      conversationId: "c1",
      conversationTitle: "デプロイの確認",
      deliveredAt: NOW,
    })),
    remove: vi.fn(async (id: string) => ({ id, deleted: true as const })),
    clearEnded: vi.fn(async () => ({ deleted: 0 })),
    editConversation: vi.fn(async () => ({ conversationId: "edit-chat", created: true })),
    taskForConversation: vi.fn(async () => null),
    timeZone: vi.fn(async () => TZ),
    projects: vi.fn(async () => [{ id: "p", name: "shop-api" }]),
    models: vi.fn(async () => modelsResponse()),
    ...overrides,
  };
}

const controller = (options: { keymap?: KeymapConfig } = {}) => {
  const navigate = vi.fn();
  const notify = vi.fn();
  const value = new BufferController({
    url: "/schedule",
    navigate,
    ...(options.keymap
      ? {
          keymap: {
            load: async () => options.keymap!,
            subscribe: () => () => {},
            save: vi.fn(),
          },
        }
      : {}),
  });
  value.navigate = navigate as unknown as BufferController["navigate"];
  value.notify = notify as unknown as BufferController["notify"];
  return value as BufferController & {
    navigate: ReturnType<typeof vi.fn>;
    notify: ReturnType<typeof vi.fn>;
  };
};
const renderWithLayout = (ui: ReactElement, c: BufferController) =>
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <Layout controller={c} main={ui} />
    </SWRConfig>,
  );
function registerHome(c: BufferController) {
  c.actions.register({
    name: "home",
    label: "一覧",
    group: "開く・戻る",
    where: "どこでも",
    run: () => void c.navigate("/"),
  });
}
const workspaceStops: (() => void)[] = [];
function fakeSocket(): RealtimeSocket {
  return { onopen: null, onclose: null, onmessage: null, onerror: null, send() {}, close() {} };
}
function stockItem(overrides: Partial<StockItem> = {}): StockItem {
  return {
    id: "stock-1",
    conversationId: "edit-chat",
    images: [],
    kind: "instruction",
    text: "もっと短くして",
    quote: {
      kind: "conversation",
      mode: "line",
      text: "確認しました。",
      start: { seq: 1, line: 0, col: 0 },
      end: { seq: 1, line: 0, col: 7 },
    },
    state: "stocked",
    stale: false,
    sentAt: null,
    sentSeq: null,
    thread: null,
    ...overrides,
  };
}
function stockApiMock(overrides: Partial<StockApi> = {}): StockApi {
  return {
    list: vi.fn(async () => []),
    threads: vi.fn(async () => []),
    add: vi.fn<StockApi["add"]>(async (conversationId, body) =>
      stockItem({
        id: "stock-1",
        conversationId,
        images: body.images ?? [],
        kind: body.kind,
        text: body.text,
        quote: body.quote,
      }),
    ),
    edit: vi.fn<StockApi["edit"]>(async (id, text, images) =>
      stockItem({ id, text, ...(images === undefined ? {} : { images }) }),
    ),
    cancel: vi.fn<StockApi["cancel"]>(async (id) => stockItem({ id, state: "cancelled" })),
    restore: vi.fn<StockApi["restore"]>(async (id) => stockItem({ id })),
    send: vi.fn<StockApi["send"]>(async () => ({
      instructions: { count: 0, delivery: null },
      questions: [],
    })),
    propose: vi.fn<StockApi["propose"]>(async () => null),
    close: vi.fn<StockApi["close"]>(async (id) => ({ id, closedAt: 1 })),
    finish: vi.fn<StockApi["finish"]>(async () => {
      throw new Error("使いません");
    }),
    ...overrides,
  };
}
function setupConversationWorkspace(
  c: BufferController,
  options: {
    events?: Event[];
    snapshot?: typeof editConversationSnapshot;
    stockApi?: StockApi;
  } = {},
) {
  const events = options.events ?? [editConversationMessage];
  const base = options.snapshot ?? editConversationSnapshot;
  const api = fakeConversationApi({
    get: async () => ({
      ...structuredClone(base),
      conversation: { ...base.conversation, lastSeq: events.length },
    }),
    events: async () => ({ events, lastSeq: events.length, hasMore: false }),
  });
  const realtime = fakeSocket();
  const conversations = createConversationWorkspace(
    api,
    c,
    { clientId: "tab", id: () => "entry", now: () => 1000, schedule: () => () => {} },
    () => realtime,
    {
      stock: options.stockApi ?? stockApiMock(),
      files: createFilesApi(async () => new Response(null, { status: 404 })),
    },
  );
  const stop = conversations.start();
  realtime.onopen?.();
  workspaceStops.push(stop);
  return { api, conversations };
}
function renderScheduleWithWorkspace(
  c: BufferController,
  ui: ReactElement,
  conversations: ReturnType<typeof createConversationWorkspace>,
) {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <Layout controller={c} main={ui} renderRight={(view) => conversations.renderRight(view)} />
    </SWRConfig>,
  );
}
const renderSwr = (ui: ReactElement) =>
  render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>);
const scheduleStub = () => {
  const callbacks: (() => void)[] = [];
  return {
    schedule: (callback: () => void) => {
      callbacks.push(callback);
      return () => {};
    },
    tick: () => callbacks.forEach((callback) => callback()),
  };
};

function expectDisabledAction(button: HTMLElement) {
  expect(button).toHaveAttribute("aria-disabled", "true");
  expect(button.className).toContain("bg-raised");
  expect(button.className).toContain("text-muted");
  expect(button.className).toContain("cursor-not-allowed");
}

function expectEnabledAction(button: HTMLElement) {
  expect(button).toHaveAttribute("aria-disabled", "false");
  expect(button.className).toContain("bg-surface");
  expect(button.className).not.toContain("bg-raised");
  expect(button.className).not.toContain("cursor-not-allowed");
}

afterEach(() => {
  cleanup();
  workspaceStops.splice(0).forEach((stop) => stop());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PC の定期タスクの一覧", () => {
  it("既定では有効なタスクだけを次の回の早い順に並べ、状態・頻度・次に実行する時刻と失敗の理由を出す", async () => {
    const api = apiMock({
      list: vi.fn(async () => [
        taskView({ id: "early", title: "早いタスク", nextRunAt: NOW + 2 * 3600_000 }),
        taskView({
          id: "late",
          title: "遅いタスク",
          nextRunAt: NOW + 3 * 3600_000,
          lastError: "配達先の会話が終了しています",
        }),
        taskView({ id: "paused", title: "一時停止", status: "paused", nextRunAt: null }),
        taskView({ id: "ended", title: "終了", status: "ended", nextRunAt: null }),
      ]),
    });
    const c = controller();
    renderSwr(
      <SchedulePage
        controller={c}
        api={api}
        store={createScheduleStore({ api })}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
    );
    expect(await screen.findByText("早いタスク")).toBeInTheDocument();
    const rows = Array.from(document.querySelectorAll("[data-schedule-row]"));
    expect(rows.map((row) => row.firstElementChild?.firstElementChild?.textContent)).toEqual([
      "早いタスク",
      "遅いタスク",
    ]);
    expect(
      screen.getByText("有効 · 毎日 09:00 · 次 12/27 19:30 (あと 2 時間)"),
    ).toBeInTheDocument();
    expect(screen.getByText(/配達できません/)).toBeInTheDocument();
    expect(rows).toHaveLength(2);
  });

  it("一覧の行は題名と同じ行の右端にプロジェクト名を出し、プロジェクト名が空なら出さない", async () => {
    const base = taskView();
    const api = apiMock({
      list: vi.fn(async () => [
        taskView({
          id: "notes",
          title: "見張りの PR チェック",
          target: { ...base.target, projectName: "notes-cli" },
        }),
        taskView({
          id: "empty",
          title: "プロジェクトの無いタスク",
          target: { ...base.target, projectName: "" },
        }),
      ]),
    });
    renderSwr(
      <SchedulePage
        controller={controller()}
        api={api}
        store={createScheduleStore({ api })}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
    );
    await screen.findByText("見張りの PR チェック");
    const rows = Array.from(document.querySelectorAll("[data-schedule-row]"));
    const firstLine = rows[0]!.firstElementChild as HTMLElement;
    const titleAndProject = Array.from(firstLine.children) as HTMLElement[];
    expect(firstLine.className).toContain("flex");
    expect(titleAndProject.map((span) => span.textContent)).toEqual([
      "見張りの PR チェック",
      "notes-cli",
    ]);
    expect(titleAndProject[0]!.className).toContain("truncate");
    expect(titleAndProject[1]!.className).toContain("max-w-[40%]");
    expect(titleAndProject[1]!.className).toContain("truncate");
    expect(titleAndProject[1]!.className).toContain("text-[12px]");
    expect(titleAndProject[1]!.className).toContain("text-muted");
    const emptyLine = rows[1]!.firstElementChild as HTMLElement;
    expect(Array.from(emptyLine.children).map((span) => span.textContent)).toEqual([
      "プロジェクトの無いタスク",
    ]);
  });

  it("絞り込みと検索 (題名と指示の部分一致、英字の大文字小文字を区別しない) で絞り、該当が無ければ文言を変える", async () => {
    const api = apiMock({
      list: vi.fn(async () => [
        taskView({ id: "a", title: "Deploy Check", prompt: "確認" }),
        taskView({ id: "b", title: "見張り", prompt: "PR の CI を確認" }),
      ]),
    });
    renderSwr(
      <SchedulePage
        controller={controller()}
        api={api}
        store={createScheduleStore({ api })}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
    );
    await screen.findByText("Deploy Check");
    fireEvent.change(screen.getByLabelText("状態"), { target: { value: "paused" } });
    expect(screen.getByText("条件に合う定期タスクはありません")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("状態"), { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText("定期タスクを検索"), {
      target: { value: "  deploy  " },
    });
    expect(screen.getByText("Deploy Check")).toBeInTheDocument();
    expect(screen.queryByText("見張り")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("定期タスクを検索"), {
      target: { value: "ci" },
    });
    expect(screen.getByText("見張り")).toBeInTheDocument();
    expect(screen.queryByText("Deploy Check")).not.toBeInTheDocument();
  });

  it("読み込み中は見出しと絞り込みの欄を保って Skeleton を出し、失敗したら再読み込みを出す", async () => {
    let resolveList: (tasks: ScheduleTaskView[]) => void = () => {};
    const api = apiMock({
      list: vi.fn(
        () =>
          new Promise<ScheduleTaskView[]>((resolve) => {
            resolveList = resolve;
          }),
      ),
    });
    renderSwr(
      <SchedulePage
        controller={controller()}
        api={api}
        store={createScheduleStore({ api })}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
    );
    expect(screen.getByRole("heading", { name: "定期タスク" })).toBeInTheDocument();
    expect(screen.getByLabelText("状態")).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "読み込み中" })).toBeInTheDocument();
    await act(async () => resolveList([taskView()]));
    expect(await screen.findByText("デプロイの確認")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "定期タスク" })).toBeInTheDocument();
    expect(screen.getByLabelText("状態")).toBeInTheDocument();
  });

  it("読み込みに失敗したら理由と再読み込みを出し、押すと読み直す", async () => {
    const list = vi
      .fn<ScheduleApi["list"]>()
      .mockRejectedValueOnce(new Error("読み込めません"))
      .mockResolvedValueOnce([taskView()]);
    const api = apiMock({ list });
    renderSwr(
      <SchedulePage
        controller={controller()}
        api={api}
        store={createScheduleStore({ api })}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
    );
    expect(await screen.findByText("定期タスクを読み込めませんでした。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    expect(await screen.findByText("デプロイの確認")).toBeInTheDocument();
  });

  it("終了したタスクがあれば終了したタスクを消すボタンを出し、確認で y/n を聞いて y で消す", async () => {
    const api = apiMock({
      list: vi.fn(async () => [
        taskView({ id: "ended", title: "終わったタスク", status: "ended", nextRunAt: null }),
      ]),
      clearEnded: vi.fn(async () => ({ deleted: 1 })),
    });
    const c = controller();
    renderSwr(
      <SchedulePage
        controller={c}
        api={api}
        store={createScheduleStore({ api })}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
    );
    await screen.findByRole("heading", { name: "定期タスク" });
    fireEvent.change(screen.getByLabelText("状態"), { target: { value: "all" } });
    await screen.findByText("終わったタスク");
    const clear = screen.getByRole("button", { name: "終了したタスクを消す" });
    fireEvent.click(clear);
    const no = screen.getByRole("button", { name: "いいえ (n)" });
    expect(no).toHaveFocus();
    fireEvent.keyDown(no, { key: "n" });
    expect(screen.queryByRole("button", { name: "はい (y)" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "終了したタスクを消す" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "いいえ (n)" }), { key: "y" });
    await waitFor(() => expect(api.clearEnded).toHaveBeenCalledTimes(1));
    expect(c.notify).toHaveBeenCalledWith("終了したタスクを 1 件消しました");
  });

  it("終了したタスクの確認中に検索欄へフォーカスがあるときは y で消さず、確認を閉じない", async () => {
    const clearEnded = vi.fn(async () => ({ deleted: 1 }));
    const api = apiMock({
      list: vi.fn(async () => [
        taskView({ id: "ended", title: "終わったタスク", status: "ended", nextRunAt: null }),
      ]),
      clearEnded,
    });
    renderSwr(
      <SchedulePage
        controller={controller()}
        api={api}
        store={createScheduleStore({ api })}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
    );
    await screen.findByRole("heading", { name: "定期タスク" });
    fireEvent.change(screen.getByLabelText("状態"), { target: { value: "all" } });
    await screen.findByText("終わったタスク");
    fireEvent.click(screen.getByRole("button", { name: "終了したタスクを消す" }));
    const search = screen.getByLabelText("定期タスクを検索");
    fireEvent.keyDown(search, { key: "y" });
    expect(clearEnded).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "はい (y)" })).toBeInTheDocument();
  });

  it("行を選ぶとそのタスクの詳細を開き、新しい定期タスクのボタンで新規の画面を開く", async () => {
    const api = apiMock({ list: vi.fn(async () => [taskView()]) });
    const c = controller();
    renderSwr(
      <SchedulePage
        controller={c}
        api={api}
        store={createScheduleStore({ api })}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: /デプロイの確認/ }));
    expect(c.navigate).toHaveBeenCalledWith("/schedule/t1");
    fireEvent.click(screen.getByRole("button", { name: "新しい定期タスク" }));
    expect(c.navigate).toHaveBeenCalledWith("/schedule/new");
  });

  it("配信の schedule_changed を受けたら一覧を読み直す", async () => {
    let listener: ((message?: ServerMessage) => void) | undefined;
    const list = vi.fn(async () => [taskView()]);
    const api = apiMock({ list });
    const store = createScheduleStore({
      api,
      subscribeChanges: (_topic, receive) => {
        listener = receive;
        return () => {};
      },
    });
    renderSwr(
      <SchedulePage
        controller={controller()}
        api={api}
        store={store}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
    );
    await screen.findByText("デプロイの確認");
    expect(list).toHaveBeenCalledTimes(1);
    await act(async () =>
      listener?.({ topic: "app", seq: 1, type: "schedule_changed", payload: {} }),
    );
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("終了した 1 回のタスクの日時は timing.at の日時を出し、過ぎた有効なタスクは配達待ちと出す", async () => {
    const api = apiMock({
      list: vi.fn(async () => [
        taskView({
          id: "waiting",
          title: "配達待ちのタスク",
          timing: { kind: "once", at: "2026-12-27T09:00:00+09:00" },
          nextRunAt: NOW - 60_000,
        }),
        taskView({
          id: "ended",
          title: "終了したタスク",
          status: "ended",
          timing: { kind: "once", at: "2026-12-27T09:00:00+09:00" },
          nextRunAt: null,
        }),
      ]),
    });
    renderSwr(
      <SchedulePage
        controller={controller()}
        api={api}
        store={createScheduleStore({ api })}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
    );
    await screen.findByText("配達待ちのタスク");
    expect(screen.getByText("有効 · 1 回 · 配達待ち")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("状態"), { target: { value: "all" } });
    expect(screen.getByText("終了 · 1 回 · 2026-12-27 09:00")).toBeInTheDocument();
  });
});

describe("PC の定期タスクの詳細", () => {
  const renderDetail = (
    options: {
      api?: ScheduleApi;
      task?: ScheduleTaskView;
      tab?: "rules" | "records";
      controller?: ReturnType<typeof controller>;
      subscribeChanges?: (topic: string, listener: (message?: ServerMessage) => void) => () => void;
      schedule?: ReturnType<typeof scheduleStub>["schedule"];
      now?: () => number;
    } = {},
  ) => {
    const task = options.task ?? taskView();
    const api =
      options.api ??
      apiMock({
        get: vi.fn(async () => task),
      });
    const c = options.controller ?? controller();
    const rendered = renderSwr(
      <ScheduleDetailPage
        controller={c}
        api={api}
        taskId={task.id}
        tab={options.tab ?? "rules"}
        subscribeChanges={options.subscribeChanges}
        schedule={options.schedule ?? scheduleStub().schedule}
        now={options.now ?? (() => NOW)}
      />,
    );
    return { api, c, task, unmount: rendered.unmount };
  };

  it("タスクを読み込み、見出しと欄の値と配達先の状態を出し、一覧へ戻るボタンで一覧へ移る", async () => {
    const { c } = renderDetail();
    expect(await screen.findByRole("heading", { name: "デプロイの確認" })).toBeInTheDocument();
    expect(screen.getByLabelText("定期タスクの名前")).toHaveValue("デプロイの確認");
    expect(screen.getByLabelText("指示")).toHaveValue("デプロイの状態を確認してください。");
    expect(screen.getByLabelText("配達先")).toHaveValue("new_once");
    expect(
      screen.getByRole("button", { name: "作った会話へ　デプロイの確認" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("時刻は Mac のタイムゾーン (Asia/Tokyo) で解釈します。"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "‹ 一覧へ戻る" }));
    expect(c.navigate).toHaveBeenCalledWith("/schedule");
  });

  it("存在しないタスクでは見つからないことと一覧へ戻るを出す", async () => {
    const api = apiMock({
      get: vi.fn(async () => {
        throw new ScheduleApiError(404, "not_found", "定期タスクが見つかりません。");
      }),
    });
    renderDetail({ api });
    expect(await screen.findByText("定期タスクが見つかりません。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "一覧へ戻る" })).toBeInTheDocument();
  });

  it("欄を書き換えると保存と変更を取り消すが出て、変えた項目だけを版付きで送る", async () => {
    const patch = vi.fn(async (_id: string, _body: unknown) =>
      taskView({ revision: 4, title: "新しい題名" }),
    );
    const { c } = renderDetail({ api: apiMock({ patch }) });
    const title = await screen.findByLabelText("定期タスクの名前");
    fireEvent.change(title, { target: { value: "新しい題名" } });
    expect(screen.getByRole("button", { name: "保存する" })).toBeInTheDocument();
    expect(screen.getByText("保存するか変更を取り消してから操作してください")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "今すぐ実行" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("t1", { expected_revision: 3, title: "新しい題名" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "保存する" })).not.toBeInTheDocument(),
    );
    expect(c.notify).not.toHaveBeenCalled();
  });

  it("検査に通らないあいだは理由を欄の下に出して保存できず、欄の外の Enter でだけ保存する", async () => {
    const patch = vi.fn(async () => taskView({ revision: 4, title: "直した題名" }));
    renderDetail({ api: apiMock({ patch }) });
    const title = await screen.findByLabelText("定期タスクの名前");
    fireEvent.change(title, { target: { value: "  " } });
    expect(screen.getByRole("alert")).toHaveTextContent("題名を入力してください。");
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    expect(patch).not.toHaveBeenCalled();
    fireEvent.change(title, { target: { value: "直した題名" } });
    fireEvent.keyDown(title, { key: "Enter" });
    expect(patch).not.toHaveBeenCalled();
    const root = document.querySelector("[data-schedule-detail]") as HTMLElement;
    fireEvent.keyDown(root, { key: "Enter" });
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("t1", { expected_revision: 3, title: "直した題名" }),
    );
  });

  it("ほかでタスクが変わったら競合として保存を止め、最新を読み込むと表示に戻る", async () => {
    let listener: ((message?: ServerMessage) => void) | undefined;
    const get = vi
      .fn<ScheduleApi["get"]>()
      .mockResolvedValueOnce(taskView())
      .mockResolvedValue(taskView({ revision: 5, title: "ほかで変わった題名" }));
    renderDetail({
      api: apiMock({ get }),
      subscribeChanges: (_topic, receive) => {
        listener = receive;
        return () => {};
      },
    });
    const title = await screen.findByLabelText("定期タスクの名前");
    fireEvent.change(title, { target: { value: "書きかけ" } });
    await act(async () =>
      listener?.({ topic: "app", seq: 1, type: "schedule_changed", payload: {} }),
    );
    expect(await screen.findByText(conflictMessage)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存する" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "最新を読み込む" }));
    await waitFor(() =>
      expect(screen.getByLabelText("定期タスクの名前")).toHaveValue("ほかで変わった題名"),
    );
    expect(screen.queryByText(conflictMessage)).not.toBeInTheDocument();
  });

  // AC-UC-019-041
  it("保存中は取り消せず、保存の失敗では理由と欄の値を保ち、つながらないときは決まった文を出す", async () => {
    const patch = vi.fn<ScheduleApi["patch"]>().mockRejectedValueOnce(new Error("保存の失敗"));
    renderDetail({ api: apiMock({ patch }) });
    const title = await screen.findByLabelText("定期タスクの名前");
    fireEvent.change(title, { target: { value: "新しい題名" } });
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    expect(screen.getByText("保存しています。")).toBeInTheDocument();
    const cancel = screen.getByRole("button", { name: "変更を取り消す" });
    fireEvent.click(cancel);
    expectDisabledAction(cancel);
    expect(await screen.findByText("保存の失敗")).toBeInTheDocument();
    expect(screen.getByLabelText("定期タスクの名前")).toHaveValue("新しい題名");
    patch.mockRejectedValueOnce(new ScheduleApiError(0, "network", "つながらない"));
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    expect(await screen.findByText(saveFailedMessage)).toBeInTheDocument();
    expectEnabledAction(cancel);
    expect(screen.getByText("保存するか変更を取り消してから操作してください")).toBeInTheDocument();
    fireEvent.click(cancel);
    expect(title).toHaveValue("デプロイの確認");
    expect(screen.queryByText(saveFailedMessage)).toBeNull();
  });

  it("版が合わない応答では競合の文を出して保存を止める", async () => {
    const patch = vi.fn(async () => {
      throw new ScheduleApiError(409, "conflict", "版が合いません", {
        reason: "revision_mismatch",
      });
    });
    renderDetail({ api: apiMock({ patch }) });
    fireEvent.change(await screen.findByLabelText("定期タスクの名前"), {
      target: { value: "新しい題名" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    expect(await screen.findByText(conflictMessage)).toBeInTheDocument();
  });

  // AC-UC-019-041
  it("一時停止の応答が編集の開始後に届くと、書きかけの曜日と指示を残して競合を知らせる", async () => {
    const task = taskView({ timing: { kind: "weekly", weekdays: [1, 3, 5], time: "09:00" } });
    const pause = deferred<ScheduleTaskView>();
    const api = apiMock({ get: async () => task, patch: () => pause.promise });
    renderDetail({ api });
    fireEvent.click(await screen.findByRole("button", { name: "一時停止" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "火曜日" }));
    fireEvent.change(screen.getByLabelText("指示"), { target: { value: "書きかけ" } });
    await act(async () =>
      pause.resolve({ ...task, status: "paused", nextRunAt: null, revision: 4 }),
    );
    expect(screen.getByRole("checkbox", { name: "火曜日" })).toBeChecked();
    expect(screen.getByLabelText("指示")).toHaveValue("書きかけ");
    expect(screen.getByText(conflictMessage)).toBeInTheDocument();
    expectDisabledAction(screen.getByRole("button", { name: "変更を取り消す" }));
  });

  // AC-UC-019-041
  it("今すぐ実行の結果が保存中に届いても、曜日と指示を保ち、後から届く保存の競合を知らせる", async () => {
    const task = taskView({ timing: { kind: "weekly", weekdays: [1, 3, 5], time: "09:00" } });
    const latest = deferred<ScheduleTaskView>();
    const save = deferred<ScheduleTaskView>();
    const get = vi
      .fn<ScheduleApi["get"]>()
      .mockResolvedValueOnce(task)
      .mockReturnValueOnce(latest.promise);
    const api = apiMock({ get, patch: () => save.promise });
    renderDetail({ api });
    const run = await screen.findByRole("button", { name: "今すぐ実行" });
    await act(async () => {
      fireEvent.click(run);
    });
    expect(get).toHaveBeenCalledTimes(2);
    const tuesday = screen.getByRole("checkbox", { name: "火曜日" });
    fireEvent.click(tuesday);
    fireEvent.change(screen.getByLabelText("指示"), { target: { value: "保存する指示" } });
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    expect(tuesday).toBeDisabled();
    expect(screen.getByText("保存しています。")).toBeInTheDocument();
    await act(async () => latest.resolve({ ...task, revision: 4, lastDeliveredAt: NOW }));
    expect(screen.getByText("保存しています。")).toBeInTheDocument();
    expect(tuesday).toBeDisabled();
    expect(tuesday).toBeChecked();
    expect(screen.getByLabelText("指示")).toHaveValue("保存する指示");
    expectDisabledAction(screen.getByRole("button", { name: "変更を取り消す" }));
    await act(async () =>
      save.reject(
        new ScheduleApiError(409, "conflict", "版が合いません", { reason: "revision_mismatch" }),
      ),
    );
    expect(screen.getByText(conflictMessage)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "最新を読み込む" })).toBeEnabled();
    expect(
      screen.getByText("上の「最新を読み込む」で保存済みの内容に戻ります。"),
    ).toBeInTheDocument();
    expect(tuesday).toBeDisabled();
    expect(tuesday).toBeChecked();
    expect(screen.getByLabelText("指示")).toHaveValue("保存する指示");
  });

  it("一時停止と再開と今すぐ実行と削除を操作でき、失敗の理由と押せない理由を出す", async () => {
    const pausedTask = taskView({ status: "paused", nextRunAt: null });
    const patch = vi
      .fn<ScheduleApi["patch"]>()
      .mockResolvedValueOnce(pausedTask)
      .mockResolvedValueOnce(taskView({ revision: 4 }));
    const run = vi.fn(async () => ({
      conversationId: "c1",
      conversationTitle: "デプロイの確認",
      deliveredAt: NOW,
    }));
    const remove = vi.fn(async (id: string) => ({ id, deleted: true as const }));
    const get = vi
      .fn<ScheduleApi["get"]>()
      .mockResolvedValueOnce(taskView())
      .mockResolvedValueOnce(
        taskView({ revision: 4, lastDeliveredAt: NOW, runNowAvailableAt: NOW + 60_000 }),
      );
    const { c } = renderDetail({
      api: apiMock({ patch, run, remove, get }),
      controller: controller(),
    });
    const pauseButton = await screen.findByRole("button", { name: "一時停止" });
    expectEnabledAction(pauseButton);
    expectEnabledAction(screen.getByRole("button", { name: "今すぐ実行" }));
    expectEnabledAction(screen.getByRole("button", { name: "削除する" }));
    fireEvent.click(pauseButton);
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("t1", { expected_revision: 3, active: false }),
    );
    expect(await screen.findByRole("button", { name: "再開" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "再開" }));
    await waitFor(() =>
      expect(patch).toHaveBeenLastCalledWith("t1", { expected_revision: 3, active: true }),
    );
    const runButton = await screen.findByRole("button", { name: "今すぐ実行" });
    expectEnabledAction(runButton);
    fireEvent.click(runButton);
    await waitFor(() => expect(run).toHaveBeenCalledWith("t1", 4));
    expect(
      await screen.findByText("前の配達から 60 秒たっていません。17:31:00 以降に実行できます。"),
    ).toBeInTheDocument();
    expectDisabledAction(screen.getByRole("button", { name: "今すぐ実行" }));
    expectEnabledAction(screen.getByRole("button", { name: "削除する" }));
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    const no = screen.getByRole("button", { name: "いいえ (n)" });
    expect(no).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "はい (y)" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("t1", 4));
    expect(c.navigate).toHaveBeenCalledWith("/schedule");
    expect(c.notify).toHaveBeenCalledWith("定期タスクを削除しました");
  });

  it("再開できないときは理由を出して押せず、失敗の理由があるときは再開できる", async () => {
    const oncePast = taskView({
      status: "paused",
      timing: { kind: "once", at: "2026-12-27T09:00:00+09:00" },
      nextRunAt: null,
    });
    const { api, unmount } = renderDetail({ api: apiMock({ get: vi.fn(async () => oncePast) }) });
    expect(
      await screen.findByText("次に実行する時刻がありません。時刻を変えてから再開してください。"),
    ).toBeInTheDocument();
    expectDisabledAction(screen.getByRole("button", { name: "再開" }));
    expect(api.patch).not.toHaveBeenCalled();
    unmount();
    const failed = taskView({
      status: "paused",
      timing: { kind: "once", at: "2026-12-27T09:00:00+09:00" },
      nextRunAt: null,
      lastError: "配達先の会話が終了しています",
    });
    const patch = vi.fn(async () => taskView({ status: "active", revision: 4 }));
    renderDetail({ api: apiMock({ get: vi.fn(async () => failed), patch }) });
    const resume = await screen.findByRole("button", { name: "再開" });
    expectEnabledAction(resume);
    fireEvent.click(resume);
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("t1", { expected_revision: 3, active: true }),
    );
  });

  it("書き換えの途中は操作のボタンが薄い灰色の地と灰色の文字になり、理由を横に出す", async () => {
    renderDetail();
    await screen.findByLabelText("定期タスクの名前");
    for (const name of ["一時停止", "今すぐ実行", "削除する"]) {
      expectEnabledAction(screen.getByRole("button", { name }));
    }
    fireEvent.change(screen.getByLabelText("定期タスクの名前"), {
      target: { value: "書きかけ" },
    });
    for (const name of ["一時停止", "今すぐ実行", "削除する"]) {
      expectDisabledAction(screen.getByRole("button", { name }));
    }
    expect(screen.getByText("保存するか変更を取り消してから操作してください")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "変更を取り消す" }));
    for (const name of ["一時停止", "今すぐ実行", "削除する"]) {
      expectEnabledAction(screen.getByRole("button", { name }));
    }
  });

  it("操作の要求を送っているあいだは操作のボタンが押せない見た目になり、理由の文を出さない", async () => {
    let resolvePatch: (task: ScheduleTaskView) => void = () => {};
    const patch = vi.fn(
      () =>
        new Promise<ScheduleTaskView>((resolve) => {
          resolvePatch = resolve;
        }),
    );
    renderDetail({ api: apiMock({ patch }) });
    await screen.findByLabelText("定期タスクの名前");
    expect(screen.getByText("次 12/27 19:30 (あと 2 時間)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "一時停止" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    for (const name of ["一時停止", "今すぐ実行", "削除する"]) {
      expectDisabledAction(screen.getByRole("button", { name }));
    }
    expect(screen.queryByText("次 12/27 19:30 (あと 2 時間)")).not.toBeInTheDocument();
    await act(async () => resolvePatch(taskView({ revision: 4 })));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "一時停止" })).toHaveAttribute(
        "aria-disabled",
        "false",
      ),
    );
    expect(screen.getByText("次 12/27 19:30 (あと 2 時間)")).toBeInTheDocument();
  });

  it("今すぐ実行は 60 秒たつと押せる見た目に戻り、理由の文が消える", async () => {
    let now = NOW;
    const stub = scheduleStub();
    const task = taskView({ lastDeliveredAt: NOW, runNowAvailableAt: NOW + 60_000 });
    renderDetail({
      api: apiMock({ get: vi.fn(async () => task) }),
      now: () => now,
      schedule: stub.schedule,
    });
    expect(
      await screen.findByText("前の配達から 60 秒たっていません。17:31:00 以降に実行できます。"),
    ).toBeInTheDocument();
    expectDisabledAction(screen.getByRole("button", { name: "今すぐ実行" }));
    expectEnabledAction(screen.getByRole("button", { name: "一時停止" }));
    now += 60_000;
    await act(async () => stub.tick());
    expectEnabledAction(screen.getByRole("button", { name: "今すぐ実行" }));
    expect(screen.queryByText(/60 秒たっていません/)).not.toBeInTheDocument();
  });

  it("配達先が閉じているときは今すぐ実行を押せず理由を出す", async () => {
    const closed = taskView({
      target: {
        ...taskView().target,
        conversationEnded: true,
      },
    });
    renderDetail({ api: apiMock({ get: vi.fn(async () => closed) }) });
    expect(await screen.findByText("配達先の会話が終了しています。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "今すぐ実行" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("配達できない理由を出し、配達先を変えずに保存できる", async () => {
    const failed = taskView({ lastError: "配達先の会話が終了しています" });
    const patch = vi.fn(async () => taskView({ revision: 4, title: "新しい題名" }));
    renderDetail({ api: apiMock({ get: vi.fn(async () => failed), patch }) });
    expect(
      await screen.findByText("配達できません: 配達先の会話が終了しています"),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("定期タスクの名前"), {
      target: { value: "新しい題名" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith("t1", { expected_revision: 3, title: "新しい題名" }),
    );
  });

  it("タブを押すと記録の URL へ移り、← / → でも切り替える", async () => {
    const c = controller();
    renderDetail({ controller: c });
    const rules = await screen.findByRole("tab", { name: "ルール" });
    const records = screen.getByRole("tab", { name: "記録" });
    expect(rules).toHaveAttribute("aria-selected", "true");
    fireEvent.click(records);
    expect(c.navigate).toHaveBeenCalledWith("/schedule/t1?tab=records");
    fireEvent.keyDown(rules, { key: "ArrowRight" });
    expect(c.navigate).toHaveBeenLastCalledWith("/schedule/t1?tab=records");
  });

  it("記録のタブでは 20 件ずつ読み、続きを足し、指示を 3 行に畳み、会話が無ければ理由を出す", async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) =>
      delivery(25 - index, {
        prompt: index === 0 ? "1 行目\n2 行目\n3 行目\n4 行目" : "指示",
        conversationTitle: index === 1 ? null : "デプロイの確認",
        conversationAvailable: index === 1 ? false : true,
      }),
    );
    const deliveries = vi
      .fn<ScheduleApi["deliveries"]>()
      .mockResolvedValueOnce({ deliveries: firstPage, hasMore: true, historyPruned: false })
      .mockResolvedValueOnce({
        deliveries: [delivery(5, { prompt: "最後の指示" })],
        hasMore: false,
        historyPruned: true,
      });
    renderDetail({ api: apiMock({ deliveries }), tab: "records" });
    expect(await screen.findByText(/1 行目/)).toBeInTheDocument();
    expect(screen.queryByText(/4 行目/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "全文を表示" }));
    expect(screen.getByText(/4 行目/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "会話が見つかりません" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "さらに読み込む" }));
    await waitFor(() =>
      expect(deliveries).toHaveBeenLastCalledWith("t1", { limit: 20, before: 6 }),
    );
    expect(await screen.findByText("最後の指示")).toBeInTheDocument();
    expect(
      screen.getByText("古い配達の記録は消えました (タスクごとに最新 200 件・30 日分を残します)"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "さらに読み込む" })).not.toBeInTheDocument();
  });

  it("記録の読み込みに失敗したら前に読めた記録を残して理由と再読み込みを出し、配信で最新のページを読み直す", async () => {
    let listener: ((message?: ServerMessage) => void) | undefined;
    const deliveries = vi
      .fn<ScheduleApi["deliveries"]>()
      .mockResolvedValueOnce({
        deliveries: [delivery(1, { prompt: "前の指示" })],
        hasMore: false,
        historyPruned: false,
      })
      .mockRejectedValueOnce(new Error("記録を読めません"))
      .mockResolvedValueOnce({
        deliveries: [delivery(2, { prompt: "新しい指示" })],
        hasMore: false,
        historyPruned: false,
      });
    renderDetail({
      api: apiMock({ deliveries }),
      tab: "records",
      subscribeChanges: (_topic, receive) => {
        listener = receive;
        return () => {};
      },
    });
    expect(await screen.findByText("前の指示")).toBeInTheDocument();
    await act(async () =>
      listener?.({ topic: "app", seq: 1, type: "schedule_changed", payload: {} }),
    );
    expect(await screen.findByText("記録を読めません")).toBeInTheDocument();
    expect(screen.getByText("前の指示")).toBeInTheDocument();
    await act(async () =>
      listener?.({ topic: "app", seq: 2, type: "schedule_changed", payload: {} }),
    );
    expect(await screen.findByText("新しい指示")).toBeInTheDocument();
  });

  it("詳細を開いているあいだに削除されたら一覧へ戻り、削除されたお知らせを出す", async () => {
    let listener: ((message?: ServerMessage) => void) | undefined;
    const get = vi
      .fn<ScheduleApi["get"]>()
      .mockResolvedValueOnce(taskView())
      .mockRejectedValueOnce(
        new ScheduleApiError(404, "not_found", "定期タスクが見つかりません。"),
      );
    const c = controller();
    renderDetail({
      api: apiMock({ get }),
      controller: c,
      subscribeChanges: (_topic, receive) => {
        listener = receive;
        return () => {};
      },
    });
    await screen.findByLabelText("定期タスクの名前");
    await act(async () =>
      listener?.({ topic: "app", seq: 1, type: "schedule_changed", payload: {} }),
    );
    await waitFor(() => expect(c.navigate).toHaveBeenCalledWith("/schedule"));
    expect(c.notify).toHaveBeenCalledWith(deletedMessage);
  });

  it("削除の確認中に欄へフォーカスがあるときは y で削除しない", async () => {
    const remove = vi.fn(async (id: string) => ({ id, deleted: true as const }));
    renderDetail({ api: apiMock({ remove }) });
    await screen.findByLabelText("定期タスクの名前");
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    const title = screen.getByLabelText("定期タスクの名前");
    fireEvent.keyDown(title, { key: "y" });
    expect(remove).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "はい (y)" })).toBeInTheDocument();
  });

  it("題名の末尾に空白を足しただけでは保存できず、欄の値は表示に戻る", async () => {
    renderDetail();
    const title = await screen.findByLabelText("定期タスクの名前");
    fireEvent.change(title, { target: { value: "デプロイの確認 " } });
    expect(screen.queryByRole("button", { name: "保存する" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "今すぐ実行" })).toHaveAttribute(
      "aria-disabled",
      "false",
    );
  });

  it("読み込みに失敗したときは応答の文と再読み込みを出し、保存の失敗の文は出さない", async () => {
    const get = vi
      .fn<ScheduleApi["get"]>()
      .mockRejectedValueOnce(
        new ScheduleApiError(
          0,
          "network",
          "サーバーにつながりません。少し待ってからお試しください。",
        ),
      );
    renderDetail({ api: apiMock({ get }) });
    expect(
      await screen.findByText("サーバーにつながりません。少し待ってからお試しください。"),
    ).toBeInTheDocument();
    expect(screen.queryByText(saveFailedMessage)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "再読み込み" })).toBeInTheDocument();
  });

  // AC-UC-019-094 AC-UC-019-095 AC-UC-019-096
  it("毎週の詳細で Space は操作中の曜日だけを切り替え、最後の曜日を外すと選び直すまで保存できない", async () => {
    const user = userEvent.setup();
    const { api } = renderDetail({
      task: taskView({ timing: { kind: "weekly", weekdays: [1, 3, 5], time: "09:00" } }),
    });
    const days = within(await screen.findByRole("group", { name: "曜日" }));
    const selected = () => days.getAllByRole("checkbox", { checked: true });
    const monday = days.getByRole("checkbox", { name: "月曜日" });
    const tuesday = days.getByRole("checkbox", { name: "火曜日" });
    const wednesday = days.getByRole("checkbox", { name: "水曜日" });
    const friday = days.getByRole("checkbox", { name: "金曜日" });
    monday.focus();
    await user.tab();
    expect(tuesday).toHaveFocus();
    await user.keyboard(" ");
    expect(selected()).toEqual([monday, tuesday, wednesday, friday]);
    await user.keyboard(" ");
    expect(selected()).toEqual([monday, wednesday, friday]);

    for (const day of [monday, wednesday, friday]) fireEvent.click(day);
    expect(screen.getByRole("alert").textContent).toBe("毎週の曜日を 1 つ以上選んでください。");
    const save = screen.getByRole("button", { name: "保存する" });
    expect(save).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(save);
    fireEvent.click(tuesday);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(save).toHaveAttribute("aria-disabled", "false");
    expect(selected()).toEqual([tuesday]);
    expect(screen.getByLabelText("時刻")).toHaveValue("09:00");
    expect(api.patch).not.toHaveBeenCalled();
    expect(api.run).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "変更を取り消す" }));
    expect(selected()).toEqual([monday, wednesday, friday]);
  });

  // AC-UC-019-041
  it("保存中と競合のあいだは変更を取り消せず、選択欄と曜日のチェックを操作できない", async () => {
    let listener: ((message?: ServerMessage) => void) | undefined;
    const get = vi
      .fn<ScheduleApi["get"]>()
      .mockResolvedValueOnce(taskView())
      .mockResolvedValue(taskView({ revision: 4, title: "ほかで変わった題名" }));
    let resolvePatch: (task: ScheduleTaskView) => void = () => {};
    const patch = vi.fn(
      () =>
        new Promise<ScheduleTaskView>((resolve) => {
          resolvePatch = resolve;
        }),
    );
    const { c } = renderDetail({
      api: apiMock({ get, patch }),
      subscribeChanges: (_topic, receive) => {
        listener = receive;
        return () => {};
      },
    });
    fireEvent.change(await screen.findByLabelText("実行時刻の種類"), {
      target: { value: "weekly" },
    });
    await act(async () =>
      listener?.({ topic: "app", seq: 1, type: "schedule_changed", payload: {} }),
    );
    expect(await screen.findByText(conflictMessage)).toBeInTheDocument();
    expect(screen.getByLabelText("配達先")).toBeDisabled();
    expect(screen.getByLabelText("プロジェクト")).toBeDisabled();
    expect(screen.getByLabelText("実行時刻の種類")).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "月曜日" })).toBeDisabled();
    const cancel = screen.getByRole("button", { name: "変更を取り消す" });
    fireEvent.click(cancel);
    expect(screen.getByText(conflictMessage)).toBeInTheDocument();
    expectDisabledAction(cancel);
    const reload = screen.getByRole("button", { name: "最新を読み込む" });
    const read = deferred<ScheduleTaskView>();
    get.mockReturnValueOnce(read.promise);
    fireEvent.click(reload);
    fireEvent.click(reload);
    expect(get).toHaveBeenCalledTimes(3);
    await act(async () => read.reject(new Error("読み込み失敗")));
    await waitFor(() => expect(c.notify).toHaveBeenCalledWith("読み込み失敗", "error"));
    expect(screen.getByText(conflictMessage)).toBeInTheDocument();
    expect(
      screen.getByText("上の「最新を読み込む」で保存済みの内容に戻ります。"),
    ).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "月曜日" })).toBeDisabled();
    expectDisabledAction(cancel);
    fireEvent.click(screen.getByRole("button", { name: "最新を読み込む" }));
    await waitFor(() =>
      expect(screen.getByLabelText("定期タスクの名前")).toHaveValue("ほかで変わった題名"),
    );
    fireEvent.change(screen.getByLabelText("実行時刻の種類"), {
      target: { value: "weekly" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText("配達先")).toBeDisabled();
    expect(screen.getByLabelText("プロジェクト")).toBeDisabled();
    expect(screen.getByLabelText("実行時刻の種類")).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "月曜日" })).toBeDisabled();
    const savingCancel = screen.getByRole("button", { name: "変更を取り消す" });
    fireEvent.click(savingCancel);
    expect(screen.getByRole("checkbox", { name: "月曜日" })).toBeDisabled();
    expectDisabledAction(savingCancel);
    await act(async () => resolvePatch(taskView({ revision: 5, title: "ほかで変わった題名" })));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "保存する" })).not.toBeInTheDocument(),
    );
  });

  it("プロジェクトの選択肢の読み込みに失敗したら欄とボタンの代わりに理由と再読み込みを出し、押すと読み直す", async () => {
    const projects = vi
      .fn<ScheduleApi["projects"]>()
      .mockRejectedValueOnce(new Error("プロジェクトを読み込めません"))
      .mockResolvedValueOnce([{ id: "p", name: "shop-api" }]);
    renderDetail({ api: apiMock({ projects }) });
    expect(await screen.findByText("プロジェクトを読み込めません")).toBeInTheDocument();
    expect(
      screen.queryByText("プロジェクトがありません。先にプロジェクトを登録してください。"),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("定期タスクの名前")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "今すぐ実行" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "削除する" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    await waitFor(() => expect(projects).toHaveBeenCalledTimes(2));
    expect(await screen.findByLabelText("定期タスクの名前")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "今すぐ実行" })).toBeInTheDocument();
  });

  it("タイムゾーンの読み込みに失敗したら理由と再読み込みを出し、再読み込みで欄を出す", async () => {
    const timeZone = vi
      .fn<ScheduleApi["timeZone"]>()
      .mockRejectedValueOnce(new Error("タイムゾーンを読み込めません"))
      .mockResolvedValueOnce(TZ);
    renderDetail({ api: apiMock({ timeZone }) });
    expect(await screen.findByText("タイムゾーンを読み込めません")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    expect(await screen.findByLabelText("定期タスクの名前")).toBeInTheDocument();
    expect(
      screen.getByText("時刻は Mac のタイムゾーン (Asia/Tokyo) で解釈します。"),
    ).toBeInTheDocument();
  });
});

describe("新しい定期タスク", () => {
  it("初めの値は新規の既定値で、検査に通るときだけ作成でき、成功したら作ったタスクの詳細を開く", async () => {
    const created = taskView({ id: "created", title: "新しいタスク" });
    const create = vi.fn(async () => created);
    const api = apiMock({ create });
    const c = controller();
    renderSwr(<ScheduleNewPage controller={c} api={api} now={() => NOW} />);
    const title = await screen.findByLabelText("定期タスクの名前");
    expect(title).toHaveValue("");
    expect(screen.getByLabelText("配達先")).toHaveValue("new_once");
    expect(screen.getByLabelText("プロジェクト")).toHaveValue("p");
    expect(screen.getByLabelText("実行時刻の種類")).toHaveValue("once");
    expect(screen.getByRole("button", { name: "作成する" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    fireEvent.change(title, { target: { value: "新しいタスク" } });
    fireEvent.change(screen.getByLabelText("指示"), {
      target: { value: "状態を確認してください。" },
    });
    const button = screen.getByRole("button", { name: "作成する" });
    expect(button).toHaveAttribute("aria-disabled", "false");
    fireEvent.click(button);
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        title: "新しいタスク",
        prompt: "状態を確認してください。",
        timing: {
          kind: "once",
          at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+09:00$/),
        },
        target: { kind: "new_once", projectId: "p" },
      }),
    );
    expect(c.navigate).toHaveBeenCalledWith("/schedule/created");
  });

  it("作成に失敗したら理由を出して欄の値を保ち、やめるで一覧へ戻る", async () => {
    const create = vi.fn(async () => {
      throw new Error("作成できません");
    });
    const api = apiMock({ create });
    const c = controller();
    renderSwr(<ScheduleNewPage controller={c} api={api} now={() => NOW} />);
    fireEvent.change(await screen.findByLabelText("定期タスクの名前"), {
      target: { value: "新しいタスク" },
    });
    fireEvent.change(screen.getByLabelText("指示"), { target: { value: "確認" } });
    fireEvent.click(screen.getByRole("button", { name: "作成する" }));
    expect(await screen.findByText("作成できません")).toBeInTheDocument();
    expect(screen.getByLabelText("定期タスクの名前")).toHaveValue("新しいタスク");
    fireEvent.click(screen.getByRole("button", { name: "やめる" }));
    expect(c.navigate).toHaveBeenCalledWith("/schedule");
  });

  it("登録中のプロジェクトが無いときはメッセージを出し、作成できない", async () => {
    const api = apiMock({ projects: vi.fn(async () => []) });
    renderSwr(<ScheduleNewPage controller={controller()} api={api} now={() => NOW} />);
    expect(
      await screen.findByText("プロジェクトがありません。先にプロジェクトを登録してください。"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("配達先")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("定期タスクの名前"), { target: { value: "題名" } });
    fireEvent.change(screen.getByLabelText("指示"), { target: { value: "指示" } });
    expect(screen.getByRole("button", { name: "作成する" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("会話の画面から開いたときはその会話のプロジェクトを初めの値にする", async () => {
    const projects = vi.fn(async () => [
      { id: "p", name: "shop-api" },
      { id: "q", name: "notes-cli" },
    ]);
    const api = apiMock({ projects });
    renderSwr(
      <ScheduleNewPage controller={controller()} api={api} initialProjectId="q" now={() => NOW} />,
    );
    await waitFor(() => expect(screen.getByLabelText("プロジェクト")).toHaveValue("q"));
  });

  it("タイムゾーンの読み込みに失敗したら理由と再読み込みを出し、再読み込みで欄を出す", async () => {
    const timeZone = vi
      .fn<ScheduleApi["timeZone"]>()
      .mockRejectedValueOnce(new Error("タイムゾーンを読み込めません"))
      .mockResolvedValueOnce(TZ);
    renderSwr(
      <ScheduleNewPage controller={controller()} api={apiMock({ timeZone })} now={() => NOW} />,
    );
    expect(await screen.findByText("タイムゾーンを読み込めません")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    expect(await screen.findByLabelText("定期タスクの名前")).toBeInTheDocument();
    expect(
      screen.getByText("時刻は Mac のタイムゾーン (Asia/Tokyo) で解釈します。"),
    ).toBeInTheDocument();
  });

  it("プロジェクトの読み込みに失敗したら理由と再読み込みを出し、再読み込みで欄を出す", async () => {
    const projects = vi
      .fn<ScheduleApi["projects"]>()
      .mockRejectedValueOnce(new Error("プロジェクトを読み込めません"))
      .mockResolvedValueOnce([{ id: "p", name: "shop-api" }]);
    renderSwr(
      <ScheduleNewPage controller={controller()} api={apiMock({ projects })} now={() => NOW} />,
    );
    expect(await screen.findByText("プロジェクトを読み込めません")).toBeInTheDocument();
    expect(screen.queryByLabelText("定期タスクの名前")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "作成する" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    await waitFor(() => expect(projects).toHaveBeenCalledTimes(2));
    expect(await screen.findByLabelText("定期タスクの名前")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "作成する" })).toBeInTheDocument();
  });

  // AC-UC-019-095 AC-UC-019-096
  it("毎週の新規作成で実行日をすべて外すと案内が出て、選び直すと入力を保って作成できる", async () => {
    const api = apiMock();
    renderSwr(<ScheduleNewPage controller={controller()} api={api} now={() => NOW} />);
    fireEvent.change(await screen.findByLabelText("定期タスクの名前"), {
      target: { value: "進捗の確認" },
    });
    fireEvent.change(screen.getByLabelText("指示"), { target: { value: "進捗をまとめて" } });
    fireEvent.change(screen.getByLabelText("実行時刻の種類"), { target: { value: "weekly" } });
    const days = within(screen.getByRole("group", { name: "曜日" }));
    const create = screen.getByRole("button", { name: "作成する" });
    expect(create).toHaveAttribute("aria-disabled", "false");
    for (const day of days.getAllByRole("checkbox", { checked: true })) fireEvent.click(day);
    expect(screen.getByRole("alert").textContent).toBe("毎週の曜日を 1 つ以上選んでください。");
    expect(create).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(create);
    fireEvent.click(days.getByRole("checkbox", { name: "火曜日" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(create).toHaveAttribute("aria-disabled", "false");
    expect(api.create).not.toHaveBeenCalled();
    expect(api.run).not.toHaveBeenCalled();
    fireEvent.click(create);
    await waitFor(() =>
      expect(api.create).toHaveBeenCalledWith({
        title: "進捗の確認",
        prompt: "進捗をまとめて",
        target: { kind: "new_once", projectId: "p" },
        timing: { kind: "weekly", weekdays: [2], time: "09:00" },
      }),
    );
  });

  // AC-UC-019-088 AC-UC-019-092
  it("実行時刻の種類を変えると種類ごとの初めの値になり、間隔の切り替えでは数値を保つ", async () => {
    renderSwr(<ScheduleNewPage controller={controller()} api={apiMock()} now={() => NOW} />);
    const kind = await screen.findByLabelText("実行時刻の種類");
    fireEvent.change(kind, { target: { value: "every_minutes" } });
    fireEvent.change(screen.getByLabelText("間隔"), { target: { value: "30" } });
    fireEvent.change(kind, { target: { value: "every_hours" } });
    expect(screen.getByLabelText("間隔")).toHaveValue("30");
    fireEvent.change(kind, { target: { value: "weekly" } });
    expect(screen.getByLabelText("時刻")).toHaveValue("09:00");
    const days = within(screen.getByRole("group", { name: "曜日" }));
    expect(days.getAllByRole("checkbox")).toHaveLength(7);
    for (const name of ["月曜日", "火曜日", "水曜日", "木曜日", "金曜日"]) {
      expect(days.getByRole("checkbox", { name, checked: true })).toBeVisible();
    }
    for (const name of ["土曜日", "日曜日"]) {
      expect(days.getByRole("checkbox", { name, checked: false })).toBeVisible();
    }
    fireEvent.change(kind, { target: { value: "monthly" } });
    expect(screen.getByLabelText("日")).toHaveValue("1");
    fireEvent.change(kind, { target: { value: "cron" } });
    expect(screen.getByLabelText("cron の式")).toHaveValue("0 9 * * *");
  });
});

describe("編集の欄の値と差分送信", () => {
  const base: EditorValues = {
    ...defaultNewValues({ projectId: "p", now: 0, timeZone: TZ }),
    title: "デプロイの確認",
    prompt: "デプロイの状態を確認してください。",
    targetKind: "new_once",
    projectId: "p",
  };

  it.each([
    [
      "1 回",
      { kind: "once", at: "2026-12-28T09:15:00+09:00" } as const,
      { timingKind: "once", onceDate: "2026-12-28", onceTime: "09:15" },
    ],
    [
      "N 分ごと",
      { kind: "every", amount: 30, unit: "minutes" } as const,
      { timingKind: "every_minutes", intervalAmount: "30" },
    ],
    [
      "N 時間ごと",
      { kind: "every", amount: 2, unit: "hours" } as const,
      { timingKind: "every_hours", intervalAmount: "2" },
    ],
    [
      "毎週",
      { kind: "weekly", weekdays: [5, 1, 3], time: "08:15" } as const,
      { timingKind: "weekly", weekdays: [1, 3, 5], time: "08:15" },
    ],
    [
      "毎月",
      { kind: "monthly", day: 15, time: "09:30" } as const,
      { timingKind: "monthly", monthlyDay: "15", time: "09:30" },
    ],
    [
      "cron",
      { kind: "cron", expression: "0 9 * * 1-5" } as const,
      { timingKind: "cron", cron: "0 9 * * 1-5" },
    ],
  ])("%s のタスクを欄の値に読み込む", (_, timing, expected) => {
    const values = valuesFromTask(taskView({ timing: timing as ScheduleTaskView["timing"] }), TZ);
    expect(values).toEqual({ ...base, ...expected });
  });

  it.each([
    [
      "題名",
      (values: EditorValues): EditorValues => ({ ...values, title: "新しい題名" }),
      { expected_revision: 3, title: "新しい題名" },
    ],
    [
      "指示",
      (values: EditorValues): EditorValues => ({ ...values, prompt: "新しい指示" }),
      { expected_revision: 3, prompt: "新しい指示" },
    ],
    [
      "実行時刻",
      (values: EditorValues): EditorValues => ({
        ...values,
        timingKind: "weekly",
        weekdays: [1, 3, 5],
        time: "10:00",
      }),
      { expected_revision: 3, timing: { kind: "weekly", weekdays: [1, 3, 5], time: "10:00" } },
    ],
    [
      "配達先",
      (values: EditorValues): EditorValues => ({
        ...values,
        targetKind: "new",
        projectId: "p",
      }),
      { expected_revision: 3, target: { kind: "new", projectId: "p" } },
    ],
  ])("%s を変えると変えた項目だけを版付きで送る", (_, change, expected) => {
    const task = taskView();
    const saved = valuesFromTask(task, TZ);
    expect(buildUpdateSend(change(saved), saved, task, TZ, NOW)).toEqual({
      kind: "update",
      body: expected,
    });
  });
});

describe("編集の欄の状態機械", () => {
  const statuses = ["display", "editing", "saving", "failed", "conflict"] as const;
  type Status = (typeof statuses)[number];
  const events = [
    "open",
    "submit",
    "responseOk",
    "responseConflict",
    "responseFailure",
    "externalUpdate",
    "deleted",
    "navigateAway",
    "historyBack",
    "tick",
    "resize",
    "hidden",
  ] as const;
  type EventName = (typeof events)[number];
  type EffectKind = "none" | "close" | "send" | "navigate";
  const none = (next: Status) => ({ next, effect: "none" as const });
  const table: Record<Status, Record<EventName, { next: Status; effect: EffectKind }>> = {
    display: {
      open: none("display"),
      submit: none("display"),
      responseOk: none("display"),
      responseConflict: none("display"),
      responseFailure: none("display"),
      externalUpdate: none("display"),
      deleted: { next: "display", effect: "navigate" },
      navigateAway: { next: "display", effect: "close" },
      historyBack: { next: "display", effect: "close" },
      tick: none("display"),
      resize: none("display"),
      hidden: none("display"),
    },
    editing: {
      open: none("editing"),
      submit: { next: "saving", effect: "send" },
      responseOk: none("editing"),
      responseConflict: none("editing"),
      responseFailure: none("editing"),
      externalUpdate: none("conflict"),
      deleted: { next: "editing", effect: "navigate" },
      navigateAway: { next: "editing", effect: "close" },
      historyBack: { next: "editing", effect: "close" },
      tick: none("editing"),
      resize: none("editing"),
      hidden: none("editing"),
    },
    saving: {
      open: none("saving"),
      submit: none("saving"),
      responseOk: none("display"),
      responseConflict: none("conflict"),
      responseFailure: none("failed"),
      externalUpdate: none("saving"),
      deleted: { next: "saving", effect: "navigate" },
      navigateAway: { next: "saving", effect: "close" },
      historyBack: { next: "saving", effect: "close" },
      tick: none("saving"),
      resize: none("saving"),
      hidden: none("saving"),
    },
    failed: {
      open: none("failed"),
      submit: { next: "saving", effect: "send" },
      responseOk: none("failed"),
      responseConflict: none("failed"),
      responseFailure: none("failed"),
      externalUpdate: none("conflict"),
      deleted: { next: "failed", effect: "navigate" },
      navigateAway: { next: "failed", effect: "close" },
      historyBack: { next: "failed", effect: "close" },
      tick: none("failed"),
      resize: none("failed"),
      hidden: none("failed"),
    },
    conflict: {
      open: none("conflict"),
      submit: none("conflict"),
      responseOk: none("conflict"),
      responseConflict: none("conflict"),
      responseFailure: none("conflict"),
      externalUpdate: none("conflict"),
      deleted: { next: "conflict", effect: "navigate" },
      navigateAway: { next: "conflict", effect: "close" },
      historyBack: { next: "conflict", effect: "close" },
      tick: none("conflict"),
      resize: none("conflict"),
      hidden: none("conflict"),
    },
  };

  const defaults = defaultNewValues({ projectId: "p", now: NOW, timeZone: TZ });
  const savedTask = taskView();
  const responseTask = taskView({ revision: 4, title: "保存した題名" });
  const createdTask = taskView({ id: "created", revision: 1, title: "作ったタスク" });
  const externalTask = taskView({ revision: 5, title: "外の題名" });
  const taskValues = (task: ScheduleTaskView): EditorValues => ({
    ...defaultNewValues({ projectId: task.target.projectId ?? "", now: 0, timeZone: TZ }),
    title: task.title,
    prompt: task.prompt,
    targetKind: task.target.kind,
    projectId: task.target.projectId ?? "",
    timingKind: "daily",
    time: "09:00",
  });
  const stateFor = (status: Status): EditorState => {
    const base = editorOpen(savedTask, defaults, TZ);
    if (status === "display") return base;
    const dirty = editorValuesChanged(base, { ...base.values, title: "書きかけ" }, null);
    if (status === "editing") return dirty;
    if (status === "saving") return { ...dirty, status: "saving" };
    if (status === "failed") return { ...dirty, status: "failed", message: "失敗" };
    return { ...dirty, status: "conflict", message: conflictMessage };
  };
  const eventFor = (name: EventName): EditorEvent => {
    switch (name) {
      case "open":
        return { type: "open", task: savedTask, defaults };
      case "submit":
        return {
          type: "submit",
          validation: null,
          build: (values) => ({
            kind: "update",
            body: { expected_revision: savedTask.revision, title: values.title },
          }),
        };
      case "responseOk":
        return { type: "responseOk", task: responseTask, isNew: false };
      case "responseConflict":
        return { type: "responseConflict", message: conflictMessage };
      case "responseFailure":
        return { type: "responseFailure", message: saveFailedMessage };
      case "externalUpdate":
        return { type: "externalUpdate", task: externalTask };
      default:
        return { type: name };
    }
  };
  const expectedEffect = (kind: EffectKind, state: EditorState): EditorEffect => {
    switch (kind) {
      case "none":
        return { type: "none" };
      case "close":
        return { type: "close" };
      case "send":
        return {
          type: "send",
          send: {
            kind: "update",
            body: { expected_revision: savedTask.revision, title: state.values.title },
          },
        };
      case "navigate":
        return { type: "navigate", url: "/schedule", notify: deletedMessage };
    }
  };
  const modelTransition = (status: Status, name: EventName, state: EditorState) => {
    const spec = table[status][name];
    let next = state;
    switch (name) {
      case "open":
        if (status === "display") {
          const values = taskValues(savedTask);
          next = {
            status: "display",
            values,
            saved: values,
            savedTask,
            message: null,
            validation: null,
          };
        }
        break;
      case "submit":
        if (status === "editing" || status === "failed")
          next = { ...state, status: "saving", message: null, validation: null };
        break;
      case "responseOk":
        if (status === "saving") {
          const values = taskValues(responseTask);
          next = {
            status: "display",
            values,
            saved: values,
            savedTask: responseTask,
            message: null,
            validation: null,
          };
        }
        break;
      case "responseConflict":
        if (status === "saving")
          next = { ...state, status: "conflict", message: conflictMessage, validation: null };
        break;
      case "responseFailure":
        if (status === "saving")
          next = { ...state, status: "failed", message: saveFailedMessage, validation: null };
        break;
      case "externalUpdate": {
        const saved = taskValues(externalTask);
        if (status === "display")
          next = {
            ...state,
            status: "display",
            values: saved,
            saved,
            savedTask: externalTask,
            message: null,
            validation: null,
          };
        else if (status === "editing" || status === "failed")
          next = {
            ...state,
            status: "conflict",
            saved,
            savedTask: externalTask,
            message: conflictMessage,
            validation: null,
          };
        else next = { ...state, saved, savedTask: externalTask };
        break;
      }
      default:
        break;
    }
    return { state: next, effect: expectedEffect(spec.effect, state) };
  };
  const covered = new Set<string>();
  const check = (status: Status, name: EventName, state: EditorState) => {
    covered.add(`${status}:${name}`);
    const result = editorTransition(state, eventFor(name), TZ);
    const expected = modelTransition(status, name, state);
    expect({ status, name, result }).toEqual({ status, name, result: expected });
    return result.state;
  };

  test.prop([
    fc.constantFrom(...statuses),
    fc.array(fc.constantFrom(...events), { minLength: 1, maxLength: 30 }),
  ])("出来事の列を順に与えたときの状態と外で起こすことが表と一致する", (start, sequence) => {
    let status: Status = start;
    let state = stateFor(status);
    for (const name of sequence) {
      state = check(status, name, state);
      status = table[status][name].next;
      if (status === "editing" || status === "failed" || status === "conflict") {
        state = { ...state, values: { ...state.values, title: "書きかけ" } };
      }
    }
  });

  it("表のすべての組をモデルベースのテストが通る", () => {
    for (const status of statuses) {
      for (const name of events) {
        check(status, name, stateFor(status));
      }
    }
    expect(covered.size).toBe(statuses.length * events.length);
    for (const status of statuses)
      for (const name of events) expect(covered.has(`${status}:${name}`)).toBe(true);
  });

  it("新しいタスクの保存が成功すると作ったタスクの詳細を開く", () => {
    const result = editorTransition(
      stateFor("saving"),
      { type: "responseOk", task: createdTask, isNew: true },
      TZ,
    );
    expect(result).toEqual({
      state: {
        status: "display",
        values: taskValues(createdTask),
        saved: taskValues(createdTask),
        savedTask: createdTask,
        message: null,
        validation: null,
      },
      effect: { type: "navigate", url: "/schedule/created" },
    });
  });

  it("送る項目が無ければ保存中に移らず表示に戻る", () => {
    const base = editorOpen(savedTask, defaults, TZ);
    const editing: EditorState = {
      ...base,
      status: "editing",
      values: { ...base.values, title: "別の題名" },
    };
    const result = editorTransition(
      editing,
      { type: "submit", validation: null, build: () => null },
      TZ,
    );
    expect(result).toEqual({
      state: { ...editing, status: "display", values: base.saved, message: null, validation: null },
      effect: { type: "none" },
    });
  });

  it("題名や指示の末尾の空白だけを足した値は保存済みと同じとみなす", () => {
    const base = editorOpen(savedTask, defaults, TZ);
    expect(
      sameEditorValues(
        {
          ...base.values,
          title: `${base.values.title} `,
          prompt: `${base.values.prompt}  `,
        },
        base.values,
      ),
    ).toBe(true);
  });

  it("欄の値を変えると保存済みと同じなら表示へ、違えば編集中へ移り、失敗の文を消す", () => {
    const base = editorOpen(savedTask, defaults, TZ);
    const editing = editorValuesChanged(base, { ...base.values, title: "書きかけ" }, "理由");
    expect(editing.status).toBe("editing");
    expect(editing.validation).toBe("理由");
    const failed = { ...editing, status: "failed" as const, message: "失敗" };
    const changed = editorValuesChanged(failed, { ...base.values, title: "別" }, null);
    expect(changed.status).toBe("editing");
    expect(changed.message).toBeNull();
    const back = editorValuesChanged(changed, base.values, "理由");
    expect(back.status).toBe("display");
    expect(back.validation).toBeNull();
  });

  it("URL のクエリからタブと新しいタスクのプロジェクトを読む", () => {
    expect(scheduleTabFromQuery(undefined)).toBe("rules");
    expect(scheduleTabFromQuery("tab=records")).toBe("records");
    expect(scheduleNewInitialProject("project=p1")).toBe("p1");
    expect(scheduleNewInitialProject(undefined)).toBeUndefined();
  });
});

describe("エージェント・API プロバイダー・モデルの欄", () => {
  const project = (overrides: Record<string, unknown> = {}) => ({
    id: "p",
    name: "shop-api",
    resolvedAgent: "claude" as const,
    resolvedApiProvider: "default" as const,
    resolvedModel: null,
    ...overrides,
  });
  const newOnceTarget = {
    kind: "new_once" as const,
    conversationId: null,
    projectId: "p",
    projectName: "shop-api",
    conversationTitle: null,
    conversationExists: false,
    conversationEnded: false,
    projectRemoved: false,
  };
  const modelCandidates = async (agent: Agent, apiProvider?: ApiProvider): Promise<AgentModels> => {
    if (agent === "codex")
      return modelsResponse({
        models: [
          { id: "gpt-5-codex", displayName: "gpt-5-codex", isDefault: true, apiProvider: null },
        ],
        apiProviders: [],
      });
    if (apiProvider === "ollama-cloud")
      return modelsResponse({
        models: [
          {
            id: ollamaDefaultModel,
            displayName: ollamaDefaultModelLabel,
            isDefault: true,
            apiProvider: "ollama-cloud",
          },
          {
            id: "qwen3:235b",
            displayName: "qwen3:235b",
            isDefault: false,
            apiProvider: "ollama-cloud",
          },
        ],
      });
    if (apiProvider === "fireworks")
      return modelsResponse({
        models: [
          {
            id: fireworksDefaultModel,
            displayName: fireworksDefaultModelLabel,
            isDefault: true,
            apiProvider: "fireworks",
          },
        ],
      });
    return modelsResponse({ models: [...claudeModelList] });
  };
  const renderNew = (apiOverrides: Partial<ScheduleApi> = {}) => {
    const api = apiMock({ projects: vi.fn(async () => [project()]), ...apiOverrides });
    renderSwrNew(api);
    return api;
  };
  const renderSwrNew = (api: ScheduleApi) =>
    renderSwr(<ScheduleNewPage controller={controller()} api={api} now={() => NOW} />);
  const renderDetailWith = (task: ScheduleTaskView, apiOverrides: Partial<ScheduleApi> = {}) => {
    const api = apiMock({ get: vi.fn(async () => task), ...apiOverrides });
    renderSwr(
      <ScheduleDetailPage
        controller={controller()}
        api={api}
        taskId={task.id}
        tab="rules"
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
    );
    return api;
  };

  it("新しい会話の配達先ではエージェントと API プロバイダーとモデルの欄を Tab で移り、選択肢を選べる", async () => {
    const user = userEvent.setup();
    renderNew({ models: vi.fn(modelCandidates) });
    const title = await screen.findByLabelText("定期タスクの名前");
    title.focus();
    await user.tab();
    expect(screen.getByLabelText("指示")).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText("配達先")).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText("プロジェクト")).toHaveFocus();
    await user.tab();
    expect(screen.getByLabelText("エージェント")).toHaveFocus();
    expect(screen.getByLabelText("エージェント").tagName).toBe("SELECT");
    await user.selectOptions(screen.getByLabelText("エージェント"), "claude");
    await waitFor(() => expect(screen.getByRole("option", { name: "sonnet" })).toBeInTheDocument());
    await user.tab();
    expect(screen.getByLabelText("API プロバイダー")).toHaveFocus();
    expect(screen.getByLabelText("API プロバイダー").tagName).toBe("SELECT");
    await user.selectOptions(screen.getByLabelText("API プロバイダー"), "default");
    await user.tab();
    expect(screen.getByLabelText("モデル")).toHaveFocus();
    expect(screen.getByLabelText("モデル").tagName).toBe("SELECT");
    await user.selectOptions(screen.getByLabelText("モデル"), "sonnet");
    expect(screen.getByLabelText("モデル")).toHaveValue("sonnet");
  });

  it("作成・詳細画面の配達先の選択肢は 2 つだけで、会話の欄が無く、まだ会話を作っていない状態を出す", async () => {
    renderDetailWith(taskView({ target: newOnceTarget }));
    await screen.findByLabelText("定期タスクの名前");
    expect(
      Array.from(screen.getByLabelText("配達先").querySelectorAll("option")).map(
        (option) => option.textContent,
      ),
    ).toEqual(["最初の実行で会話を作り、使い回す", "実行のたびに新しい会話を作る"]);
    expect(screen.queryByLabelText("会話")).not.toBeInTheDocument();
    expect(screen.getByText("まだ会話を作っていません")).toBeInTheDocument();
    cleanup();
    renderNew();
    await screen.findByLabelText("エージェント");
    expect(
      Array.from(screen.getByLabelText("配達先").querySelectorAll("option")).map(
        (option) => option.textContent,
      ),
    ).toEqual(["最初の実行で会話を作り、使い回す", "実行のたびに新しい会話を作る"]);
    expect(screen.queryByLabelText("会話")).not.toBeInTheDocument();
  });

  it("プロジェクトの設定に従うでプロジェクトの実効値を出し、Codex では API プロバイダーが OpenAI で選べない", async () => {
    renderNew({
      projects: vi.fn(async () => [
        project({ resolvedAgent: "codex", resolvedApiProvider: null, resolvedModel: null }),
      ]),
    });
    expect(
      await screen.findByText("プロジェクトの設定: Codex / OpenAI / Codex の既定"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("API プロバイダー")).toBeDisabled();
    expect(screen.getByLabelText("モデル")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("エージェント"), { target: { value: "codex" } });
    expect(screen.getByLabelText("API プロバイダー")).toBeDisabled();
    expect(screen.getByLabelText("API プロバイダー")).toHaveDisplayValue("OpenAI");
    expect(screen.getByLabelText("モデル")).toBeEnabled();
    cleanup();
    renderNew({
      projects: vi.fn(async () => [
        project({ resolvedApiProvider: "ollama-cloud", resolvedModel: "qwen3:235b" }),
      ]),
    });
    expect(
      await screen.findByText("プロジェクトの設定: Claude Code / Ollama Cloud / qwen3:235b"),
    ).toBeInTheDocument();
  });

  it("エージェントを Claude Code に変えるとプロジェクトの実効値の接続先を選び、使えなければデフォルトに選び直す", async () => {
    const models = vi.fn(async () =>
      modelsResponse({
        apiProviders: [
          { id: "default", available: true },
          { id: "ollama-cloud", available: false },
          { id: "fireworks", available: true },
        ],
        models: [
          {
            id: ollamaDefaultModel,
            displayName: ollamaDefaultModelLabel,
            isDefault: true,
            apiProvider: "ollama-cloud",
          },
        ],
      }),
    );
    renderNew({
      models,
      projects: vi.fn(async () => [
        project({ resolvedApiProvider: "ollama-cloud", resolvedModel: ollamaDefaultModel }),
      ]),
    });
    await screen.findByText(
      "プロジェクトの設定: Claude Code / Ollama Cloud / deepseek-v4.1-flash:1214",
    );
    fireEvent.change(screen.getByLabelText("エージェント"), { target: { value: "claude" } });
    await waitFor(() => expect(screen.getByLabelText("API プロバイダー")).toHaveValue("default"));
    expect(screen.getByLabelText("モデル")).toHaveValue("");
    cleanup();
    renderNew({
      models: vi.fn(async () => modelsResponse({ models: [...claudeModelList] })),
      projects: vi.fn(async () => [
        project({ resolvedApiProvider: "ollama-cloud", resolvedModel: ollamaDefaultModel }),
      ]),
    });
    await screen.findByText(
      "プロジェクトの設定: Claude Code / Ollama Cloud / deepseek-v4.1-flash:1214",
    );
    fireEvent.change(screen.getByLabelText("エージェント"), { target: { value: "claude" } });
    await waitFor(() =>
      expect(screen.getByLabelText("API プロバイダー")).toHaveValue("ollama-cloud"),
    );
    expect(screen.getByLabelText("モデル")).toHaveValue(ollamaDefaultModel);
    cleanup();
    renderNew({
      projects: vi.fn(async () => [
        project({ resolvedAgent: "codex", resolvedApiProvider: null, resolvedModel: null }),
      ]),
    });
    await screen.findByText("プロジェクトの設定: Codex / OpenAI / Codex の既定");
    fireEvent.change(screen.getByLabelText("エージェント"), { target: { value: "claude" } });
    await waitFor(() => expect(screen.getByLabelText("API プロバイダー")).toHaveValue("default"));
  });

  it("接続先の利用可否を確認しているあいだと確認に失敗したあいだは Ollama Cloud と Fireworks を選べない", async () => {
    let resolveModels: (value: AgentModels) => void = () => {};
    const pending = new Promise<AgentModels>((resolve) => {
      resolveModels = resolve;
    });
    renderNew({
      models: vi.fn(() => pending),
      projects: vi.fn(async () => [project({ resolvedApiProvider: "ollama-cloud" })]),
    });
    await screen.findByText(
      "プロジェクトの設定: Claude Code / Ollama Cloud / deepseek-v4.1-flash:1214 (既定)",
    );
    fireEvent.change(screen.getByLabelText("エージェント"), { target: { value: "claude" } });
    expect(screen.getByLabelText("API プロバイダー")).toHaveValue("ollama-cloud");
    expect(await screen.findByText("接続先の利用可否を確認しています…")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Ollama Cloud" })).toBeDisabled();
    expect(screen.getByRole("option", { name: "Fireworks" })).toBeDisabled();
    resolveModels(modelsResponse({ models: [...claudeModelList] }));
    await waitFor(() => expect(screen.getByRole("option", { name: "Ollama Cloud" })).toBeEnabled());
    cleanup();
    const models = vi
      .fn<ScheduleApi["models"]>()
      .mockRejectedValueOnce(new Error("確認に失敗"))
      .mockResolvedValue(modelsResponse({ models: [...claudeModelList] }));
    renderNew({ models });
    await screen.findByText("プロジェクトの設定: Claude Code / デフォルト / Claude Code の既定");
    fireEvent.change(screen.getByLabelText("エージェント"), { target: { value: "claude" } });
    expect(await screen.findByText("接続先の利用可否を確認できませんでした。")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Ollama Cloud" })).toBeDisabled();
    expect(screen.getByRole("option", { name: "Fireworks" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    await waitFor(() => expect(screen.getByRole("option", { name: "Ollama Cloud" })).toBeEnabled());
    expect(models).toHaveBeenCalledTimes(2);
  });

  it("キーの無い Ollama Cloud や Fireworks は選べず、欄の下に案内を出す", async () => {
    renderNew({
      models: vi.fn(async () =>
        modelsResponse({
          apiProviders: [
            { id: "default", available: true },
            { id: "ollama-cloud", available: false },
            { id: "fireworks", available: false },
          ],
        }),
      ),
    });
    await screen.findByLabelText("エージェント");
    fireEvent.change(screen.getByLabelText("エージェント"), { target: { value: "claude" } });
    expect(await screen.findByText(apiProviderKeyMissingMessage["ollama-cloud"])).toHaveAttribute(
      "role",
      "status",
    );
    expect(screen.getByText(apiProviderKeyMissingMessage.fireworks)).toHaveAttribute(
      "role",
      "status",
    );
    expect(screen.getByRole("option", { name: "Ollama Cloud" })).toBeDisabled();
    expect(screen.getByRole("option", { name: "Fireworks" })).toBeDisabled();
  });

  it("モデルの欄は接続先ごとの候補から選べ、選ばなければ接続先の既定になる", async () => {
    renderNew({ models: vi.fn(modelCandidates) });
    await screen.findByLabelText("エージェント");
    fireEvent.change(screen.getByLabelText("エージェント"), { target: { value: "claude" } });
    await waitFor(() => expect(screen.getByRole("option", { name: "opus" })).toBeInTheDocument());
    expect(screen.getByLabelText("モデル")).toHaveValue("");
    expect(screen.getByRole("option", { name: claudeDefaultModelLabel })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("API プロバイダー"), {
      target: { value: "ollama-cloud" },
    });
    expect(screen.getByLabelText("モデル")).toHaveValue(ollamaDefaultModel);
    await waitFor(() =>
      expect(screen.getByRole("option", { name: ollamaDefaultModelLabel })).toBeInTheDocument(),
    );
    expect(screen.getByRole("option", { name: "qwen3:235b" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("API プロバイダー"), {
      target: { value: "fireworks" },
    });
    expect(screen.getByLabelText("モデル")).toHaveValue(fireworksDefaultModel);
    expect(screen.getByRole("option", { name: fireworksDefaultModelLabel })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("エージェント"), { target: { value: "codex" } });
    await waitFor(() =>
      expect(screen.getByRole("option", { name: "gpt-5-codex" })).toBeInTheDocument(),
    );
    expect(screen.getByLabelText("モデル")).toHaveValue("");
    expect(screen.getByRole("option", { name: codexDefaultModelLabel })).toBeInTheDocument();
  });

  it("エージェントか API プロバイダーを変えるとモデルはその組の既定に戻る", async () => {
    renderNew({ models: vi.fn(modelCandidates) });
    await screen.findByLabelText("エージェント");
    fireEvent.change(screen.getByLabelText("エージェント"), { target: { value: "claude" } });
    await waitFor(() => expect(screen.getByRole("option", { name: "sonnet" })).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("モデル"), { target: { value: "sonnet" } });
    expect(screen.getByLabelText("モデル")).toHaveValue("sonnet");
    fireEvent.change(screen.getByLabelText("API プロバイダー"), {
      target: { value: "ollama-cloud" },
    });
    expect(screen.getByLabelText("モデル")).toHaveValue(ollamaDefaultModel);
    fireEvent.change(screen.getByLabelText("API プロバイダー"), { target: { value: "default" } });
    expect(screen.getByLabelText("モデル")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("モデル"), { target: { value: "haiku" } });
    fireEvent.change(screen.getByLabelText("エージェント"), { target: { value: "codex" } });
    expect(screen.getByLabelText("モデル")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("エージェント"), { target: { value: "claude" } });
    expect(screen.getByLabelText("モデル")).toHaveValue("");
  });

  it("プロジェクトを変えると従う設定の実効値の表示をそのプロジェクトの値に変え、選んだ組は変えない", async () => {
    renderNew({
      models: vi.fn(modelCandidates),
      projects: vi.fn(async () => [
        project(),
        project({
          id: "q",
          name: "notes-cli",
          resolvedAgent: "codex",
          resolvedApiProvider: null,
          resolvedModel: null,
        }),
      ]),
    });
    expect(
      await screen.findByText("プロジェクトの設定: Claude Code / デフォルト / Claude Code の既定"),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("プロジェクト"), { target: { value: "q" } });
    expect(
      await screen.findByText("プロジェクトの設定: Codex / OpenAI / Codex の既定"),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("エージェント"), { target: { value: "claude" } });
    await waitFor(() => expect(screen.getByRole("option", { name: "sonnet" })).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText("モデル"), { target: { value: "sonnet" } });
    fireEvent.change(screen.getByLabelText("プロジェクト"), { target: { value: "p" } });
    expect(screen.getByLabelText("エージェント")).toHaveValue("claude");
    expect(screen.getByLabelText("API プロバイダー")).toHaveValue("default");
    expect(screen.getByLabelText("モデル")).toHaveValue("sonnet");
  });

  it("配達先の種類を変えて保存すると、配達先だけを版付きで送り、組は変えない", async () => {
    const patch = vi.fn(async () => taskView({ revision: 4 }));
    renderDetailWith(
      taskView({
        target: newOnceTarget,
        agent: "claude",
        apiProvider: "default",
        model: "opus",
      }),
      { patch, models: vi.fn(modelCandidates) },
    );
    await screen.findByLabelText("モデル");
    expect(screen.getByLabelText("エージェント")).toHaveValue("claude");
    fireEvent.change(screen.getByLabelText("配達先"), { target: { value: "new" } });
    expect(screen.getByLabelText("エージェント")).toHaveValue("claude");
    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch).toHaveBeenCalledWith("t1", {
      expected_revision: 3,
      target: { kind: "new", projectId: "p" },
    });
  });

  it("最初の実行で会話を作って使い回すタスクで組を変えると次の配達で新しい会話を作る案内を出す", async () => {
    const task = taskView({
      target: {
        ...newOnceTarget,
        conversationId: "c1",
        conversationTitle: "デプロイの確認",
        conversationExists: true,
      },
      agent: "claude",
      apiProvider: "default",
      model: "opus",
    });
    renderDetailWith(task, { models: vi.fn(modelCandidates) });
    await screen.findByLabelText("モデル");
    await waitFor(() => expect(screen.getByRole("option", { name: "sonnet" })).toBeInTheDocument());
    const hint =
      "エージェントか API プロバイダーかモデルを変えると、次の配達で新しい会話を作ります。";
    expect(screen.queryByText(hint)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("モデル"), { target: { value: "sonnet" } });
    expect(screen.getByText(hint)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("モデル"), { target: { value: "opus" } });
    expect(screen.queryByText(hint)).not.toBeInTheDocument();
  });

  it("モデルの一覧を読めないときは接続先の既定と保存済みのモデルだけを選べ、Codex は理由を出す", async () => {
    const codexTask = taskView({
      target: newOnceTarget,
      agent: "codex",
      apiProvider: null,
      model: "gpt-5-codex",
    });
    const failing = vi.fn(async () => {
      throw new Error("モデルの一覧を取得できませんでした。");
    });
    renderDetailWith(codexTask, { models: failing });
    await screen.findByLabelText("モデル");
    expect(
      await screen.findByText(
        "Codex のモデルの一覧を読めませんでした: モデルの一覧を取得できませんでした。",
      ),
    ).toBeInTheDocument();
    const codexOptions = Array.from(screen.getByLabelText("モデル").querySelectorAll("option")).map(
      (option) => option.textContent,
    );
    expect(codexOptions).toEqual([codexDefaultModelLabel, "gpt-5-codex"]);
    expect(screen.getByLabelText("モデル")).toHaveValue("gpt-5-codex");
    cleanup();
    const ollamaTask = taskView({
      target: newOnceTarget,
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: "qwen3:235b",
    });
    const models = vi.fn(async (agent: Agent, apiProvider?: ApiProvider) => {
      if (apiProvider === "ollama-cloud") throw new Error("失敗");
      return modelCandidates(agent, apiProvider);
    });
    renderDetailWith(ollamaTask, { models });
    await screen.findByLabelText("モデル");
    await waitFor(() =>
      expect(screen.getByRole("option", { name: ollamaDefaultModelLabel })).toBeInTheDocument(),
    );
    const ollamaOptions = Array.from(
      screen.getByLabelText("モデル").querySelectorAll("option"),
    ).map((option) => option.textContent);
    expect(ollamaOptions).toEqual([ollamaDefaultModelLabel, "qwen3:235b"]);
    expect(screen.getByLabelText("モデル")).toHaveValue("qwen3:235b");
  });
});

describe("編集の欄の組の値と送る内容", () => {
  const newOnceTarget = {
    kind: "new_once" as const,
    conversationId: null,
    projectId: "p",
    projectName: "shop-api",
    conversationTitle: null,
    conversationExists: false,
    conversationEnded: false,
    projectRemoved: false,
  };

  it("タスクの組を欄の値に読み込み、モデルが空のクラウド接続先は既定のモデルを入れる", () => {
    const ollamaTask = taskView({
      target: newOnceTarget,
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: null,
    });
    expect(valuesFromTask(ollamaTask, TZ)).toMatchObject({
      agent: "claude",
      apiProvider: "ollama-cloud",
      model: ollamaDefaultModel,
    });
    const defaultTask = taskView({
      target: newOnceTarget,
      agent: "claude",
      apiProvider: "default",
      model: null,
    });
    expect(valuesFromTask(defaultTask, TZ)).toMatchObject({
      agent: "claude",
      apiProvider: "default",
      model: "",
    });
  });

  it("新しい会話のタスクで組を選ぶと 3 つとも送り、プロジェクトの設定に従うと送らない", () => {
    const base = {
      ...defaultNewValues({ projectId: "p", now: NOW, timeZone: TZ }),
      title: "題名",
      prompt: "指示",
      targetKind: "new_once" as const,
      projectId: "p",
    };
    const send = buildCreateSend(
      { ...base, agent: "claude", apiProvider: "fireworks", model: fireworksDefaultModel },
      TZ,
      NOW,
    );
    expect(send?.kind).toBe("create");
    expect(send?.body).toMatchObject({
      target: { kind: "new_once", projectId: "p" },
      agent: "claude",
      apiProvider: "fireworks",
      model: fireworksDefaultModel,
    });
    const follow = buildCreateSend(base, TZ, NOW);
    expect(follow?.kind).toBe("create");
    expect(follow?.body).not.toHaveProperty("agent");
    expect(follow?.body).not.toHaveProperty("apiProvider");
    expect(follow?.body).not.toHaveProperty("model");
  });

  it("組を変えると 3 つとも版付きで送る", () => {
    const task = taskView({
      target: newOnceTarget,
      agent: "claude",
      apiProvider: "default",
      model: "opus",
    });
    const saved = valuesFromTask(task, TZ);
    expect(buildUpdateSend({ ...saved, model: "sonnet" }, saved, task, TZ, NOW)).toEqual({
      kind: "update",
      body: { expected_revision: 3, agent: "claude", apiProvider: "default", model: "sonnet" },
    });
    expect(buildUpdateSend({ ...saved, title: "題名" }, saved, task, TZ, NOW)).toEqual({
      kind: "update",
      body: { expected_revision: 3, title: "題名" },
    });
  });
});

describe("PC の定期タスクの画面のキーの割り当て", () => {
  const listPage = async (
    options: { api?: ScheduleApi; controller?: ReturnType<typeof controller> } = {},
  ) => {
    const api = options.api ?? apiMock({ list: vi.fn(async () => [taskView()]) });
    const c = options.controller ?? controller();
    registerHome(c);
    renderWithLayout(
      <SchedulePage
        controller={c}
        api={api}
        store={createScheduleStore({ api })}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
      c,
    );
    await screen.findByRole("heading", { name: "定期タスク" });
    return {
      api,
      c,
      root: () => document.querySelector<HTMLElement>("[data-schedule-page]")!,
    };
  };
  const detailPage = async (
    options: {
      api?: ScheduleApi;
      controller?: ReturnType<typeof controller>;
      tab?: "rules" | "records";
    } = {},
  ) => {
    const task = taskView();
    const api = options.api ?? apiMock({ get: vi.fn(async () => task) });
    const c = options.controller ?? controller();
    registerHome(c);
    renderWithLayout(
      <ScheduleDetailPage
        controller={c}
        api={api}
        taskId={task.id}
        tab={options.tab ?? "rules"}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
      c,
    );
    await screen.findByRole("heading", { name: "デプロイの確認" });
    return {
      api,
      c,
      root: () => document.querySelector<HTMLElement>("[data-schedule-detail]")!,
    };
  };
  const newPage = async (
    options: { api?: ScheduleApi; controller?: ReturnType<typeof controller> } = {},
  ) => {
    const api = options.api ?? apiMock();
    const c = options.controller ?? controller();
    registerHome(c);
    renderWithLayout(<ScheduleNewPage controller={c} api={api} now={() => NOW} />, c);
    await screen.findByLabelText("定期タスクの名前");
    return {
      api,
      c,
      root: () => document.querySelector<HTMLElement>("[data-schedule-new]")!,
    };
  };
  const candidates = () => screen.queryByLabelText("続けて押せるキー");

  it("一覧の画面 (PC) で Space を押すと候補が出て、Space h で一覧が開き、Space m で左のツリーが開閉する", async () => {
    const { c, root } = await listPage();
    press(root(), "<Space>");
    expect(candidates()?.textContent).toContain("h 一覧");
    expect(candidates()?.textContent).toContain("m ツリーを開く・閉じる");
    press(root(), "m");
    expect(c.snapshot().treeOpen).toBe(false);
    press(root(), "<Space>");
    press(root(), "m");
    expect(c.snapshot().treeOpen).toBe(true);
    press(root(), "<Space>");
    press(root(), "h");
    expect(c.navigate).toHaveBeenCalledWith("/");
  });

  it("詳細・記録・新規の画面 (PC) でも Space を押すと候補が出て、Space のあとのキーがキーの割り当てとして働く", async () => {
    const detail = await detailPage();
    press(detail.root(), "<Space>");
    expect(candidates()?.textContent).toContain("m ツリーを開く・閉じる");
    press(detail.root(), "m");
    expect(detail.c.snapshot().treeOpen).toBe(false);
    press(detail.root(), "<Space>");
    press(detail.root(), "h");
    expect(detail.c.navigate).toHaveBeenCalledWith("/");
    cleanup();

    const records = await detailPage({ tab: "records" });
    press(records.root(), "<Space>");
    expect(candidates()?.textContent).toContain("m ツリーを開く・閉じる");
    press(records.root(), "m");
    expect(records.c.snapshot().treeOpen).toBe(false);
    cleanup();

    const created = await newPage();
    press(created.root(), "<Space>");
    expect(candidates()?.textContent).toContain("h 一覧");
    press(created.root(), "h");
    expect(created.c.navigate).toHaveBeenCalledWith("/");
    press(created.root(), "<Space>");
    press(created.root(), "m");
    expect(created.c.snapshot().treeOpen).toBe(false);
  });

  it("Space のあとに候補に無いキーか Esc を押すと、何もせずに候補が閉じ、ページのキーも働かない", async () => {
    const { c, root } = await listPage();
    press(root(), "<Space>");
    expect(candidates()).toBeTruthy();
    press(root(), "q");
    expect(candidates()).toBeNull();
    expect(c.snapshot().prefix).toBe("");
    expect(c.snapshot().treeOpen).toBe(true);
    expect(c.navigate).not.toHaveBeenCalled();
    press(root(), "<Space>");
    press(root(), "<Esc>");
    expect(candidates()).toBeNull();
    expect(c.snapshot().prefix).toBe("");
  });

  it("Ctrl+w のあとに h と l を押すとキーの割り当ての続きとして働き、割り当ての無いキーか Esc を押すと何もせずに続きを待つのをやめる", async () => {
    const { c, root } = await listPage();
    const move = vi.spyOn(c, "move");
    press(root(), "<C-w>");
    expect(c.snapshot().prefix).toBe("<C-w>");
    press(root(), "h");
    expect(move.mock.calls).toEqual([[-1]]);
    press(root(), "<C-w>");
    press(root(), "l");
    expect(move.mock.calls).toEqual([[-1], [1]]);
    expect(c.snapshot().prefix).toBe("");
    press(root(), "<C-w>");
    press(root(), "G");
    expect(move.mock.calls).toEqual([[-1], [1]]);
    expect(c.snapshot().prefix).toBe("");
    press(root(), "<C-w>");
    press(root(), "<Esc>");
    expect(move.mock.calls).toEqual([[-1], [1]]);
    expect(c.snapshot().prefix).toBe("");
  });

  it("Space のあとにマウスでページの要素を押すと、待っているキー列と候補を捨てる", async () => {
    const { c, root } = await listPage();
    press(root(), "<Space>");
    expect(candidates()).toBeTruthy();
    fireEvent.pointerDown(screen.getByRole("heading", { name: "定期タスク" }));
    expect(c.snapshot().prefix).toBe("");
    expect(c.snapshot().prefixChoices).toEqual([]);
    expect(candidates()).toBeNull();
  });

  it("ボタンは Enter で押せ、Space はプレフィックスとして候補を開く。プレフィックスを Space 以外にして Space で始まる固定の割り当ても無ければ Space でボタンを押せる", async () => {
    const user = userEvent.setup();
    const { c } = await listPage();
    const button = screen.getByRole("button", { name: "新しい定期タスク" });
    button.focus();
    await user.keyboard("{Enter}");
    expect(c.navigate).toHaveBeenCalledWith("/schedule/new");
    button.focus();
    await user.keyboard(" ");
    expect(c.navigate).toHaveBeenCalledTimes(1);
    expect(candidates()).toBeTruthy();
    expect(c.snapshot().prefix).toBe("<Space>");
    cleanup();

    const second = await listPage({
      controller: controller({ keymap: { version: 1, leader: ",", entries: [] } }),
    });
    const other = screen.getByRole("button", { name: "新しい定期タスク" });
    other.focus();
    await user.keyboard(" ");
    expect(second.c.navigate).toHaveBeenCalledWith("/schedule/new");
    expect(candidates()).toBeNull();
    expect(second.c.snapshot().prefix).toBe("");
  });

  it("一覧の確認を出しているあいだは y / n と確認のボタンの操作だけを使い、Space を押しても候補を開かず、キーの割り当ての動作を呼ばない", async () => {
    const clearEnded = vi.fn(async () => ({ deleted: 1 }));
    const api = apiMock({
      list: vi.fn(async () => [
        taskView({ id: "ended", title: "終わったタスク", status: "ended", nextRunAt: null }),
      ]),
      clearEnded,
    });
    const { c } = await listPage({ api });
    fireEvent.change(screen.getByLabelText("状態"), { target: { value: "all" } });
    await screen.findByText("終わったタスク");
    fireEvent.click(screen.getByRole("button", { name: "終了したタスクを消す" }));
    const no = screen.getByRole("button", { name: "いいえ (n)" });
    no.focus();
    fireEvent.keyDown(no, { key: " " });
    expect(candidates()).toBeNull();
    expect(c.snapshot().prefix).toBe("");
    fireEvent.keyDown(no, { key: "m" });
    expect(c.snapshot().treeOpen).toBe(true);
    fireEvent.keyDown(no, { key: "Escape" });
    expect(screen.getByRole("button", { name: "はい (y)" })).toBeInTheDocument();
    expect(clearEnded).not.toHaveBeenCalled();
    fireEvent.keyDown(no, { key: "y" });
    await waitFor(() => expect(clearEnded).toHaveBeenCalledTimes(1));
  });

  it("詳細の削除の確認を出しているあいだは、Space を押しても候補を開かず、Esc で閉じない", async () => {
    const remove = vi.fn(async (id: string) => ({ id, deleted: true as const }));
    const { c, root } = await detailPage({ api: apiMock({ remove }) });
    fireEvent.click(screen.getByRole("button", { name: "削除する" }));
    const no = screen.getByRole("button", { name: "いいえ (n)" });
    no.focus();
    fireEvent.keyDown(no, { key: " " });
    expect(candidates()).toBeNull();
    expect(c.snapshot().prefix).toBe("");
    fireEvent.keyDown(no, { key: "m" });
    expect(c.snapshot().treeOpen).toBe(true);
    fireEvent.keyDown(root(), { key: "Escape" });
    expect(screen.getByRole("button", { name: "はい (y)" })).toBeInTheDocument();
    fireEvent.keyDown(no, { key: "y" });
    await waitFor(() => expect(remove).toHaveBeenCalledWith("t1", 3));
  });

  it("詳細の入力欄では Space や Enter が欄の操作になり、候補を開かない", async () => {
    const user = userEvent.setup();
    const patch = vi.fn(async () => taskView());
    const { c, root } = await detailPage({ api: apiMock({ patch }) });
    const title = screen.getByLabelText("定期タスクの名前");
    title.focus();
    await user.type(title, " :j");
    expect(title).toHaveValue("デプロイの確認 :j");
    expect(c.snapshot().prefix).toBe("");
    expect(candidates()).toBeNull();
    await user.keyboard("{Enter}");
    expect(patch).not.toHaveBeenCalled();
    const prompt = screen.getByLabelText("指示");
    prompt.focus();
    await user.type(prompt, " :j");
    expect(prompt).toHaveValue("デプロイの状態を確認してください。 :j");
    expect(candidates()).toBeNull();
    expect(c.snapshot().prefix).toBe("");
    fireEvent.keyDown(root(), { key: "Enter" });
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  });

  it("新規の入力欄では Space や Enter が欄の操作になり、欄の外で Enter を押すと作成する", async () => {
    const user = userEvent.setup();
    const create = vi.fn(async () => taskView({ id: "created" }));
    const { c, root } = await newPage({ api: apiMock({ create }) });
    const title = screen.getByLabelText("定期タスクの名前");
    title.focus();
    await user.type(title, "新しいタスク");
    await user.keyboard("{Enter}");
    expect(create).not.toHaveBeenCalled();
    const prompt = screen.getByLabelText("指示");
    prompt.focus();
    await user.type(prompt, "指示 :j");
    expect(prompt).toHaveValue("指示 :j");
    expect(candidates()).toBeNull();
    expect(c.snapshot().prefix).toBe("");
    fireEvent.keyDown(root(), { key: "Enter" });
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(c.navigate).toHaveBeenCalledWith("/schedule/created"));
  });

  it("Space を押したときの候補に、会話を開いていないと使えない動作と会話かプロジェクトを開いていないと使えない動作は出ない", async () => {
    const { c, root } = await listPage();
    const runs = {
      "stock.list": vi.fn(),
      "thread.list": vi.fn(),
      "stock.send.all": vi.fn(),
      "subagent.list": vi.fn(),
      "command.list": vi.fn(),
      "files.tree": vi.fn(),
      "files.grep": vi.fn(),
    };
    act(() => {
      for (const [name, run] of Object.entries(runs)) {
        c.actions.register({
          name,
          label: name,
          group: "そのほか",
          where: "テスト",
          ...(name.startsWith("files.")
            ? { requiresConversationOrProject: true }
            : { requiresConversation: true }),
          run,
        });
      }
    });
    press(root(), "<Space>");
    const text = candidates()?.textContent ?? "";
    expect(text).not.toContain("stock.list");
    expect(text).not.toContain("thread.list");
    expect(text).not.toContain("stock.send.all");
    expect(text).not.toContain("subagent.list");
    expect(text).not.toContain("command.list");
    expect(text).not.toContain("files.tree");
    expect(text).not.toContain("files.grep");
    for (const key of ["l", "r", "a", "j", "e", "/"]) {
      press(root(), "<Space>");
      press(root(), key);
    }
    expect(Object.values(runs).every((run) => run.mock.calls.length === 0)).toBe(true);
  });
});

describe("定期タスクの指示の欄と会話の並び (PC)", () => {
  function mockMainWidth(widthPx: number) {
    const original = Reflect.get(Element.prototype, "getBoundingClientRect") as (
      this: Element,
    ) => DOMRect;
    return vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (
        this.hasAttribute("data-main-window") ||
        this.hasAttribute("data-schedule-detail") ||
        this.hasAttribute("data-schedule-new")
      )
        return new DOMRect(0, 0, widthPx, 800);
      return original.call(this);
    });
  }
  function stubSession(id = "edit-chat", title = "デプロイの確認 の編集", projectId = "p") {
    const snapshot = { data: { conversation: { title, projectId, runState: "idle" } } };
    const working = {
      outputTokens: 0,
      decode: null,
      decodeReceivedAt: 0,
      heldRate: 0,
      online: true,
      runnerConnected: true,
    };
    return {
      id,
      snapshot: () => snapshot,
      subscribe: () => () => {},
      subscribeWorking: () => () => {},
      workingSnapshot: () => working,
      connect: () => () => {},
      bind: () => {},
      bodyLines: () => [],
      eventRecords: () => [],
      receivedThrough: () => 0,
      clock: { now: () => 0, schedule: () => () => {} },
    } as unknown as ConversationSession;
  }
  const conversationServices = (session = stubSession()) => ({
    load: vi.fn(async () => session),
    subscribe: vi.fn(() => () => {}),
  });

  it("（US-103）指示の欄は画面の幅いっぱいに広がり、入力に合わせて伸び、見出しの右に 8,000 文字までの文字数を出す", async () => {
    const task = taskView({ prompt: "デプロイの状態を確認してください。" });
    const api = apiMock({ get: vi.fn(async () => task) });
    renderSwr(
      <ScheduleDetailPage
        controller={controller()}
        api={api}
        taskId={task.id}
        tab="rules"
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
    );
    const prompt = (await screen.findByLabelText("指示")) as HTMLTextAreaElement;
    expect(prompt.className).toContain("w-full");
    expect(prompt.className).toContain("field-sizing-content");
    expect(prompt.className).toContain("min-h-[9rem]");
    expect(prompt.className).toContain("max-h-[60vh]");
    expect(prompt.className).toContain("overflow-y-auto");
    expect(prompt.className).toContain("resize-none");
    expect(prompt.className).toContain("text-[14px]");
    expect(prompt.className).toContain("leading-[1.7]");
    expect(prompt.className).not.toContain("min-h-[10rem]");
    expect(prompt.className).not.toContain("max-h-[50vh]");
    expect(prompt.className).not.toContain("text-[16px]");
    const initial = `${Array.from(task.prompt).length.toLocaleString("en-US")} / 8,000`;
    expect(screen.getByText(initial)).toBeInTheDocument();
    fireEvent.change(prompt, { target: { value: "あ😀" } });
    expect(screen.getByText("2 / 8,000")).toBeInTheDocument();
    fireEvent.change(prompt, { target: { value: "あ".repeat(8000) } });
    expect(screen.getByText("8,000 / 8,000")).toBeInTheDocument();
    cleanup();
    renderSwr(<ScheduleNewPage controller={controller()} api={apiMock()} now={() => NOW} />);
    const created = (await screen.findByLabelText("指示")) as HTMLTextAreaElement;
    expect(created.className).toContain("field-sizing-content");
    expect(created.className).toContain("min-h-[9rem]");
    expect(created.className).toContain("max-h-[60vh]");
    expect(created.className).toContain("text-[14px]");
    expect(created.className).toContain("leading-[1.7]");
    expect(screen.getByText("0 / 8,000")).toBeInTheDocument();
  });

  it("（US-103）PC の主のウィンドウが 56rem 以上のときは左に会話、右に設定の欄が並び、会話が無ければ「会話を始める」を出す", async () => {
    mockMainWidth(1200);
    const task = taskView({ editConversationId: null });
    const api = apiMock({
      get: vi.fn(async () => task),
      editConversation: vi.fn(async () => ({ conversationId: "edit-chat", created: true })),
    });
    const c = controller();
    registerHome(c);
    const services = conversationServices();
    renderWithLayout(
      <ScheduleDetailPage
        controller={c}
        api={api}
        taskId={task.id}
        tab="rules"
        conversation={services}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
      c,
    );
    expect(
      await screen.findByText(
        "まだ会話はありません。会話を始めると、AI と話してこのタスクを直せます。",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "会話を始める" })).toBeInTheDocument();
    expect(screen.getByLabelText("定期タスクの名前")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "AI と編集する" })).not.toBeInTheDocument();
    const left = document.querySelector<HTMLElement>("[data-schedule-conversation]")!;
    const settings = screen.getByLabelText("定期タスクの名前");
    expect(left.contains(settings)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "会話を始める" }));
    await waitFor(() => expect(api.editConversation).toHaveBeenCalledWith("t1"));
    await waitFor(() => expect(services.load).toHaveBeenCalledWith("edit-chat"));
    expect(await screen.findByRole("button", { name: "会話の画面で開く" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "会話を始める" })).not.toBeInTheDocument();
  });

  it("（US-103）広い画面で編集の会話があるときは本文にフォーカスを置き、Tab で設定の欄と会話の本文を行き来でき、会話の窓で Space のプレフィックスが働く", async () => {
    mockMainWidth(1200);
    const task = taskView({ editConversationId: "edit-chat" });
    const api = apiMock({ get: vi.fn(async () => task) });
    const c = controller();
    registerHome(c);
    const services = conversationServices();
    renderWithLayout(
      <ScheduleDetailPage
        controller={c}
        api={api}
        taskId={task.id}
        tab="rules"
        conversation={services}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
      c,
    );
    expect(await screen.findByRole("button", { name: "会話の画面で開く" })).toBeInTheDocument();
    const body = document.querySelector<HTMLElement>("[data-schedule-conversation] .cm-content")!;
    await waitFor(() => expect(document.activeElement).toBe(body));
    const title = screen.getByLabelText("定期タスクの名前");
    fireEvent.keyDown(body, { key: "Tab" });
    expect(document.activeElement).toBe(title);
    const deleteButton = screen.getByRole("button", { name: "削除する" });
    deleteButton.focus();
    fireEvent.keyDown(deleteButton, { key: "Tab" });
    expect(document.activeElement).toBe(body);
    await waitFor(() => expect(c.snapshot().active).toBe("schedule-conversation"));
    const before = c.snapshot().treeOpen;
    act(() => {
      fireEvent.keyDown(body, { key: " " });
    });
    expect(c.snapshot().prefix).toBe("<Space>");
    expect(document.querySelector('[aria-label="続けて押せるキー"]')).toBeTruthy();
    act(() => {
      fireEvent.keyDown(body, { key: "m" });
    });
    expect(c.snapshot().treeOpen).toBe(!before);
    expect(c.snapshot().prefix).toBe("");
  });

  it("（US-103）56rem より狭い画面では設定の欄だけを出し、「AI と編集する」で会話を開き、無ければ作ってから開く", async () => {
    const task = taskView({ editConversationId: null });
    const api = apiMock({
      get: vi.fn(async () => task),
      editConversation: vi.fn(async () => ({ conversationId: "edit-chat", created: true })),
    });
    const c = controller();
    registerHome(c);
    renderWithLayout(
      <ScheduleDetailPage
        controller={c}
        api={api}
        taskId={task.id}
        tab="rules"
        conversation={conversationServices()}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
      c,
    );
    const title = await screen.findByLabelText("定期タスクの名前");
    expect(document.querySelector("[data-schedule-conversation]")).toBeNull();
    expect(
      screen.queryByText("まだ会話はありません。会話を始めると、AI と話してこのタスクを直せます。"),
    ).not.toBeInTheDocument();
    expect(title).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "AI と編集する" });
    expect(button).toBeInTheDocument();
    fireEvent.click(button);
    await waitFor(() => expect(api.editConversation).toHaveBeenCalledWith("t1"));
    await waitFor(() => expect(c.navigate).toHaveBeenCalledWith("/conversations/edit-chat"));
  });

  it("（US-103）狭い画面で編集の会話があるときは作らずに会話の画面を開き、作れないときは理由を出す", async () => {
    const task = taskView({ editConversationId: "edit-chat" });
    const editConversation = vi.fn(async () => ({ conversationId: "new-chat", created: true }));
    const api = apiMock({ get: vi.fn(async () => task), editConversation });
    const c = controller();
    registerHome(c);
    renderWithLayout(
      <ScheduleDetailPage
        controller={c}
        api={api}
        taskId={task.id}
        tab="rules"
        conversation={conversationServices()}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
      c,
    );
    const button = await screen.findByRole("button", { name: "AI と編集する" });
    fireEvent.click(button);
    expect(editConversation).not.toHaveBeenCalled();
    expect(c.navigate).toHaveBeenCalledWith("/conversations/edit-chat");
    cleanup();

    const failing = apiMock({
      get: vi.fn(async () => taskView({ editConversationId: null })),
      editConversation: vi.fn(async () => {
        throw new ScheduleApiError(
          409,
          "conflict",
          "配達先のプロジェクトの登録が解除されています。",
          { reason: "target_unavailable" },
        );
      }),
    });
    const second = controller();
    registerHome(second);
    renderWithLayout(
      <ScheduleDetailPage
        controller={second}
        api={failing}
        taskId="t1"
        tab="rules"
        conversation={conversationServices()}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
      second,
    );
    fireEvent.click(await screen.findByRole("button", { name: "AI と編集する" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "配達先のプロジェクトの登録が解除されています。",
    );
    expect(screen.getByLabelText("定期タスクの名前")).toHaveValue("デプロイの確認");
  });

  it("（US-103）新規作成の画面を広い画面で開くと左に会話、右に作成の欄が並び、「会話を始める」で会話を作って URL を置き換える", async () => {
    mockMainWidth(1200);
    const api = apiMock({ projects: vi.fn(async () => [{ id: "p", name: "shop-api" }]) });
    const c = controller();
    registerHome(c);
    const replaceViewUrl = vi.spyOn(c, "replaceViewUrl");
    const startConversation = vi.fn(async () => "new-chat");
    const services = conversationServices(stubSession("new-chat", "新しい会話", "p"));
    renderWithLayout(
      <ScheduleNewPage
        controller={c}
        api={api}
        chatId={null}
        conversationServices={services}
        startConversation={startConversation}
        subscribeChanges={vi.fn(() => () => {})}
        scheduleTaskForConversation={vi.fn(async () => null)}
        now={() => NOW}
      />,
      c,
    );
    expect(await screen.findByRole("button", { name: "会話を始める" })).toBeInTheDocument();
    expect(screen.getByLabelText("定期タスクの名前")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "AI と話して作る" })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("定期タスクの名前"), {
      target: { value: "作成中のタスク" },
    });
    fireEvent.click(screen.getByRole("button", { name: "会話を始める" }));
    await waitFor(() => expect(startConversation).toHaveBeenCalledWith("p"));
    expect(replaceViewUrl).toHaveBeenCalledWith("/schedule/new?chat=new-chat");
    await waitFor(() => expect(services.load).toHaveBeenCalledWith?.("new-chat"));
    expect(screen.getByLabelText("プロジェクト")).toBeDisabled();
    expect(screen.getByText("会話を始めたプロジェクトのままです")).toBeInTheDocument();
    expect(screen.getByLabelText("定期タスクの名前")).toHaveValue("作成中のタスク");
    expect(api.create).not.toHaveBeenCalled();
  });

  it("（US-103）新規作成の画面で会話を始めたあとに作成すると、その会話を edit_conversation_id にして作成する", async () => {
    mockMainWidth(1200);
    const create = vi.fn(async () => taskView({ id: "created" }));
    const api = apiMock({
      projects: vi.fn(async () => [{ id: "p", name: "shop-api" }]),
      create,
    });
    const c = controller();
    registerHome(c);
    const services = conversationServices(stubSession("chat-1", "新しい会話", "p"));
    renderWithLayout(
      <ScheduleNewPage
        controller={c}
        api={api}
        chatId="chat-1"
        conversationServices={services}
        startConversation={vi.fn(async () => "chat-1")}
        subscribeChanges={vi.fn(() => () => {})}
        scheduleTaskForConversation={vi.fn(async () => null)}
        now={() => NOW}
      />,
      c,
    );
    const title = await screen.findByLabelText("定期タスクの名前");
    await waitFor(() => expect(screen.getByLabelText("プロジェクト")).toHaveValue("p"));
    expect(screen.getByLabelText("プロジェクト")).toBeDisabled();
    expect(screen.getByText("会話を始めたプロジェクトのままです")).toBeInTheDocument();
    fireEvent.change(title, { target: { value: "会話から作るタスク" } });
    fireEvent.change(screen.getByLabelText("指示"), { target: { value: "確認してください。" } });
    fireEvent.click(screen.getByRole("button", { name: "作成する" }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "会話から作るタスク",
          prompt: "確認してください。",
          edit_conversation_id: "chat-1",
          target: { kind: "new_once", projectId: "p" },
        }),
      ),
    );
  });

  it("（US-103）新規作成の画面で会話の AI がタスクを作ると、配信を受けて作ったタスクの詳細を開く", async () => {
    mockMainWidth(1200);
    const api = apiMock({ projects: vi.fn(async () => [{ id: "p", name: "shop-api" }]) });
    const c = controller();
    registerHome(c);
    const subscribeChanges = vi.fn(
      (_topic: string, _listener: (m?: ServerMessage) => void) => () => {},
    );
    const scheduleTaskForConversation = vi.fn(async () => taskView({ id: "created-by-ai" }));
    renderWithLayout(
      <ScheduleNewPage
        controller={c}
        api={api}
        chatId="chat-1"
        conversationServices={conversationServices(stubSession("chat-1", "新しい会話", "p"))}
        startConversation={vi.fn(async () => "chat-1")}
        subscribeChanges={subscribeChanges}
        scheduleTaskForConversation={scheduleTaskForConversation}
        now={() => NOW}
      />,
      c,
    );
    await screen.findByLabelText("定期タスクの名前");
    const listener = subscribeChanges.mock.calls.find(([topic]) => topic === "app")?.[1];
    expect(listener).toBeDefined();
    act(() =>
      listener!({
        topic: "app",
        seq: 1,
        type: "schedule_changed",
        payload: {},
      } as ServerMessage),
    );
    await waitFor(() => expect(scheduleTaskForConversation).toHaveBeenCalledWith("chat-1"));
    await waitFor(() => expect(c.navigate).toHaveBeenCalledWith("/schedule/created-by-ai"));
  });

  it("（US-103）狭い画面の新規作成では「AI と話して作る」で会話を作って会話の画面に置き換え、作れないときは理由を出す", async () => {
    const api = apiMock({ projects: vi.fn(async () => [{ id: "p", name: "shop-api" }]) });
    const c = controller();
    registerHome(c);
    const replace = vi.spyOn(c, "replace");
    const startConversation = vi.fn(async () => "new-chat");
    renderWithLayout(
      <ScheduleNewPage
        controller={c}
        api={api}
        chatId={null}
        conversationServices={conversationServices()}
        startConversation={startConversation}
        subscribeChanges={vi.fn(() => () => {})}
        scheduleTaskForConversation={vi.fn(async () => null)}
        now={() => NOW}
      />,
      c,
    );
    const button = await screen.findByRole("button", { name: "AI と話して作る" });
    expect(screen.queryByRole("button", { name: "会話を始める" })).not.toBeInTheDocument();
    fireEvent.click(button);
    await waitFor(() => expect(startConversation).toHaveBeenCalledWith("p"));
    expect(replace).toHaveBeenCalledWith("/conversations/new-chat?schedule_new=1");
    cleanup();

    const failing = controller();
    registerHome(failing);
    renderWithLayout(
      <ScheduleNewPage
        controller={failing}
        api={api}
        chatId={null}
        conversationServices={conversationServices()}
        startConversation={vi.fn(async () => {
          throw new Error("会話を始められませんでした。");
        })}
        subscribeChanges={vi.fn(() => () => {})}
        scheduleTaskForConversation={vi.fn(async () => null)}
        now={() => NOW}
      />,
      failing,
    );
    fireEvent.click(await screen.findByRole("button", { name: "AI と話して作る" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("会話を始められませんでした。");
    expect(screen.getByLabelText("定期タスクの名前")).toBeInTheDocument();
  });

  it("（US-103）広い画面の会話の欄では、通常の会話の画面と同じキーで入力欄を開き、Normal の Enter で送り、Esc で本文に戻る", async () => {
    mockMainWidth(1200);
    const task = taskView({ editConversationId: "edit-chat" });
    const api = apiMock({ get: vi.fn(async () => task) });
    const conversationApi = fakeConversationApi({
      get: async () => ({
        ...structuredClone(editConversationSnapshot),
        conversation: { ...editConversationSnapshot.conversation, lastSeq: 1 },
      }),
      events: async () => ({ events: [editConversationMessage], lastSeq: 1, hasMore: false }),
    });
    const c = controller();
    registerHome(c);
    const session = createEditConversationSession("edit-chat", conversationApi, c);
    const services = {
      load: vi.fn(async () => {
        await session.load();
        return session;
      }),
      subscribe: vi.fn(() => () => {}),
    };
    renderWithLayout(
      <ScheduleDetailPage
        controller={c}
        api={api}
        taskId={task.id}
        tab="rules"
        conversation={services}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
      c,
    );
    await screen.findByRole("button", { name: "会話の画面で開く" });
    const body = document.querySelector<HTMLElement>("[data-schedule-conversation] .cm-content")!;
    await waitFor(() => expect(document.activeElement).toBe(body));
    const view = EditorView.findFromDOM(body)!;
    act(() => {
      fireEvent.keyDown(view.contentDOM, { key: "i" });
    });
    const conversation = document.querySelector<HTMLElement>("[data-schedule-conversation]")!;
    const prompt = await within(conversation).findByRole("textbox", { name: "指示" });
    expect(c.snapshot().active).toBe("prompt");
    expect(c.snapshot().mode).toBe("INSERT");
    expect(document.activeElement).toBe(prompt);
    const promptView = EditorView.findFromDOM(prompt)!;
    act(() => {
      promptView.dispatch({
        changes: { from: 0, insert: "指示を短くして" },
        selection: { anchor: "指示を短くして".length },
      });
    });
    act(() => {
      fireEvent.keyDown(promptView.contentDOM, { key: "Escape" });
    });
    act(() => {
      fireEvent.keyDown(promptView.contentDOM, { key: "Enter" });
    });
    await waitFor(() =>
      expect(conversationApi.send).toHaveBeenCalledWith(
        "edit-chat",
        expect.objectContaining({ text: "指示を短くして" }),
      ),
    );
    await waitFor(() => expect(c.snapshot().active).toBe("schedule-conversation"));
    expect(document.activeElement).toBe(body);
  });

  it("（US-103）編集の会話の AI が失敗しても、通常の会話の失敗の表示が出て設定の欄は使えるままである", async () => {
    mockMainWidth(1200);
    const task = taskView({ editConversationId: "edit-chat" });
    const api = apiMock({ get: vi.fn(async () => task) });
    const stopped: Event = {
      seq: 1,
      createdAt: 0,
      type: "stopped",
      payload: {
        reason: "error",
        detail: "作業に失敗しました",
        resets_at: null,
        question_cancelled: false,
      },
    } as unknown as Event;
    const conversationApi = fakeConversationApi({
      get: async () => ({
        ...structuredClone(editConversationSnapshot),
        conversation: {
          ...editConversationSnapshot.conversation,
          runState: "failed",
          stopReason: "error",
          lastSeq: 1,
        },
      }),
      events: async () => ({ events: [stopped], lastSeq: 1, hasMore: false }),
    });
    const c = controller();
    registerHome(c);
    const session = createEditConversationSession("edit-chat", conversationApi, c);
    const services = {
      load: vi.fn(async () => {
        await session.load();
        return session;
      }),
      subscribe: vi.fn(() => () => {}),
    };
    renderWithLayout(
      <ScheduleDetailPage
        controller={c}
        api={api}
        taskId={task.id}
        tab="rules"
        conversation={services}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
      c,
    );
    await screen.findByRole("button", { name: "会話の画面で開く" });
    await waitFor(() =>
      expect(document.querySelector("[data-schedule-conversation]")?.textContent ?? "").toContain(
        "止まっています: 作業に失敗しました",
      ),
    );
    expect(document.querySelector("[data-schedule-conversation]")?.textContent ?? "").toContain(
      "再開する",
    );
    const title = screen.getByLabelText("定期タスクの名前");
    expect(title).toHaveValue("デプロイの確認");
    fireEvent.change(title, { target: { value: "書きかけの題名" } });
    expect(title).toHaveValue("書きかけの題名");
  });

  it("（US-103）56rem 以上の詳細のルールの画面では、戻るリンクが左端に揃い、欄の部分だけがスクロールする領域にあり、操作の行が下のフッターに固定される", async () => {
    mockMainWidth(1200);
    const task = taskView({
      status: "paused",
      nextRunAt: null,
      lastError: "配達先の会話が終了しています",
    });
    const api = apiMock({ get: vi.fn(async () => task) });
    const c = controller();
    registerHome(c);
    renderWithLayout(
      <ScheduleDetailPage
        controller={c}
        api={api}
        taskId={task.id}
        tab="rules"
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
      c,
    );
    const back = await screen.findByRole("button", { name: "‹ 一覧へ戻る" });
    expect(back.className).toContain("self-start");
    const settings = document.querySelector<HTMLElement>("[data-schedule-settings]")!;
    const scroll = settings.firstElementChild as HTMLElement;
    const footer = settings.lastElementChild as HTMLElement;
    expect(scroll).not.toBe(footer);
    expect(scroll.firstElementChild?.textContent).toBe(
      "一時停止中です。再開すると次の回から配達します。",
    );
    const errorNotice = screen.getByText("配達できません: 配達先の会話が終了しています");
    expect(scroll.contains(errorNotice)).toBe(true);
    expect(footer.contains(errorNotice)).toBe(false);
    expect(scroll.contains(screen.getByLabelText("定期タスクの名前"))).toBe(true);
    expect(scroll.contains(screen.getByLabelText("指示"))).toBe(true);
    expect(scroll.className).toContain("overflow-y-auto");
    expect(scroll.className).toContain("min-h-0");
    expect(scroll.getAttribute("tabindex")).toBeNull();
    expect(footer.contains(screen.getByRole("button", { name: "今すぐ実行" }))).toBe(true);
    expect(footer.contains(screen.getByRole("button", { name: "削除する" }))).toBe(true);
    expect(scroll.contains(screen.getByRole("button", { name: "削除する" }))).toBe(false);
    expect(scroll.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("（US-103）56rem 以上の詳細で書き換えているときは、保存する・変更を取り消すの行もフッターにあり、保存の失敗の理由と競合の案内はそのすぐ上に role=alert で出る", async () => {
    mockMainWidth(1200);
    let listener: ((message?: ServerMessage) => void) | undefined;
    const get = vi
      .fn<ScheduleApi["get"]>()
      .mockResolvedValueOnce(taskView())
      .mockResolvedValue(taskView({ revision: 5, title: "ほかで変わった題名" }));
    const patch = vi.fn<ScheduleApi["patch"]>().mockRejectedValueOnce(new Error("保存の失敗"));
    const api = apiMock({ get, patch });
    const c = controller();
    registerHome(c);
    renderWithLayout(
      <ScheduleDetailPage
        controller={c}
        api={api}
        taskId="t1"
        tab="rules"
        subscribeChanges={(_topic, receive) => {
          listener = receive;
          return () => {};
        }}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
      c,
    );
    const title = await screen.findByLabelText("定期タスクの名前");
    fireEvent.change(title, { target: { value: "書きかけの題名" } });
    const settings = document.querySelector<HTMLElement>("[data-schedule-settings]")!;
    const scroll = settings.firstElementChild as HTMLElement;
    const footer = settings.lastElementChild as HTMLElement;
    expect(footer.contains(screen.getByRole("button", { name: "保存する" }))).toBe(true);
    expect(footer.contains(screen.getByRole("button", { name: "変更を取り消す" }))).toBe(true);
    expect(scroll.contains(screen.getByRole("button", { name: "保存する" }))).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "保存する" }));
    const failed = await screen.findByText("保存の失敗");
    expect(failed.getAttribute("role")).toBe("alert");
    expect(footer.contains(failed)).toBe(true);
    const saveButton = screen.getByRole("button", { name: "保存する" });
    expect(failed.nextElementSibling?.contains(saveButton)).toBe(true);

    await act(async () =>
      listener?.({ topic: "app", seq: 1, type: "schedule_changed", payload: {} }),
    );
    const conflict = await screen.findByText(conflictMessage);
    expect(conflict.closest('[role="alert"]')).not.toBeNull();
    expect(footer.contains(conflict)).toBe(true);
    expect(footer.contains(screen.getByRole("button", { name: "最新を読み込む" }))).toBe(true);
    expect(
      conflict
        .closest('[role="alert"]')
        ?.nextElementSibling?.contains(screen.getByRole("button", { name: "保存する" })),
    ).toBe(true);
  });

  it("（US-103）56rem 以上の新規作成の画面では、戻るリンクが左端に揃い、作成の欄だけがスクロールする領域にあり、作成する・やめるの行が下のフッターに固定される", async () => {
    mockMainWidth(1200);
    const c = controller();
    registerHome(c);
    renderWithLayout(<ScheduleNewPage controller={c} api={apiMock()} now={() => NOW} />, c);
    const back = await screen.findByRole("button", { name: "‹ 一覧へ戻る" });
    expect(back.className).toContain("self-start");
    const settings = document.querySelector<HTMLElement>("[data-schedule-settings]")!;
    const scroll = settings.firstElementChild as HTMLElement;
    const footer = settings.lastElementChild as HTMLElement;
    expect(scroll).not.toBe(footer);
    expect(scroll.contains(screen.getByLabelText("定期タスクの名前"))).toBe(true);
    expect(scroll.contains(screen.getByLabelText("指示"))).toBe(true);
    expect(scroll.className).toContain("overflow-y-auto");
    expect(scroll.className).toContain("min-h-0");
    expect(scroll.getAttribute("tabindex")).toBeNull();
    expect(footer.contains(screen.getByRole("button", { name: "作成する" }))).toBe(true);
    expect(footer.contains(screen.getByRole("button", { name: "やめる" }))).toBe(true);
    expect(scroll.contains(screen.getByRole("button", { name: "作成する" }))).toBe(false);
    expect(scroll.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("（US-103）56rem 以上の新規作成で作成に失敗したら、理由をフッターの作成する・やめるの行のすぐ上に role=alert で出す", async () => {
    mockMainWidth(1200);
    const create = vi.fn<ScheduleApi["create"]>().mockRejectedValueOnce(new Error("作成の失敗"));
    const c = controller();
    registerHome(c);
    renderWithLayout(
      <ScheduleNewPage controller={c} api={apiMock({ create })} now={() => NOW} />,
      c,
    );
    fireEvent.change(await screen.findByLabelText("定期タスクの名前"), {
      target: { value: "デプロイの確認" },
    });
    fireEvent.change(screen.getByLabelText("指示"), {
      target: { value: "デプロイの状態を確認してください。" },
    });
    fireEvent.click(screen.getByRole("button", { name: "作成する" }));
    const failed = await screen.findByText("作成の失敗");
    expect(failed.getAttribute("role")).toBe("alert");
    const settings = document.querySelector<HTMLElement>("[data-schedule-settings]")!;
    const footer = settings.lastElementChild as HTMLElement;
    expect(footer.contains(failed)).toBe(true);
    expect(
      failed.nextElementSibling?.contains(screen.getByRole("button", { name: "作成する" })),
    ).toBe(true);
  });

  it("（US-103）56rem 以上の詳細と新規の画面では、欄の部分の最小の高さが 6rem で、ウィンドウが低いときはページ全体が縦にスクロールする", async () => {
    mockMainWidth(1200);
    const task = taskView();
    const c = controller();
    registerHome(c);
    renderWithLayout(
      <ScheduleDetailPage
        controller={c}
        api={apiMock({ get: vi.fn(async () => task) })}
        taskId={task.id}
        tab="rules"
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
      c,
    );
    await screen.findByRole("heading", { name: "デプロイの確認" });
    const detailPage = document.querySelector<HTMLElement>("[data-schedule-detail]")!;
    expect(detailPage.className).toContain("overflow-y-auto");
    const detailCard = detailPage.firstElementChild as HTMLElement;
    expect(detailCard.className).toContain("flex-1");
    expect(detailCard.className).not.toContain("min-h-0");
    const detailSettings = document.querySelector<HTMLElement>("[data-schedule-settings]")!;
    const detailGrid = detailSettings.parentElement as HTMLElement;
    expect(detailGrid.className).toContain("grid-rows-[minmax(min-content,1fr)]");
    expect(detailGrid.className).toContain("flex-1");
    expect(detailSettings.className).toContain("grid-rows-[minmax(6rem,1fr)_auto]");
    const detailScroll = detailSettings.firstElementChild as HTMLElement;
    expect(detailScroll.className).toContain("[contain:size]");
    const detailFooter = detailSettings.lastElementChild as HTMLElement;
    expect(detailFooter.className).toContain("border-t");
    expect(detailFooter.className).toContain("shrink-0");
    cleanup();

    const newController = controller();
    registerHome(newController);
    renderWithLayout(
      <ScheduleNewPage controller={newController} api={apiMock()} now={() => NOW} />,
      newController,
    );
    await screen.findByRole("heading", { name: "新しい定期タスク" });
    const newPage = document.querySelector<HTMLElement>("[data-schedule-new]")!;
    expect(newPage.className).toContain("overflow-y-auto");
    const newCard = newPage.firstElementChild as HTMLElement;
    expect(newCard.className).toContain("flex-1");
    expect(newCard.className).not.toContain("min-h-0");
    const newSettings = document.querySelector<HTMLElement>("[data-schedule-settings]")!;
    const newGrid = newSettings.parentElement as HTMLElement;
    expect(newGrid.className).toContain("grid-rows-[minmax(min-content,1fr)]");
    expect(newGrid.className).toContain("flex-1");
    expect(newSettings.className).toContain("grid-rows-[minmax(6rem,1fr)_auto]");
    expect((newSettings.firstElementChild as HTMLElement).className).toContain("[contain:size]");
    expect((newSettings.lastElementChild as HTMLElement).className).toContain("border-t");
  });

  it("（US-103）56rem より狭い詳細と新規の画面と記録のタブでは、欄の部分のスクロール領域が無く、ページ全体が縦にスクロールする", async () => {
    const narrow = mockMainWidth(800);
    const task = taskView();
    const c = controller();
    registerHome(c);
    renderWithLayout(
      <ScheduleDetailPage
        controller={c}
        api={apiMock({ get: vi.fn(async () => task) })}
        taskId={task.id}
        tab="rules"
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
      c,
    );
    const name = await screen.findByLabelText("定期タスクの名前");
    const detailPage = document.querySelector<HTMLElement>("[data-schedule-detail]")!;
    expect(detailPage.className).toContain("overflow-auto");
    expect(detailPage.className).not.toContain("overflow-y-auto");
    expect(name.closest(".overflow-y-auto")).toBeNull();
    const detailSettings = document.querySelector<HTMLElement>("[data-schedule-settings]")!;
    expect(detailSettings.className).not.toContain("grid-rows-[minmax(6rem,1fr)_auto]");
    cleanup();

    const newController = controller();
    registerHome(newController);
    renderWithLayout(
      <ScheduleNewPage controller={newController} api={apiMock()} now={() => NOW} />,
      newController,
    );
    const newName = await screen.findByLabelText("定期タスクの名前");
    const newPage = document.querySelector<HTMLElement>("[data-schedule-new]")!;
    expect(newPage.className).toContain("overflow-auto");
    expect(newPage.className).not.toContain("overflow-y-auto");
    expect(newName.closest(".overflow-y-auto")).toBeNull();
    expect(
      document.querySelector<HTMLElement>("[data-schedule-settings]")!.className,
    ).not.toContain("grid-rows-[minmax(6rem,1fr)_auto]");
    cleanup();

    narrow.mockRestore();
    mockMainWidth(1200);
    const recordsController = controller();
    registerHome(recordsController);
    renderWithLayout(
      <ScheduleDetailPage
        controller={recordsController}
        api={apiMock({ get: vi.fn(async () => task) })}
        taskId={task.id}
        tab="records"
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
      recordsController,
    );
    expect(await screen.findByText("配達の記録はまだありません")).toBeInTheDocument();
    const recordsPage = document.querySelector<HTMLElement>("[data-schedule-detail]")!;
    expect(recordsPage.className).toContain("overflow-auto");
    expect(recordsPage.className).not.toContain("overflow-y-auto");
    expect(document.querySelector("[data-schedule-settings]")).toBeNull();
  });
});

describe("定期タスクの編集の会話の引用とストック (PC)", () => {
  function mockWideMain(widthPx = 1200) {
    const original = Reflect.get(Element.prototype, "getBoundingClientRect") as (
      this: Element,
    ) => DOMRect;
    return vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (
        this.hasAttribute("data-main-window") ||
        this.hasAttribute("data-schedule-detail") ||
        this.hasAttribute("data-schedule-new")
      )
        return new DOMRect(0, 0, widthPx, 800);
      return original.call(this);
    });
  }
  const services = (conversations: ReturnType<typeof createConversationWorkspace>) => ({
    load: (id: string) => conversations.loadConversation(id),
    subscribe: (session: ConversationSession) => conversations.subscribeSession(session),
  });
  async function openDetail(
    c: BufferController,
    conversations: ReturnType<typeof createConversationWorkspace>,
  ) {
    mockWideMain();
    const task = taskView({ editConversationId: "edit-chat" });
    renderScheduleWithWorkspace(
      c,
      <ScheduleDetailPage
        controller={c}
        api={apiMock({ get: vi.fn(async () => task) })}
        taskId={task.id}
        tab="rules"
        conversation={services(conversations)}
        stockSession={conversations.stockSession}
        schedule={scheduleStub().schedule}
        now={() => NOW}
      />,
      conversations,
    );
    await screen.findByRole("button", { name: "会話の画面で開く" });
    const body = document.querySelector<HTMLElement>("[data-schedule-conversation] .cm-content")!;
    await waitFor(() => expect(document.activeElement).toBe(body));
    await waitFor(() =>
      expect(
        c.windowLines("schedule-conversation").some((line) => line.text === "確認しました。"),
      ).toBe(true),
    );
    return body;
  }

  it("（US-103）編集の会話で行を選んで Space c を押すと、引用した「指示」の入力欄が左の列の会話の下に開き、Normal の Enter でストックに入って引用した行に ! の印が付く", async () => {
    mockWideMain();
    const cases = [
      {
        name: "詳細",
        render: (
          c: BufferController,
          conversations: ReturnType<typeof createConversationWorkspace>,
        ) => (
          <ScheduleDetailPage
            controller={c}
            api={apiMock({ get: vi.fn(async () => taskView({ editConversationId: "edit-chat" })) })}
            taskId="t1"
            tab="rules"
            conversation={services(conversations)}
            stockSession={conversations.stockSession}
            schedule={scheduleStub().schedule}
            now={() => NOW}
          />
        ),
      },
      {
        name: "新規",
        render: (
          c: BufferController,
          conversations: ReturnType<typeof createConversationWorkspace>,
        ) => (
          <ScheduleNewPage
            controller={c}
            api={apiMock()}
            chatId="edit-chat"
            conversationServices={services(conversations)}
            stockSession={conversations.stockSession}
            startConversation={vi.fn(async () => "edit-chat")}
            now={() => NOW}
          />
        ),
      },
    ];
    for (const entry of cases) {
      let items: StockItem[] = [];
      const add = vi.fn<StockApi["add"]>(async (conversationId, body) => {
        const saved = stockItem({
          id: "s1",
          conversationId,
          images: body.images ?? [],
          kind: body.kind,
          text: body.text,
          quote: body.quote,
        });
        items = [saved];
        return saved;
      });
      const stockApi = stockApiMock({ list: vi.fn(async () => items), add });
      const c = controller();
      registerHome(c);
      const { conversations } = setupConversationWorkspace(c, { stockApi });
      renderScheduleWithWorkspace(c, entry.render(c, conversations), conversations);
      await screen.findByRole("button", { name: "会話の画面で開く" });
      const body = document.querySelector<HTMLElement>("[data-schedule-conversation] .cm-content")!;
      await waitFor(() => expect(document.activeElement).toBe(body));
      await waitFor(() =>
        expect(
          c.windowLines("schedule-conversation").some((line) => line.text === "確認しました。"),
        ).toBe(true),
      );
      const line = c
        .windowLines("schedule-conversation")
        .findIndex((item) => item.text === "確認しました。");
      act(() => {
        c.place("schedule-conversation", line, 0);
      });
      act(() => press(body, "<Space>c"));
      const conversation = document.querySelector<HTMLElement>("[data-schedule-conversation]")!;
      const prompt = await within(conversation).findByRole("textbox", { name: "指示" });
      expect(c.snapshot().active).toBe("prompt");
      expect(document.activeElement).toBe(prompt);
      const editor = conversation.querySelector(".cm-editor")!;
      expect(
        editor.compareDocumentPosition(prompt) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const promptView = EditorView.findFromDOM(prompt)!;
      act(() => {
        promptView.dispatch({
          changes: { from: 0, insert: "もっと短くして" },
          selection: { anchor: "もっと短くして".length },
        });
      });
      act(() => {
        fireEvent.keyDown(promptView.contentDOM, { key: "Escape" });
      });
      act(() => {
        fireEvent.keyDown(promptView.contentDOM, { key: "Enter" });
      });
      await waitFor(() =>
        expect(add).toHaveBeenCalledWith(
          "edit-chat",
          expect.objectContaining({
            kind: "instruction",
            text: "もっと短くして",
            quote: expect.objectContaining({ kind: "conversation", text: "確認しました。" }),
          }),
        ),
      );
      await waitFor(() =>
        expect(conversation.querySelector('.cm-line-mark[data-mark="!"]')).not.toBeNull(),
      );
      await waitFor(() => expect(c.snapshot().active).toBe("schedule-conversation"));
      cleanup();
      workspaceStops.splice(0).forEach((stop) => stop());
    }
  });

  it("（US-103）編集の会話でストックした指示を Space s a で送ると、その会話のストックの件が送られ、印が → に変わる。Space l のストックの一覧と Space r のスレッドの一覧は右のウィンドウに開き、設定の欄や右のウィンドウにフォーカスがあっても同じ会話のものとして使える", async () => {
    let items: StockItem[] = [stockItem({ id: "s1" })];
    const send = vi.fn<StockApi["send"]>(async () => {
      items = [stockItem({ id: "s1", state: "sent", sentAt: 1, sentSeq: 1 })];
      return { instructions: { count: 1, delivery: "delivered" }, questions: [] };
    });
    const stockApi = stockApiMock({ list: vi.fn(async () => items), send });
    const c = controller();
    registerHome(c);
    const { conversations } = setupConversationWorkspace(c, { stockApi });
    await openDetail(c, conversations);
    const conversation = document.querySelector<HTMLElement>("[data-schedule-conversation]")!;
    await waitFor(() =>
      expect(conversation.querySelector('.cm-line-mark[data-mark="!"]')).not.toBeNull(),
    );
    const settingsButton = screen.getByRole("button", { name: "今すぐ実行" });
    act(() => settingsButton.focus());
    act(() => press(settingsButton, "<Space>l"));
    expect(c.right.current).toEqual({ view: "stock-list", target: "edit-chat" });
    const stockRegion = await screen.findByRole("region", {
      name: "ストック: デプロイの確認 の編集",
    });
    await waitFor(() => expect(c.windowPosition("right")?.id).toBe("s1"));
    expect(stockRegion).toBeVisible();
    act(() => press(document.activeElement as HTMLElement, "<Space>r"));
    expect(c.right.current).toEqual({ view: "stock-thread-list", target: "edit-chat" });
    await screen.findByRole("region", { name: "スレッド: デプロイの確認 の編集" });
    act(() => press(document.activeElement as HTMLElement, "<Space>sa"));
    await waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        "edit-chat",
        expect.objectContaining({ kinds: "all", clientRequestId: expect.any(String) }),
      ),
    );
    await waitFor(() =>
      expect(conversation.querySelector('.cm-line-mark[data-mark="→"]')).not.toBeNull(),
    );
  });

  it("（US-103）右のウィンドウのストックの 1 件の表示の「編集」を押すと、入力欄は左の列の会話の下に開き、フォーカスが移る", async () => {
    const stockApi = stockApiMock({ list: vi.fn(async () => [stockItem({ id: "s1" })]) });
    const c = controller();
    registerHome(c);
    const { conversations } = setupConversationWorkspace(c, { stockApi });
    await openDetail(c, conversations);
    const settingsButton = screen.getByRole("button", { name: "今すぐ実行" });
    act(() => settingsButton.focus());
    act(() => press(settingsButton, "<Space>l"));
    await screen.findByRole("region", { name: "ストック: デプロイの確認 の編集" });
    await waitFor(() => expect(c.windowPosition("right")?.id).toBe("s1"));
    act(() => press(document.activeElement as HTMLElement, "<CR>"));
    await waitFor(() =>
      expect(c.right.current).toEqual({ view: "stock-item", target: "s1", parent: "edit-chat" }),
    );
    const detail = await screen.findByRole("region", {
      name: "ストック: デプロイの確認 の編集",
    });
    const edit = [...detail.querySelectorAll<HTMLElement>('[data-kind="menu"]')].find((row) =>
      row.querySelector(".item-text")?.textContent?.endsWith("編集"),
    )!;
    act(() => {
      fireEvent.mouseDown(edit);
      fireEvent.click(edit, { detail: 1 });
    });
    const conversation = document.querySelector<HTMLElement>("[data-schedule-conversation]")!;
    const prompt = await within(conversation).findByRole("textbox", { name: "指示" });
    await waitFor(() => expect(document.activeElement).toBe(prompt));
    expect(c.snapshot().active).toBe("prompt");
    expect(detail.contains(prompt)).toBe(false);
    expect(c.snapshot().prompt?.initialText).toBe("もっと短くして");
  });

  it("（US-103）編集の会話のストックの 1 件の表示の「元の箇所へ」を押すと、同じ画面の会話の窓の引用した行へ移り、定期タスクの画面のままである", async () => {
    const events: Event[] = [
      editConversationMessage,
      {
        seq: 2,
        createdAt: 2,
        type: "assistant_text",
        payload: { text: "二つ目です。", parent_tool_use_id: null },
      },
    ];
    const stockApi = stockApiMock({ list: vi.fn(async () => [stockItem({ id: "s1" })]) });
    const c = controller();
    registerHome(c);
    const { conversations } = setupConversationWorkspace(c, { events, stockApi });
    await openDetail(c, conversations);
    const conversation = document.querySelector<HTMLElement>("[data-schedule-conversation]")!;
    await waitFor(() =>
      expect(conversation.querySelector('.cm-line-mark[data-mark="!"]')).not.toBeNull(),
    );
    const lines = c.windowLines("schedule-conversation");
    const quotedLine = lines.findIndex((line) => line.seq === 1 && line.seqLine === 0);
    const lastLine = lines.findIndex((line) => line.text === "二つ目です。");
    act(() => {
      c.focus("schedule-conversation");
      c.place("schedule-conversation", lastLine, 0);
    });
    const settingsButton = screen.getByRole("button", { name: "今すぐ実行" });
    act(() => settingsButton.focus());
    act(() => press(settingsButton, "<Space>l"));
    await screen.findByRole("region", { name: "ストック: デプロイの確認 の編集" });
    await waitFor(() => expect(c.windowPosition("right")?.id).toBe("s1"));
    act(() => press(document.activeElement as HTMLElement, "<CR>"));
    await waitFor(() =>
      expect(c.right.current).toEqual({ view: "stock-item", target: "s1", parent: "edit-chat" }),
    );
    const detail = await screen.findByRole("region", {
      name: "ストック: デプロイの確認 の編集",
    });
    const jump = [...detail.querySelectorAll<HTMLElement>('[data-kind="menu"]')].find((row) =>
      row.querySelector(".item-text")?.textContent?.endsWith("元の箇所へ"),
    )!;
    act(() => {
      fireEvent.mouseDown(jump);
      fireEvent.click(jump, { detail: 1 });
    });
    await waitFor(() => expect(c.snapshot().active).toBe("schedule-conversation"));
    expect(c.windowPosition("schedule-conversation")?.line).toBe(quotedLine);
    expect(c.navigate).not.toHaveBeenCalled();
    expect(c.notify).toHaveBeenCalledWith("引用した箇所へ移りました。Ctrl+o で戻ります");
  });

  it("（US-103）送った指示の引用の囲みの「元の箇所へ」と送った指示の印 (→) の行の Enter を押すと、同じ画面の会話の窓の引用した行へ移り、定期タスクの画面のままである", async () => {
    const sent = stockItem({ id: "s1", state: "sent", sentAt: 1, sentSeq: 2 });
    const events: Event[] = [
      editConversationMessage,
      {
        seq: 2,
        createdAt: 2,
        type: "user_message",
        payload: { text: formatStockInstructions([sent]), origin: "stock", images: [] },
      } as Event,
    ];
    const stockApi = stockApiMock({ list: vi.fn(async () => [sent]) });
    const c = controller();
    registerHome(c);
    const { conversations } = setupConversationWorkspace(c, { events, stockApi });
    await openDetail(c, conversations);
    const conversation = document.querySelector<HTMLElement>("[data-schedule-conversation]")!;
    await waitFor(() =>
      expect(conversation.querySelector('.cm-line-mark[data-mark="→"]')).not.toBeNull(),
    );
    const lines = c.windowLines("schedule-conversation");
    const quotedLine = lines.findIndex((line) => line.seq === 1 && line.seqLine === 0);
    const deliveredLine = lines.findIndex((line) => line.seq === 2 && line.seqLine === 0);
    const body = conversation.querySelector<HTMLElement>(".cm-content")!;
    const button = await within(conversation).findByRole("button", { name: "元の箇所へ" });
    const view = EditorView.findFromDOM(body)!;
    const last = view.state.doc.line(view.state.doc.lines);
    act(() => {
      view.dispatch({ selection: { anchor: last.from } });
    });
    act(() => {
      fireEvent.mouseDown(button);
      fireEvent.mouseUp(button);
      fireEvent.click(button);
    });
    await waitFor(() => expect(c.snapshot().active).toBe("schedule-conversation"));
    expect(c.windowPosition("schedule-conversation")?.line).toBe(quotedLine);
    expect(c.navigate).not.toHaveBeenCalled();
    act(() => {
      c.place("schedule-conversation", quotedLine, 4);
      fireEvent.keyDown(body, { key: "Enter" });
    });
    await waitFor(() =>
      expect(c.windowPosition("schedule-conversation")?.line).toBe(deliveredLine),
    );
    expect(c.snapshot().active).toBe("schedule-conversation");
    expect(c.navigate).not.toHaveBeenCalled();
  });

  it("（US-103）編集の会話を出している定期タスクの詳細と新規作成の画面 (PC) で Space を押すと、候補に会話を開いていることが要る動作が出る。4 つでどれも使え、ファイルツリーとファイルの中身の検索のキーは候補に出ず押しても呼ばれない", async () => {
    const candidates = () => screen.queryByLabelText("続けて押せるキー")?.textContent ?? "";
    const cases = [
      {
        name: "詳細",
        button: "今すぐ実行",
        render: (
          c: BufferController,
          conversations: ReturnType<typeof createConversationWorkspace>,
        ) => (
          <ScheduleDetailPage
            controller={c}
            api={apiMock({ get: vi.fn(async () => taskView({ editConversationId: "edit-chat" })) })}
            taskId="t1"
            tab="rules"
            conversation={services(conversations)}
            stockSession={conversations.stockSession}
            schedule={scheduleStub().schedule}
            now={() => NOW}
          />
        ),
      },
      {
        name: "新規",
        button: "作成する",
        render: (
          c: BufferController,
          conversations: ReturnType<typeof createConversationWorkspace>,
        ) => (
          <ScheduleNewPage
            controller={c}
            api={apiMock()}
            chatId="edit-chat"
            conversationServices={services(conversations)}
            stockSession={conversations.stockSession}
            startConversation={vi.fn(async () => "edit-chat")}
            now={() => NOW}
          />
        ),
      },
    ];
    mockWideMain();
    for (const entry of cases) {
      const c = controller();
      registerHome(c);
      const { conversations } = setupConversationWorkspace(c, { stockApi: stockApiMock() });
      renderScheduleWithWorkspace(c, entry.render(c, conversations), conversations);
      await screen.findByRole("button", { name: "会話の画面で開く" });
      const body = document.querySelector<HTMLElement>("[data-schedule-conversation] .cm-content")!;
      await waitFor(() => expect(document.activeElement).toBe(body));
      act(() => press(body, "<Space>"));
      const bodyText = candidates();
      for (const label of [
        "ストックの一覧",
        "スレッドの一覧",
        "サブエージェントの一覧",
        "実行中のコマンドの一覧",
      ])
        expect(bodyText, `${entry.name} の会話: ${label}`).toContain(label);
      expect(bodyText).not.toContain("ファイルツリー");
      expect(bodyText).not.toContain("ファイルの中身を検索する");
      act(() => press(body, "<Esc>"));
      act(() => press(body, "<Space>e"));
      expect(c.right.current).toBeNull();
      act(() => press(body, "<Space>/"));
      expect(c.right.current).toBeNull();
      const button = screen.getByRole("button", { name: entry.button });
      act(() => button.focus());
      act(() => press(button, "<Space>"));
      const text = candidates();
      for (const label of [
        "ストックの一覧",
        "スレッドの一覧",
        "サブエージェントの一覧",
        "実行中のコマンドの一覧",
      ])
        expect(text, `${entry.name}: ${label}`).toContain(label);
      expect(text).not.toContain("ファイルツリー");
      expect(text).not.toContain("ファイルの中身を検索する");
      act(() => press(button, "<Esc>"));
      const expected = [
        ["l", { view: "stock-list", target: "edit-chat" }],
        ["r", { view: "stock-thread-list", target: "edit-chat" }],
        ["a", { view: "subagents", target: "edit-chat", parent: "edit-chat" }],
        ["j", { view: "commands", target: "edit-chat", parent: "edit-chat" }],
      ] as const;
      for (const [key, view] of expected) {
        act(() => button.focus());
        act(() => press(button, `<Space>${key}`));
        await waitFor(() => expect(c.right.current).toEqual(view));
      }
      const before = c.right.current;
      c.notify.mockClear();
      act(() => button.focus());
      act(() => press(button, "<Space>e"));
      expect(c.right.current).toEqual(before);
      act(() => button.focus());
      act(() => press(button, "<Space>/"));
      expect(c.right.current).toEqual(before);
      expect(c.snapshot().command).toBeNull();
      expect(c.notify).not.toHaveBeenCalledWith(
        "会話かプロジェクトを開いてから検索してください",
        "error",
      );
      for (const command of ["rg", "files"]) {
        c.notify.mockClear();
        await act(async () => {
          await c.commands.get(command)!.run(["foo"], "foo");
        });
        expect(c.notify).toHaveBeenCalledWith(
          "会話かプロジェクトを開いてから検索してください",
          "error",
        );
      }
      cleanup();
      workspaceStops.splice(0).forEach((stop) => stop());
    }
  });

  it("（US-103）別の会話のストックの一覧とスレッドの一覧を右のウィンドウに開いたまま編集の会話を出すと、右のウィンドウはその会話の一覧に切り替わる", async () => {
    mockWideMain();
    const cases = [
      { view: "stock-list", expected: { view: "stock-list", target: "edit-chat" } },
      { view: "stock-thread-list", expected: { view: "stock-thread-list", target: "edit-chat" } },
    ] as const;
    for (const entry of cases) {
      const c = controller();
      registerHome(c);
      const { conversations } = setupConversationWorkspace(c, { stockApi: stockApiMock() });
      act(() => c.openRight({ view: entry.view, target: "other-chat" }, { focus: false }));
      renderScheduleWithWorkspace(
        c,
        <ScheduleDetailPage
          controller={c}
          api={apiMock({ get: vi.fn(async () => taskView({ editConversationId: "edit-chat" })) })}
          taskId="t1"
          tab="rules"
          conversation={services(conversations)}
          stockSession={conversations.stockSession}
          schedule={scheduleStub().schedule}
          now={() => NOW}
        />,
        conversations,
      );
      await screen.findByRole("button", { name: "会話の画面で開く" });
      await waitFor(() => expect(c.right.current).toEqual(entry.expected));
      cleanup();
      workspaceStops.splice(0).forEach((stop) => stop());
    }
  });
});
