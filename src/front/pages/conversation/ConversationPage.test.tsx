import { runShellRead, startShellRead } from "../../buffer/shell-read.test-support";
import { deferred } from "../../deferred.test-support";
import type { KeymapConfig } from "../../buffer/keymap/registry";
import { sameDraftReceipt } from "../../../shared/conversation/api";
import { joinDraftContent } from "../../../shared/progress/draft";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { getCM } from "@replit/codemirror-vim";
import { StrictMode } from "react";
import { SWRConfig } from "swr";
import { App } from "../../App";
import { createNavigation } from "../../shell/navigation";
import type { RealtimeSocket } from "../../lib/realtime";
import type { ClientMessage } from "../../../shared/ws";
import { BufferController } from "../../buffer/controller";
import { createBrowserController } from "../../lib/browser";
import { board, card, inboxFixture, pageOptions } from "../../lib/inbox.test-support";
import { InboxPage } from "../inbox";
import { Tree } from "../../components/tree";
import { Buffer } from "../../buffer/Buffer";
import { bufferField } from "../../buffer/state";
import { conversationActionHelp } from "../../lib/conversation/keymap";
import { Layout } from "../../buffer/Layout";
import { ConversationSession, type ConversationEnvironment } from "../../lib/conversation/session";
import { ConversationApiError, createConversationApi } from "../../lib/conversation/api";
import { createResumeApi } from "../../lib/conversation/resume-api";
import { createRecapApi } from "../../lib/recap/api";
import { RecapSession } from "../../lib/recap/session";
import type {
  ConversationApi,
  Draft,
  Event,
  MessageResult,
  Snapshot,
} from "../../lib/conversation/types";
import type { FilesApi } from "../../lib/files/api";
import { ConversationPage } from "./ConversationPage";
import { createConversationWorkspace } from "../../lib/conversation/workspace";
import { lineView } from "../../items/item-window.test-support";
import { fullMotion } from "../../components/working-line";

const snapshot: Snapshot = {
  conversation: {
    id: "c1",
    projectId: "p1",
    projectName: "project",
    title: "予約 API",
    kind: "chat",
    agent: "claude",
    apiProvider: null,
    parentConversationId: null,
    cwd: "/project",
    worktree: null,
    runState: "idle",
    stopReason: null,
    resetsAt: null,
    lastSeq: 0,
    lastReadSeq: 0,
    lastPosition: null,
    closedAt: null,
  },
  draft: null,
  queue: [],
  pendingAnswers: null,
  pendingPermission: null,
  backgroundWait: null,
};
const skillList = [
  { name: "dev-spec", description: "設計を進める\n詳細" },
  { name: "review", description: "レビューする" },
];
const question: Event = {
  seq: 1,
  createdAt: 0,
  type: "question",
  payload: {
    request_id: "q1",
    questions: [
      {
        question: "戻す方法は?",
        header: "方法",
        multi_select: false,
        options: [
          { label: "A", description: "定期処理" },
          { label: "B", description: "次の処理" },
        ],
      },
      {
        question: "設定で変える?",
        header: "設定",
        multi_select: false,
        options: [{ label: "はい", description: "変えられる" }],
      },
    ],
  },
};
function fakeApi(overrides: Partial<ConversationApi> = {}): ConversationApi {
  return {
    merge: async () => ({ result: "queued", position: 1 }),
    prMerge: async () => ({ result: "started" }),
    get: async () => structuredClone(snapshot),
    events: async () => ({ events: [], lastSeq: 0, hasMore: false }),
    preview: async (id) => ({ id, cwd: snapshot.conversation.cwd, events: [] }),
    toolResultContent: async () => ({ content: "" }),
    projects: async () => [],
    start: async () => ({ conversation: snapshot.conversation }),
    models: async () => ({ models: [], apiProviders: [] }),
    projectSettings: async (projectId) => ({
      id: projectId,
      name: "shop-api",
      path: "/project",
      defaultBranch: "main",
      permissionMode: "bypassPermissions",
      agent: null,
      apiProvider: null,
      model: null,
      modelApiProvider: null,
      resolvedAgent: "claude",
      resolvedApiProvider: "default",
      resolvedModel: null,
      settingsRevision: 1,
      stopTargetCount: 0,
    }),
    switchAgent: async (_id, agent, revision, apiProvider, modelOverride) => ({
      agent,
      apiProvider,
      modelOverride,
      agentRevision: revision + 1,
    }),
    renameTitle: async (_id, title) => ({ title }),
    setStatus: async (_id, status) => ({ status }),
    send: vi.fn<ConversationApi["send"]>(async () => ({ result: "delivered", queueItem: null })),
    retract: vi.fn(async () => ({ draft: null })),
    saveDraft: vi.fn(async (_id, body) => ({
      draft: {
        text: body.text,
        images: body.images,
        updatedAt: body.editedAt,
        updatedBy: body.clientId,
      },
      applied: true,
    })),
    saveAnswers: vi.fn(async (_id, questionSeq, answers) => ({
      pendingAnswers: { questionSeq, answers },
    })),
    sendAnswers: vi.fn(async () => ({})),
    cancelQuestion: vi.fn(async () => ({})),
    permission: async () => ({}),
    stop: async () => ({}),
    stopBackgroundTask: async () => ({ stopped: true as const }),
    backgroundTaskOutput: async () => ({ output: "", total_bytes: 0, truncated: false }),
    resume: async () => ({}),
    editQueue: async () => ({}),
    deleteQueue: vi.fn(async () => {}),
    sendStock: vi.fn(async () => ({})),
    upload: async () => ({ image: { id: "image-1" } }),
    commands: async () => ({ commands: skillList, loading: false }),
    files: async () => ({ files: [], truncated: false }),
    directory: async () => ({ entries: [], truncated: false, status: "listed" }),
    ...overrides,
  };
}
function persistentQueueApi(queued: Snapshot["queue"][number], initial: Snapshot["draft"] = null) {
  let draft = initial;
  let queue = [queued];
  return fakeApi({
    get: async () => ({ ...snapshot, draft, queue }),
    send: vi.fn<ConversationApi["send"]>(async (_id, body) => {
      const restore = body.restoreDraft;
      if (restore) {
        if (!sameDraftReceipt(restore.expected, draft))
          throw new Error("別の端末で書きかけが変わりました。");
        draft =
          restore.replacement.text || restore.replacement.images.length
            ? restore.replacement
            : null;
      }
      return { result: "delivered", queueItem: null };
    }),
    deleteQueue: vi.fn(async () => {
      queue = [];
      if (!queued.stockItemId)
        draft = {
          ...joinDraftContent(draft ?? { text: "", images: [] }, queued),
          updatedAt: 1000,
          updatedBy: draft?.updatedBy ?? "other",
        };
    }),
    saveDraft: vi.fn(async (_id, body) => {
      const { clientId, editedAt, ...content } = body;
      if (draft && editedAt <= draft.updatedAt) return { draft, applied: false };
      draft =
        content.text || content.images.length
          ? { ...content, updatedAt: editedAt, updatedBy: clientId }
          : null;
      return { draft, applied: true };
    }),
  });
}

async function mount(
  api = fakeApi(),
  events: Event[] = [],
  schedule: ConversationEnvironment["schedule"] = (fn, ms) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
  now: () => number = () => 1000,
  options: { recap?: boolean } = {},
) {
  const controller = new BufferController({ url: "/conversations/c1" });
  const session = new ConversationSession("c1", api, controller, {
    clientId: "tab",
    id: () => "message-id",
    now,
    schedule,
  });
  if (options.recap) {
    const storage = new Map<string, string>();
    session.recap = new RecapSession(
      session,
      { read: async () => {} },
      {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => {
          storage.set(key, value);
        },
        removeItem: (key) => {
          storage.delete(key);
        },
      },
      schedule,
    );
  }
  await session.load();
  events.forEach((event) => session.receiveEvent(event));
  const mounted = render(
    <Layout controller={controller} main={<ConversationPage session={session} />} />,
  );
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  return { session, api, controller, unmount: mounted.unmount };
}
function prompt(): EditorView {
  return EditorView.findFromDOM(screen.getByRole("textbox", { name: "指示" }))!;
}

const navigationTestTimeout = 15_000;

it.each([
  [true, "fresh", true, "即応", "移動なし"],
  [false, "fresh", false, "即応", "移動なし"],
  [true, "fresh", true, "取得失敗", "移動なし"],
  [true, "cached", true, "即応", "移動なし"],
  [false, "cached", false, "即応", "移動なし"],
  [true, "ordinary", true, "即応", "移動なし"],
  [false, "ordinary", false, "即応", "移動なし"],
  [false, "cached", true, "即応", "移動なし"],
  [false, "cached", true, "保留", "ツリーを選択"],
  [false, "cached", true, "保留", "2G"],
  [false, "cached", true, "保留", "Ctrl+o"],
  [false, "cached", true, "保留", "離脱して再訪"],
  [true, "cached", false, "保留", "移動なし"],
  [false, "cached", true, "取得失敗", "移動なし"],
] as const)(
  "tail指定の初回working=%s・再表示=%s・再表示時working=%s・取得=%s (%s)",
  async (initialWorking, revisit, reopenWorking, response, action) => {
    const events: Event[] = [
      {
        seq: 1,
        createdAt: 0,
        type: "assistant_text",
        payload: { text: "最初の行\n途中の行\n最後の行", parent_tool_use_id: null },
      },
    ];
    let working = initialWorking;
    let releaseGet = () => {};
    const reopenedGet = new Promise<void>((resolve) => {
      releaseGet = resolve;
    });
    let nextResponse: typeof response = revisit === "fresh" ? response : "即応";
    const statesRead: Snapshot["conversation"]["runState"][] = [];
    const get = vi.fn(async (): Promise<Snapshot> => {
      const runState = working ? "working" : "idle";
      const result = nextResponse;
      nextResponse = "即応";
      if (result === "保留") await reopenedGet;
      if (result === "取得失敗")
        throw new ConversationApiError(0, "network_error", "会話を取得できませんでした");
      statesRead.push(runState);
      return {
        ...structuredClone(snapshot),
        conversation: { ...snapshot.conversation, runState, lastSeq: events.length },
      };
    });
    const api = fakeApi({
      get,
      events: async (_id, range) => ({
        events: events.filter((event) =>
          "before" in range ? event.seq < range.before : event.seq > range.after,
        ),
        lastSeq: events.length,
        hasMore: false,
      }),
    });
    const navigation = createNavigation({ kind: "home" }, () => {});
    const controller = new BufferController({ navigate: navigation.navigate });
    const socket: RealtimeSocket = {
      onopen: null,
      onclose: null,
      onmessage: null,
      onerror: null,
      send: () => {},
      close: () => {},
    };
    let reportConnectionLoss = () => {};
    const workspace = createConversationWorkspace(
      api,
      controller,
      {
        clientId: "tab",
        id: () => "id",
        now: () => 0,
        schedule: (fn, ms) => {
          if (ms === 3000) reportConnectionLoss = fn;
          return () => {};
        },
      },
      () => socket,
    );
    const stop = workspace.start();
    socket.onopen?.();
    const mounted = render(
      <StrictMode>
        <SWRConfig value={{ provider: () => new Map(), revalidateOnFocus: false }}>
          <App
            controller={controller}
            navigation={navigation}
            loadScreen={workspace.loadScreen}
            connection={workspace.connection}
          />
        </SWRConfig>
      </StrictMode>,
    );
    const open = async (url: string) => {
      await act(async () => controller.navigate(url));
      await screen.findByText("最後の行", { exact: true });
      await flush();
    };
    const home = async () => {
      await act(async () => controller.navigate("/"));
      await flush();
    };
    try {
      if (revisit === "fresh" && response === "取得失敗") {
        await act(async () => controller.navigate("/conversations/c1?tail=1"));
        expect(await screen.findByRole("alert")).toHaveTextContent("会話を取得できませんでした");
        expect(statesRead).toEqual([]);
        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
        });
        await screen.findByText("最後の行", { exact: true });
        await flush();
      } else {
        await open("/conversations/c1?tail=1");
      }
      expect(statesRead).toEqual([initialWorking ? "working" : "idle"]);
      expect(controller.currentLine()?.text).toBe(initialWorking ? "最後の行" : "最初の行");
      if (revisit === "fresh" && initialWorking) {
        await act(async () => controller.jumpBack());
        expect(controller.currentLine()?.text).toBe("最後の行");
      }
      if (revisit !== "fresh") {
        act(() => main().dispatch({ selection: { anchor: main().state.doc.line(1).from } }));
        await home();
        if (revisit === "ordinary") {
          await open("/conversations/c1");
          act(() => main().dispatch({ selection: { anchor: main().state.doc.line(1).from } }));
          await home();
        }
        const readCount = statesRead.length;
        working = reopenWorking;
        nextResponse = response;
        if (response === "保留") {
          await act(async () => controller.navigate("/conversations/c1?tail=1"));
          await flush();
          expect(screen.getByRole("status", { name: "読み込み中" })).toBeVisible();
          expect(statesRead).toHaveLength(readCount);
          expect(screen.queryByRole("region", { name: "予約 API" })).not.toBeInTheDocument();
          const tree = lineView(screen.getByRole("region", { name: "mantra" }));
          if (action === "ツリーを選択") act(() => tree.focus());
          if (action === "離脱して再訪") {
            await home();
            working = false;
            await open("/conversations/c1?tail=1");
            expect(controller.currentLine()?.text).toBe("最初の行");
          }
          await act(async () => releaseGet());
          await screen.findByText("最後の行", { exact: true });
          await flush();
          if (action === "ツリーを選択") {
            expect({ hasFocus: tree.hasFocus, active: controller.snapshot().active }).toEqual({
              hasFocus: true,
              active: "tree",
            });
            act(() => controller.focus("main"));
          }
        } else {
          await open("/conversations/c1?tail=1");
        }
        if (response === "取得失敗") {
          expect(
            await screen.findByText("会話を取得できませんでした", { exact: true }),
          ).toBeVisible();
          expect(statesRead).toHaveLength(readCount);
          expect(controller.currentLine()?.text).toBe("最初の行");
        } else if (action === "離脱して再訪") {
          expect(statesRead.slice(readCount)).toEqual(["idle", "working"]);
          expect(controller.currentLine()?.text).toBe("最初の行");
        } else {
          expect(statesRead.slice(readCount)).toEqual([reopenWorking ? "working" : "idle"]);
          expect(controller.currentLine()?.text).toBe(reopenWorking ? "最後の行" : "最初の行");
        }
      }
      if (action === "2G") {
        key(main(), "2");
        key(main(), "G", { shiftKey: true });
      } else if (action === "Ctrl+o") {
        controller.pushJump("main", 1);
        await act(async () => {
          key(main(), "o", { ctrlKey: true });
        });
      } else {
        act(() => main().dispatch({ selection: { anchor: main().state.doc.line(2).from } }));
      }
      expect(controller.currentLine()?.text).toBe("途中の行");
      const event: Event = {
        seq: 2,
        createdAt: 1,
        type: "assistant_text",
        payload: { text: "新しい出力", parent_tool_use_id: null },
      };
      events.push(event);
      await act(async () =>
        socket.onmessage?.({
          data: JSON.stringify({
            topic: "conversation:c1",
            seq: 2,
            type: "event",
            payload: {
              ...event,
              conversation_id: "c1",
              sdk_uuid: null,
              created_at: event.createdAt,
            },
          }),
        }),
      );
      await screen.findByText("新しい出力", { exact: true });
      await flush();
      expect(controller.currentLine()?.text).toBe("途中の行");
      if (revisit === "fresh" || response !== "取得失敗") {
        act(() => {
          socket.onclose?.();
          reportConnectionLoss();
        });
      }
      const count = get.mock.calls.length;
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
      });
      await waitFor(() => expect(get).toHaveBeenCalledTimes(count + 1));
      await flush();
      expect(controller.currentLine()?.text).toBe("途中の行");
      if (revisit !== "fresh" && response === "取得失敗") {
        expect(statesRead.at(-1)).toBe("working");
        expect(
          screen.queryByText("会話を取得できませんでした", { exact: true }),
        ).not.toBeInTheDocument();
      }
    } finally {
      await act(async () => {
        mounted.unmount();
        stop();
        releaseGet();
      });
    }
  },
  navigationTestTimeout,
);
function main(): EditorView {
  return lineView(screen.getByRole("region", { name: "予約 API" }));
}
function diffLineViews() {
  return [...main().contentDOM.querySelectorAll(".cm-line")].flatMap((line) => {
    if (
      !line.classList.contains("cm-kind-add") &&
      !line.classList.contains("cm-kind-del") &&
      !line.classList.contains("cm-kind-code")
    )
      return [];
    return [
      {
        text: line.textContent ?? "",
        strong: [...line.querySelectorAll(".cm-add-strong, .cm-del-strong")].map(
          (span) => span.textContent ?? "",
        ),
      },
    ];
  });
}
const navigationRecords: Event[] = [
  {
    seq: 1,
    createdAt: 0,
    type: "assistant_text",
    payload: { text: "リンクより前の行", parent_tool_use_id: null },
  },
  {
    seq: 2,
    createdAt: 1,
    type: "tool_use",
    payload: {
      tool_use_id: "tool",
      name: "Read",
      input: { file_path: "/project/a.ts" },
      parent_tool_use_id: null,
    },
  },
  {
    seq: 3,
    createdAt: 2,
    type: "tool_result",
    payload: {
      tool_use_id: "tool",
      content: "結果",
      is_error: false,
      truncated: false,
      bytes: 6,
    },
  },
  {
    seq: 4,
    createdAt: 3,
    type: "assistant_text",
    payload: { text: "最後の行", parent_tool_use_id: null },
  },
];

it.each(["idle", "working"] as const)(
  "別画面で Ctrl+o を押すと %s の会話のリンク元へ戻り、再取得後も行を保つ",
  async (runState) => {
    const url = "/conversations/c1?tail=1";
    const records = navigationRecords;
    let release = () => {};
    const delay = new Promise<void>((resolve) => {
      release = resolve;
    });
    const get = vi.fn(async (): Promise<Snapshot> => ({
      ...structuredClone(snapshot),
      conversation: { ...snapshot.conversation, runState, lastSeq: records.length },
    }));
    get.mockImplementationOnce(async () => ({
      ...structuredClone(snapshot),
      conversation: { ...snapshot.conversation, lastSeq: records.length },
    }));
    get.mockImplementationOnce(async () => {
      await delay;
      return {
        ...structuredClone(snapshot),
        conversation: { ...snapshot.conversation, runState, lastSeq: records.length },
      };
    });
    const api = fakeApi({
      get,
      events: async (_id, range) => ({
        events: records.filter((record) =>
          "before" in range ? record.seq < range.before : record.seq > range.after,
        ),
        lastSeq: records.length,
        hasMore: false,
      }),
    });
    const navigation = createNavigation({ kind: "home" }, () => {});
    const controller = new BufferController({ navigate: navigation.navigate });
    const workspace = createConversationWorkspace(
      api,
      controller,
      { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
      () => {
        throw new Error("このテストでは配信へ接続しない");
      },
    );
    render(
      <StrictMode>
        <SWRConfig value={{ provider: () => new Map(), revalidateOnFocus: false }}>
          <App
            controller={controller}
            navigation={navigation}
            loadScreen={workspace.loadScreen}
            connection={{ snapshot: () => false, subscribe: () => () => {} }}
          />
        </SWRConfig>
      </StrictMode>,
    );
    await act(() => controller.navigate(url));
    await screen.findByText("最後の行", { exact: true });
    await openToolGroups();
    await openLine("● Read(a.ts)");
    expect(controller.options.url).toBe("/conversations/c1/file?path=a.ts&line=1");
    const tree = lineView(screen.getByRole("region", { name: "mantra" }));
    act(() => tree.focus());
    await act(async () => key(tree, "o", { ctrlKey: true }));
    expect(await screen.findByRole("status", { name: "読み込み中" })).toBeVisible();
    expect(controller.options.url).toBe(url);
    expect(get).toHaveBeenCalledTimes(2);
    await act(async () => release());
    await screen.findByText("最後の行", { exact: true });
    await flush();
    expect(main().hasFocus).toBe(true);
    expect(controller.currentLine()?.text).toBe("● Read(a.ts)");

    fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(3));
    await flush();
    expect(controller.currentLine()?.text).toBe("● Read(a.ts)");
  },
  navigationTestTimeout,
);
it.each([
  ["一覧へ戻る", "通常表示より先", "working", "最後の行"],
  ["一覧へ戻る", "通常表示より後", "working", "最後の行"],
  ["同じURLを開く", "通常表示より後", "working", "リンクより前の行"],
  ["Ctrl+oを続ける", "通常表示より後", "working", "最後の行"],
  ["ブラウザで戻って進む", "通常表示より後", "idle", "リンクより前の行"],
] as const)(
  "Ctrl+oの読み込み中に%sとき、元のGETが%sでも通常表示の位置を保つ (%s)",
  async (cancel, oldResponse, runState, expected) => {
    const url = "/conversations/c1?tail=1";
    const path = () => `${window.location.pathname}${window.location.search}`;
    const previousUrl = path();
    const previousState = window.history.state;
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
    const navigation = createNavigation({ kind: "home" }, () => {});
    const { controller, dispose } = createBrowserController(window, navigation.open);
    const inboxTitle = "作業中の予約 API";
    const { store } = inboxFixture(
      board({
        reply: [
          card({
            id: "c1",
            key: "conversation:c1",
            title: inboxTitle,
            sign: "working",
            section: "working",
            reason: "working",
          }),
        ],
      }),
    );
    let releaseOldGet = () => {};
    const oldGet = new Promise<void>((resolve) => {
      releaseOldGet = resolve;
    });
    const completedGets: number[] = [];
    const get = vi.fn(async (): Promise<Snapshot> => {
      const index = get.mock.calls.length;
      if (index === 2) await oldGet;
      completedGets.push(index);
      return {
        ...structuredClone(snapshot),
        conversation: {
          ...snapshot.conversation,
          runState: index < 3 ? "idle" : runState,
          lastSeq: navigationRecords.length,
        },
      };
    });
    const workspace = createConversationWorkspace(
      fakeApi({
        get,
        events: async (_id, range) => ({
          events: navigationRecords.filter((record) =>
            "before" in range ? record.seq < range.before : record.seq > range.after,
          ),
          lastSeq: navigationRecords.length,
          hasMore: false,
        }),
      }),
      controller,
      { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
      () => {
        throw new Error("このテストでは配信へ接続しない");
      },
    );
    const mounted = render(
      <StrictMode>
        <SWRConfig value={{ provider: () => new Map(), revalidateOnFocus: false }}>
          <App
            controller={controller}
            navigation={navigation}
            loadScreen={async (route) =>
              route.kind === "home"
                ? {
                    kind: "ready",
                    title: "一覧",
                    fullWindow: true,
                    content: <InboxPage {...pageOptions(store, controller)} />,
                  }
                : workspace.loadScreen(route)
            }
            renderTree={(route) => (
              <Tree
                store={store}
                route={route}
                terminals={{ open: async () => {} }}
                motion={fullMotion}
                schedule={() => () => {}}
              />
            )}
          />
        </SWRConfig>
      </StrictMode>,
    );
    const editor = (name: string) => lineView(screen.getByRole("region", { name }));
    const enterInboxRow = async () => {
      const row = await screen.findByText(inboxTitle, { exact: true });
      const view = editor("一覧");
      await act(async () => {
        view.dispatch({ selection: { anchor: view.posAtDOM(row) } });
        view.focus();
        fireEvent.keyDown(view.contentDOM, { key: "Enter" });
      });
      expect(path()).toBe(url);
    };
    try {
      await enterInboxRow();
      await screen.findByText("最後の行", { exact: true });
      await openToolGroups();
      await openLine("● Read(a.ts)");
      expect(path()).toBe("/conversations/c1/file?path=a.ts&line=1");
      await screen.findByRole("alert");
      const tree = within(screen.getByRole("region", { name: "mantra" })).getByRole("button", {
        name: "一覧",
      });
      await act(async () => {
        tree.focus();
        fireEvent.keyDown(tree, { key: "o", ctrlKey: true });
      });
      expect(await screen.findByRole("status", { name: "読み込み中" })).toBeVisible();
      expect(path()).toBe(url);
      expect(completedGets).toEqual([1]);
      expect(get).toHaveBeenCalledTimes(2);

      if (cancel === "一覧へ戻る") {
        const home = within(screen.getByRole("region", { name: "mantra" })).getByText("一覧", {
          exact: true,
        });
        expect(home).toBe(tree);
        await act(async () => {
          home.focus();
          fireEvent.keyDown(tree, { key: "Enter" });
        });
        expect(path()).toBe("/");
        if (oldResponse === "通常表示より先") await act(async () => releaseOldGet());
        await enterInboxRow();
      } else if (cancel === "同じURLを開く") {
        await act(async () => controller.navigate(url));
        expect(path()).toBe(url);
        expect(get).toHaveBeenCalledTimes(2);
        await act(async () => releaseOldGet());
      } else if (cancel === "Ctrl+oを続ける") {
        await act(async () => {
          fireEvent.keyDown(tree, { key: "o", ctrlKey: true });
        });
        expect(path()).toBe("/");
        await enterInboxRow();
      } else {
        const traverse = async (direction: "back" | "forward", expectedPath: string) => {
          await act(async () => {
            const changed = new Promise<void>((resolve) => {
              window.addEventListener("popstate", () => resolve(), { once: true });
            });
            window.history[direction]();
            await changed;
          });
          expect(path()).toBe(expectedPath);
        };
        await traverse("back", "/conversations/c1/file?path=a.ts&line=1");
        await traverse("forward", url);
      }

      await screen.findByText("最後の行", { exact: true });
      const cursorLine = () => main().state.doc.lineAt(main().state.selection.main.head).text;
      const sameUrl = cancel === "同じURLを開く";
      expect(completedGets).toEqual(
        sameUrl ? [1, 2] : oldResponse === "通常表示より先" ? [1, 2, 3] : [1, 3],
      );
      expect(cursorLine()).toBe(expected);
      await act(async () => releaseOldGet());
      await flush();
      expect(completedGets).toEqual(
        sameUrl ? [1, 2] : oldResponse === "通常表示より先" ? [1, 2, 3] : [1, 3, 2],
      );
      expect(cursorLine()).toBe(expected);
    } finally {
      await act(async () => {
        mounted.unmount();
        dispose();
        store.dispose();
        releaseOldGet();
        window.history.replaceState(previousState, "", previousUrl);
        window.sessionStorage.clear();
      });
    }
  },
  navigationTestTimeout,
);

function key(view: EditorView, key: string, extra = {}) {
  act(() => {
    fireEvent.keyDown(view.contentDOM, { key, ...extra });
  });
}
function type(view: EditorView, text: string) {
  act(() => {
    const at = view.state.selection.main.head;
    view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length } });
  });
}
function completionRows(): string[] | string | null {
  const window = screen.queryByLabelText("補完の候補");
  const list = window && within(window).queryByRole("listbox");
  if (!list) return window?.textContent ?? null;
  return within(list)
    .getAllByRole("option")
    .map(
      (option) =>
        `${option.getAttribute("aria-selected") === "true" ? ">" : " "}${option.textContent ? [...option.children].map((child) => child.textContent).join(" ") : ""}`,
    );
}
function completionStatus(): string {
  const footer = screen.getByLabelText("補完の候補").lastElementChild!;
  const [count, , note] = [...footer.children].map((child) => child.textContent);
  return note ? `${count}　${note}` : (count ?? "");
}
function fakeClock() {
  const clock = {
    time: 1000,
    timers: new Set<{ at: number; fn: () => void }>(),
    schedule: (fn: () => void, ms: number) => {
      const timer = { at: clock.time + ms, fn };
      clock.timers.add(timer);
      return () => {
        clock.timers.delete(timer);
      };
    },
    async advance(ms: number) {
      const until = clock.time + ms;
      for (;;) {
        const next = [...clock.timers].sort((a, b) => a.at - b.at)[0];
        if (!next || next.at > until) break;
        clock.timers.delete(next);
        clock.time = next.at;
        await act(async () => {
          next.fn();
        });
        await act(async () => {});
      }
      clock.time = until;
    },
  };
  return clock;
}
async function flush() {
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
}
async function openToolGroups() {
  await flush();
  let text = main()
    .state.doc.toString()
    .split("\n")
    .find((line) => line.startsWith("▸ ツールの実行を表示"));
  while (text !== undefined) {
    await openLine(text);
    text = main()
      .state.doc.toString()
      .split("\n")
      .find((line) => line.startsWith("▸ ツールの実行を表示"));
  }
}

async function openLine(text: string) {
  await flush();
  placeLine(text);
  key(main(), "Enter");
  await flush();
}
function placeLine(text: string) {
  const view = main();
  const line = Array.from({ length: view.state.doc.lines }, (_, i) =>
    view.state.doc.line(i + 1),
  ).find((line) => line.text === text || line.text.split("  ")[1] === text)!;
  expect(line).toBeDefined();
  act(() => view.dispatch({ selection: { anchor: line.from } }));
}

describe("会話を開いたときの入力欄", () => {
  const emptyHint = "指示を書いて送ると、AI が作業を始めます。";
  const closedHint = "i で指示を書いて送ると、AI が作業を始めます。";
  const firstMessage = (seq = 1): Event => ({
    seq,
    createdAt: seq,
    type: "user_message",
    payload: { text: "最初の指示", images: [], origin: "developer" },
  });
  it("（US-015）指示をまだ送っていない会話を開くと、入力欄が開いて Insert モードになり、そのまま最初の指示を書いて送れる", async () => {
    const { api, controller } = await mount();
    expect({
      mode: controller.snapshot().mode,
      active: controller.snapshot().active,
      focused: document.activeElement === prompt().contentDOM,
    }).toEqual({ mode: "INSERT", active: "prompt", focused: true });
    type(prompt(), "最初の指示");
    key(prompt(), "Escape");
    key(prompt(), "Enter");
    await flush();
    expect(api.send).toHaveBeenCalledWith("c1", {
      text: "最初の指示",
      images: [],
      mode: "send",
      clientMessageId: "message-id",
    });
  });
  it("（US-015）指示をまだ送っていない会話で入力欄を閉じると、画面を開き直すまで閉じたままになり、開き直すとまた開く", async () => {
    const { controller, session, unmount } = await mount();
    key(prompt(), "Escape");
    key(prompt(), "Escape");
    await flush();
    expect(controller.snapshot().prompt).toBeNull();
    act(() => controller.update({}));
    await flush();
    expect(controller.snapshot().prompt).toBeNull();
    unmount();
    render(<Layout controller={controller} main={<ConversationPage session={session} />} />);
    await flush();
    expect({
      label: controller.snapshot().prompt?.label,
      mode: controller.snapshot().mode,
      focused: document.activeElement === prompt().contentDOM,
    }).toEqual({ label: "指示", mode: "INSERT", focused: true });
  });
  it("（US-015）指示をまだ送っていない会話の画面は、一覧から開き直したときも、Ctrl+o で戻ったときも、入力欄が開いて Insert モードになる", async () => {
    const navigation = createNavigation({ kind: "home" }, () => {});
    const controller = new BufferController({ navigate: navigation.navigate });
    const socket: RealtimeSocket = {
      onopen: null,
      onclose: null,
      onmessage: null,
      onerror: null,
      send() {},
      close() {},
    };
    const workspace = createConversationWorkspace(
      fakeApi(),
      controller,
      { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
      () => socket,
    );
    const stop = workspace.start();
    const home = {
      kind: "ready" as const,
      title: "一覧",
      content: <Buffer side="main" lines={[{ kind: "text", text: "一覧" }]} onReady={() => {}} />,
    };
    render(
      <SWRConfig value={{ provider: () => new Map(), revalidateOnFocus: false }}>
        <App
          controller={controller}
          navigation={navigation}
          loadScreen={async (route) => (route.kind === "home" ? home : workspace.loadScreen(route))}
          connection={workspace.connection}
        />
      </SWRConfig>,
    );
    const opened = async () => {
      await screen.findByRole("region", { name: "予約 API" });
      await flush();
      expect({
        label: controller.snapshot().prompt?.label,
        mode: controller.snapshot().mode,
        focused: document.activeElement === prompt().contentDOM,
      }).toEqual({ label: "指示", mode: "INSERT", focused: true });
    };
    try {
      await act(async () => controller.navigate("/conversations/c1"));
      await opened();
      await act(async () => controller.navigate("/"));
      await flush();
      expect(controller.snapshot().prompt).toBeNull();
      await act(async () => controller.navigate("/conversations/c1"));
      await opened();
      act(() => controller.pushJump("main", 0));
      await act(async () => controller.navigate("/"));
      await flush();
      await act(async () => controller.jumpBack());
      await opened();
    } finally {
      act(() => stop());
    }
  });
  it("（US-015）指示を送ったあとの会話の画面を開くと、入力欄は閉じたままで、i で開く", async () => {
    const { controller } = await mount(fakeApi(), [firstMessage()]);
    expect(controller.snapshot().prompt).toBeNull();
    key(main(), "i");
    expect({
      label: controller.snapshot().prompt?.label,
      mode: controller.snapshot().mode,
    }).toEqual({ label: "指示", mode: "INSERT" });
  });
  it("（US-015）最初の指示を取り消した会話を開くと、入力欄が開いて Insert モードになり、本文の案内は「指示を書いて送ると、AI が作業を始めます。」になる", async () => {
    const { controller } = await mount(fakeApi(), [
      firstMessage(),
      {
        seq: 2,
        createdAt: 2,
        type: "retracted",
        payload: { seq: 1, client_id: "message-id" },
      },
    ]);
    expect({
      label: controller.snapshot().prompt?.label,
      mode: controller.snapshot().mode,
      focused: document.activeElement === prompt().contentDOM,
      text: main().state.doc.toString(),
    }).toEqual({ label: "指示", mode: "INSERT", focused: true, text: emptyHint });
  });
  it.each([
    { state: "開いたまま", close: false, label: "指示" },
    { state: "閉じたまま", close: true, label: null },
  ])(
    "（US-015）指示をまだ送っていない会話の画面を開いているあいだに別の端末が最初の指示を送っても、入力欄は $state",
    async ({ close, label }) => {
      const { controller, session } = await mount();
      if (close) {
        key(prompt(), "Escape");
        key(prompt(), "Escape");
        await flush();
      }
      const promptId = controller.snapshot().promptId;
      act(() => session.receiveEvent(firstMessage()));
      await flush();
      expect({
        label: controller.snapshot().prompt?.label ?? null,
        promptId: controller.snapshot().promptId === promptId,
      }).toEqual({ label, promptId: true });
    },
  );
  it("（US-015）指示をまだ送っていない会話で入力欄を閉じると、本文の案内が「i で指示を書いて送ると、AI が作業を始めます。」になり、入力欄を開くと「指示を書いて送ると、AI が作業を始めます。」になる", async () => {
    const { controller } = await mount();
    expect(main().state.doc.toString()).toBe(emptyHint);
    key(prompt(), "Escape");
    key(prompt(), "Escape");
    await flush();
    expect({ prompt: controller.snapshot().prompt, text: main().state.doc.toString() }).toEqual({
      prompt: null,
      text: closedHint,
    });
    key(main(), "i");
    await flush();
    expect(main().state.doc.toString()).toBe(emptyHint);
  });
  it("（US-024）指示をまだ送っていない会話の画面を開くあいだに押したキーは、開いた入力欄に入らず捨てられる", async () => {
    const navigation = createNavigation({ kind: "home" }, () => {});
    const controller = new BufferController({ navigate: navigation.navigate, now: () => 0 });
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const get = vi.fn(async (): Promise<Snapshot> => {
      await gate;
      return structuredClone(snapshot);
    });
    const socket: RealtimeSocket = {
      onopen: null,
      onclose: null,
      onmessage: null,
      onerror: null,
      send() {},
      close() {},
    };
    const workspace = createConversationWorkspace(
      fakeApi({ get }),
      controller,
      { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
      () => socket,
    );
    const stop = workspace.start();
    const home = {
      kind: "ready" as const,
      title: "一覧",
      content: <Buffer side="main" lines={[{ kind: "text", text: "一覧" }]} onReady={() => {}} />,
    };
    render(
      <SWRConfig value={{ provider: () => new Map(), revalidateOnFocus: false }}>
        <App
          controller={controller}
          navigation={navigation}
          loadScreen={async (route) => (route.kind === "home" ? home : workspace.loadScreen(route))}
          connection={workspace.connection}
        />
      </SWRConfig>,
    );
    try {
      await act(async () => controller.navigate("/conversations/c1"));
      const before = controller.interactionRevision();
      fireEvent.keyDown(document.body, { key: "j" });
      fireEvent.keyDown(document.body, { key: "x" });
      expect(controller.interactionRevision()).toBe(before);
      await act(async () => release());
      await screen.findByRole("region", { name: "予約 API" });
      await flush();
      expect({
        label: controller.snapshot().prompt?.label,
        text: controller.promptText(),
        mode: controller.snapshot().mode,
        focused: document.activeElement === prompt().contentDOM,
      }).toEqual({
        label: "指示",
        text: "",
        mode: "INSERT",
        focused: true,
      });
    } finally {
      act(() => stop());
    }
  });
});

describe("右のウィンドウから開いた入力欄", () => {
  it("右のウィンドウから開いた会話の指示の入力欄は、右のウィンドウを閉じても主のウィンドウの下に残る", async () => {
    const controller = new BufferController({ url: "/conversations/c1" });
    const session = new ConversationSession("c1", fakeApi(), controller, {
      clientId: "tab",
      id: () => "message-id",
      now: () => 1000,
      schedule: () => () => {},
    });
    await session.load();
    act(() =>
      session.receiveEvent({
        seq: 1,
        createdAt: 1,
        type: "assistant_text",
        payload: { text: "前の発言", parent_tool_use_id: null },
      }),
    );
    const rendered = render(
      <Layout
        controller={controller}
        main={<ConversationPage session={session} />}
        right={
          <Buffer side="right" lines={[{ kind: "text", text: "右の本文" }]} onReady={() => {}} />
        }
      />,
    );
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    act(() => controller.focus("right"));
    await act(async () => {
      await controller.run("prompt.open");
    });
    const promptFrame = () =>
      screen.getByRole("textbox", { name: "指示" }).closest(".cm-editor")!.parentElement!
        .parentElement!;
    expect({
      from: controller.promptOpenedFrom(),
      label: controller.snapshot().prompt?.label,
      scope: controller.snapshot().prompt?.scope,
      inRight: screen
        .getByRole("separator", { name: "右のウィンドウの幅" })
        .parentElement!.contains(promptFrame()),
    }).toEqual({ from: "right", label: "指示", scope: "c1", inRight: true });
    act(() => controller.closeRight());
    expect({
      label: controller.snapshot().prompt?.label,
      scope: controller.snapshot().prompt?.scope,
      inMain: rendered.container
        .querySelector("[data-main-window]")!
        .parentElement!.contains(promptFrame()),
      right: screen.queryByRole("separator", { name: "右のウィンドウの幅" }),
    }).toEqual({ label: "指示", scope: "c1", inMain: true, right: null });
  });
});

describe("会話の画面", () => {
  it("題名が空の会話は、ウィンドウの題名に「(題名なし)」を出す", async () => {
    const data = structuredClone(snapshot);
    data.conversation.title = "";
    await mount(fakeApi({ get: async () => structuredClone(data) }));
    expect(screen.getByRole("region", { name: "(題名なし)" })).toBeInTheDocument();
  });

  it.each(
    [false, true].flatMap((closeFirst) => [false, true].map((saved) => ({ closeFirst, saved }))),
  )(
    "預けた指示の配達後も本文を保ち、明示的に送れる (先に閉じる: $closeFirst / 保存済み: $saved)",
    async ({ closeFirst, saved }) => {
      const data = structuredClone(snapshot);
      data.queue = [
        {
          id: "queued",
          text: "預けた本文",
          images: ["img-one"],
          position: 1,
          stockItemId: null,
          clientId: null,
          createdAt: 0,
        },
      ];
      const get = vi.fn(async () => structuredClone(data));
      const send = vi.fn<ConversationApi["send"]>(async () => ({
        result: "delivered",
        queueItem: null,
      }));
      const editQueue = vi.fn<ConversationApi["editQueue"]>(async () => {
        data.queue = [];
        throw new ConversationApiError(404, "not_found", "預かった指示が見つかりません");
      });
      const api = fakeApi({ get, editQueue, send });
      const { controller, session } = await mount(api);
      act(() => main().dispatch({ selection: { anchor: 0 } }));
      await act(async () => controller.run("item.edit"));
      const input = () =>
        EditorView.findFromDOM(
          screen.getByRole("textbox", { name: controller.snapshot().prompt!.label }),
        )!;
      act(() =>
        input().dispatch({
          changes: { from: 0, to: input().state.doc.length, insert: "修正本文" },
        }),
      );
      if (saved)
        await act(async () => {
          await session.saveDraft();
        });
      if (closeFirst) {
        key(input(), "Escape");
        key(input(), "Escape");
        await flush();
      }
      data.queue = [];
      if (!closeFirst) {
        await act(async () => {
          expect(await controller.submitPrompt("修正本文")).toBe(true);
        });
        await flush();
        expect({
          gets: get.mock.calls.length,
          queue: main().state.doc.toString(),
          notice: controller.snapshot().notice,
          text: input().state.doc.toString(),
          images: controller.snapshot().prompt?.images,
          calls: send.mock.calls,
        }).toEqual({
          gets: 2,
          queue: "指示を書いて送ると、AI が作業を始めます。",
          notice: {
            message: "この指示は取り消されました。直した内容を書きかけに戻しました",
            kind: "info",
          },
          text: "修正本文",
          images: 1,
          calls: [],
        });
        key(input(), "Escape");
        key(input(), "Escape");
        await flush();
      }
      key(main(), "i");
      expect(prompt().state.doc.toString()).toBe("修正本文");
      await act(async () => {
        expect(await controller.submitPrompt("修正本文")).toBe(true);
      });
      expect(api.send).toHaveBeenCalledWith("c1", {
        text: "修正本文",
        images: ["img-one"],
        mode: "send",
        clientMessageId: "message-id",
      });
      expect(editQueue.mock.calls).toEqual([
        ["c1", "queued", { text: "修正本文", images: ["img-one"] }],
      ]);
    },
  );
  it.each([
    { mode: "send", imageOnly: false, delayedGet: false },
    { mode: "send", imageOnly: true, delayedGet: true },
    { mode: "interrupt", imageOnly: false, delayedGet: true },
    { mode: "interrupt", imageOnly: true, delayedGet: false },
    { mode: "queue-edit", imageOnly: false, delayedGet: false },
    { mode: "queue-edit", imageOnly: true, delayedGet: true },
    { mode: "queue-only", imageOnly: false, delayedGet: true },
    { mode: "queue-only", imageOnly: true, delayedGet: false },
  ] as const)(
    "$mode : 応答待ちに追記・画像を足しても未送信の版を残す (画像だけ: $imageOnly / 古いGET: $delayedGet)",
    async ({ mode, imageOnly, delayedGet }) => {
      let finish = () => {};
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const data = structuredClone(snapshot);
      data.draft = { text: "送る本文", images: ["img-one"], updatedAt: 10, updatedBy: "other" };
      data.queue = [
        {
          id: "queued",
          text: "送る本文",
          images: ["img-one"],
          position: 1,
          stockItemId: null,
          clientId: null,
          createdAt: 0,
        },
      ];
      const send = vi.fn<ConversationApi["send"]>(async (_id, body) => {
        if (body.text || body.images.length) data.draft = null;
        await pending;
        return { result: "delivered", queueItem: null };
      });
      const editQueue = vi.fn<ConversationApi["editQueue"]>(async () => {
        await pending;
        return {};
      });
      let releaseGet = () => {};
      const oldGet = new Promise<void>((resolve) => {
        releaseGet = resolve;
      });
      let gets = 0;
      const api = fakeApi({
        get: async () => {
          const value = structuredClone(data);
          if (++gets === 2 && delayedGet) await oldGet;
          return value;
        },
        send,
        editQueue,
        saveDraft: async (_id, body) => {
          data.draft =
            body.text || body.images.length
              ? {
                  text: body.text,
                  images: body.images,
                  updatedAt: body.editedAt,
                  updatedBy: body.clientId,
                }
              : null;
          return { draft: data.draft, applied: true };
        },
      });
      const { controller, session } = await mount(api);
      let submission: Promise<unknown>;
      if (mode === "queue-only")
        act(() => {
          submission = controller.run("conversation.queue.send");
        });
      if (mode === "queue-edit") {
        const row = main().state.doc.line(1);
        act(() => main().dispatch({ selection: { anchor: row.from } }));
        await act(async () => controller.run("item.edit"));
      } else key(main(), "i");
      const view = EditorView.findFromDOM(
        screen.getByRole("textbox", { name: controller.snapshot().prompt!.label }),
      )!;
      if (mode !== "queue-only")
        act(() => {
          submission = controller.submitPrompt(view.state.doc.toString(), mode === "interrupt");
        });
      act(() => {
        if (delayedGet)
          session.receive({
            topic: "conversation:c1",
            seq: 0,
            type: "changed",
            payload: { parts: ["draft"] },
          });
        if (!imageOnly)
          view.dispatch({ changes: { from: view.state.doc.length, insert: "に追記" } });
        fireEvent.paste(view.contentDOM, {
          clipboardData: { files: [new File(["image"], "image.png", { type: "image/png" })] },
        });
      });
      await screen.findByText("画像 2 件 (送信時に一緒に送る)", { exact: true });
      await act(async () => {
        if (delayedGet) await session.saveDraft();
        finish();
        await submission;
      });
      await act(async () => {
        releaseGet();
        await oldGet;
      });
      expect({
        text: view.state.doc.toString(),
        images: controller.snapshot().prompt?.images,
        open: controller.snapshot().prompt !== null,
      }).toEqual({ text: imageOnly ? "送る本文" : "送る本文に追記", images: 2, open: true });
      if (mode === "queue-edit") expect(editQueue.mock.calls).toEqual([]);
      else
        expect(send.mock.calls).toEqual([
          [
            "c1",
            {
              text: mode === "queue-only" ? "" : "送る本文",
              images: mode === "queue-only" ? [] : ["img-one"],
              mode: mode === "interrupt" ? "interrupt" : "send",
              clientMessageId: "message-id",
            },
          ],
        ]);
      await act(async () => {
        await session.saveDraft();
      });
      expect(data.draft).toEqual(
        mode === "queue-edit"
          ? { text: "送る本文", images: ["img-one"], updatedAt: 10, updatedBy: "other" }
          : {
              text: imageOnly ? "送る本文" : "送る本文に追記",
              images: ["img-one", "image-1"],
              updatedAt: imageOnly ? 1000 : 1001,
              updatedBy: "tab",
            },
      );
      if (mode === "queue-edit") {
        await act(async () => {
          await controller.submitPrompt(view.state.doc.toString());
        });
        expect(editQueue.mock.calls).toEqual([
          [
            "c1",
            "queued",
            { text: imageOnly ? "送る本文" : "送る本文に追記", images: ["img-one", "image-1"] },
          ],
        ]);
        expect(send.mock.calls).toEqual([]);
      }
    },
  );
  it("届く前の指示だけを送るときは通常の書きかけと画像を送らずに残す", async () => {
    const data = structuredClone(snapshot);
    data.draft = {
      text: "まだ送らない本文",
      images: ["draft-image"],
      updatedAt: 10,
      updatedBy: "other",
    };
    data.queue = [
      {
        id: "queued",
        text: "預けた本文",
        images: [],
        position: 1,
        stockItemId: null,
        clientId: null,
        createdAt: 0,
      },
    ];
    const api = fakeApi({ get: async () => structuredClone(data) });
    const { controller } = await mount(api);
    await act(async () => controller.run("conversation.queue.send"));
    expect(api.send).toHaveBeenCalledWith("c1", {
      text: "",
      images: [],
      mode: "send",
      clientMessageId: "message-id",
    });
    key(main(), "i");
    expect({
      text: prompt().state.doc.toString(),
      images: controller.snapshot().prompt?.images,
    }).toEqual({ text: "まだ送らない本文", images: 1 });
  });
  it("画像を貼ると件数を出し、指示の送信にアップロードした画像を含める", async () => {
    const { api } = await mount();
    key(main(), "i");
    act(() => {
      prompt().dispatch({ changes: { from: 0, insert: "この画像を確認して" } });
      fireEvent.paste(prompt().contentDOM, {
        clipboardData: { files: [new File(["image"], "image.png", { type: "image/png" })] },
      });
    });
    expect(
      await screen.findByText("画像 1 件 (送信時に一緒に送る)", { exact: true }),
    ).toBeInTheDocument();
    key(prompt(), "Escape");
    key(prompt(), "Enter");
    await flush();
    expect(api.send).toHaveBeenCalledWith("c1", {
      text: "この画像を確認して",
      images: ["image-1"],
      mode: "send",
      clientMessageId: "message-id",
    });
  });
  it.each(["create", "edit"] as const)(
    "25行を超える%sの差分はEnterで開き、zcで再び畳める",
    async (change) => {
      const diff: Event = {
        seq: 1,
        createdAt: 0,
        type: "diff",
        payload: {
          tool_use_id: "tool",
          path: "a.ts",
          change,
          content: Array.from({ length: 26 }, (_, index) => `line ${index + 1}`).join("\n") + "\n",
          hunks:
            change === "create"
              ? []
              : [
                  {
                    old_start: 1,
                    old_lines: 0,
                    new_start: 1,
                    new_lines: 26,
                    lines: Array.from({ length: 26 }, (_, index) => `+line ${index + 1}`),
                  },
                ],
          truncated: false,
        },
      };
      await mount(fakeApi(), [diff]);
      await openToolGroups();
      await openLine("残り 16 行 (Enter か zo で開く)");
      expect(main().state.doc.toString()).toBe(
        [
          "▾ ツールの実行を隠す (続き)",
          ...Array.from({ length: 26 }, (_, index) => `${index + 1} +line ${index + 1}`),
        ].join("\n"),
      );
      key(main(), "z");
      key(main(), "c");
      await flush();
      expect(main().state.doc.toString()).toBe(
        [
          "▾ ツールの実行を隠す (続き)",
          ...Array.from({ length: 10 }, (_, index) => `${index + 1} +line ${index + 1}`),
          "1  残り 16 行 (Enter か zo で開く)  ",
        ].join("\n"),
      );
    },
  );
  it("（US-014）PC の会話の差分で、削除した行と追加した行が続くかたまりでは、行の中で変わった語や記号だけが濃い地の色になる", async () => {
    await mount(fakeApi(), [
      {
        seq: 1,
        createdAt: 0,
        type: "diff",
        payload: {
          tool_use_id: "tool",
          path: "a.ts",
          change: "edit",
          hunks: [
            {
              old_start: 1,
              old_lines: 1,
              new_start: 1,
              new_lines: 1,
              lines: ["-在庫は出荷時に減らす。", "+在庫は予約の作成時に引き当て、出荷時に減らす。"],
            },
          ],
          truncated: false,
        },
      },
    ]);
    await openToolGroups();

    expect(diffLineViews()).toEqual([
      {
        text: "1 -在庫は出荷時に減らす。",
        strong: [],
      },
      {
        text: "1 +在庫は予約の作成時に引き当て、出荷時に減らす。",
        strong: ["予約の作成時に引き当て、"],
      },
    ]);
  });
  it("（US-014）共通する語や記号が無いかたまりは行の本文全体が濃い地の色になり、削除した行の語や記号がすべて追加した行に同じ順で残るときは削除した行に濃い部分が出ない", async () => {
    const diff = (lines: string[]): Event => ({
      seq: 1,
      createdAt: 0,
      type: "diff",
      payload: {
        tool_use_id: "tool",
        path: "a.ts",
        change: "edit",
        hunks: [{ old_start: 1, old_lines: 1, new_start: 1, new_lines: 1, lines }],
        truncated: false,
      },
    });
    const first = await mount(fakeApi(), [diff(["-alpha beta", "+gamma delta"])]);
    await openToolGroups();
    const noCommon = diffLineViews();
    first.unmount();

    await mount(fakeApi(), [diff(["-alpha beta", "+alpha x beta"])]);
    await openToolGroups();

    expect({ noCommon, kept: diffLineViews() }).toEqual({
      noCommon: [
        { text: "1 -alpha beta", strong: ["alpha beta"] },
        { text: "1 +gamma delta", strong: ["gamma delta"] },
      ],
      kept: [
        { text: "1 -alpha beta", strong: [] },
        { text: "1 +alpha x beta", strong: ["x "] },
      ],
    });
  });
  it("（US-014）削除した行と追加した行の数が違ってもかたまり全体で比べ、共通の部分に 1 つも選ばれなかった行は行の本文全体が濃い地の色になる", async () => {
    await mount(fakeApi(), [
      {
        seq: 1,
        createdAt: 0,
        type: "diff",
        payload: {
          tool_use_id: "tool",
          path: "a.ts",
          change: "edit",
          hunks: [
            {
              old_start: 1,
              old_lines: 1,
              new_start: 1,
              new_lines: 2,
              lines: ["-alpha beta", "+alpha", "+gamma"],
            },
          ],
          truncated: false,
        },
      },
    ]);
    await openToolGroups();

    expect(diffLineViews()).toEqual([
      { text: "1 -alpha beta", strong: [" beta"] },
      { text: "1 +alpha", strong: [] },
      { text: "2 +gamma", strong: ["gamma"] },
    ]);
  });
  it("（US-014）変わる区切りが 100 を超える組と 5,000 文字を超える行を含む組は行の中を比べず、行の地の色だけになる", async () => {
    const old100 = "あ、".repeat(25);
    const new100 = "い。".repeat(25);
    const long5000 = "a".repeat(5000);
    const long5001 = "a".repeat(5001);
    await mount(fakeApi(), [
      {
        seq: 1,
        createdAt: 0,
        type: "diff",
        payload: {
          tool_use_id: "tool",
          path: "a.ts",
          change: "edit",
          hunks: [
            {
              old_start: 1,
              old_lines: 1,
              new_start: 1,
              new_lines: 1,
              lines: [
                `-${old100}`,
                `+${new100}`,
                " ctx",
                `-${old100}`,
                `+${new100}う`,
                " ctx",
                `-${long5000}`,
                `+${"b".repeat(5000)}`,
                " ctx",
                `-${long5001}`,
                `+${"b".repeat(5001)}`,
              ],
            },
          ],
          truncated: false,
        },
      },
    ]);
    await openToolGroups();
    const views = diffLineViews();

    expect(views.map(({ strong }) => strong.map((part) => part.length))).toEqual([
      [50],
      [50],
      [],
      [],
      [],
      [],
      [5000],
      [5000],
      [],
      [],
      [],
    ]);
  });

  it("まとまりの要約の行で zo を押しても、中の差分を開かない", async () => {
    await mount(fakeApi(), [
      {
        seq: 1,
        createdAt: 0,
        type: "diff",
        payload: {
          tool_use_id: "tool",
          path: "a.ts",
          change: "create",
          content: Array.from({ length: 26 }, (_, index) => `line ${index + 1}`).join("\n"),
          hunks: [],
          truncated: false,
        },
      },
    ]);
    await flush();
    const view = main();
    act(() => view.dispatch({ selection: { anchor: view.state.doc.line(1).from } }));
    key(view, "z");
    key(view, "o");
    await flush();
    expect(main().state.doc.toString()).toBe("▸ ツールの実行を表示 (続き)");
    await openToolGroups();
    expect(main().state.doc.toString().split("\n").at(-1)).toBe(
      "1  残り 16 行 (Enter か zo で開く)  ",
    );
  });
  it.each(["", "\nさらに指示"])(
    "届く前の指示の取消は書きかけへ追加し、u は戻した分だけを除く (追加編集: %s)",
    async (extra) => {
      const queued = {
        id: "queue-1",
        text: "後の指示",
        images: ["queued-image"],
        position: 1,
        stockItemId: null,
        clientId: null,
        createdAt: 0,
      };
      const api = persistentQueueApi(queued, {
        text: "書きかけ",
        images: ["draft-image"],
        updatedAt: 10,
        updatedBy: "other",
      });
      const { controller } = await mount(api);
      const view = main();
      const row = Array.from({ length: view.state.doc.lines }, (_, i) =>
        view.state.doc.line(i + 1),
      ).find((line) => line.text === "届く前の指示: 後の指示")!;
      act(() => view.dispatch({ selection: { anchor: row.from } }));
      key(view, "d");
      key(view, "d");
      await flush();
      key(view, "i");
      expect(prompt().state.doc.toString()).toBe("書きかけ\n\n後の指示");
      if (extra)
        act(() =>
          prompt().dispatch({ changes: { from: prompt().state.doc.length, insert: extra } }),
        );
      key(prompt(), "Escape");
      key(prompt(), "Escape");
      await flush();
      key(view, "u");
      await flush();
      await waitFor(() =>
        expect(api.send).toHaveBeenCalledWith("c1", {
          text: "後の指示",
          images: ["queued-image"],
          mode: "send",
          clientMessageId: "message-id",
          preserveDraft: true,
          restoreDraft: {
            expected: {
              text: `書きかけ\n\n後の指示${extra}`,
              images: ["draft-image", "queued-image"],
              updatedAt: extra ? 1001 : 1000,
              updatedBy: extra ? "tab" : "other",
            },
            replacement: {
              text: `書きかけ${extra}`,
              images: ["draft-image"],
              updatedAt: extra ? 1002 : 1001,
              updatedBy: "tab",
            },
          },
        }),
      );
      expect((await api.get("c1")).draft?.text).toBe(`書きかけ${extra}`);
      expect(controller.snapshot().prompt).toBeNull();
    },
  );
  it("（US-014）Read の実行行で Enter を押すと、結果を開閉したあとも対象を開く", async () => {
    const { controller } = await mount(fakeApi(), [
      {
        seq: 1,
        createdAt: 0,
        type: "tool_use",
        payload: {
          tool_use_id: "tool",
          name: "Read",
          input: { file_path: "/project/src/a.ts" },
          parent_tool_use_id: null,
        },
      },
      {
        seq: 2,
        createdAt: 0,
        type: "tool_result",
        payload: {
          tool_use_id: "tool",
          is_error: false,
          content: "結果",
          truncated: false,
          bytes: 0,
        },
      },
    ]);
    await openToolGroups();
    await openLine("  ▸ 結果を表示 (1 行)");
    await openLine("  ▾ 結果を隠す (1 行)");
    expect(main().state.doc.toString()).toBe(
      ["▾ ツールの実行を隠す (1 件)", "● Read(src/a.ts)", "  ▸ 結果を表示 (1 行)"].join("\n"),
    );
    const navigate = vi.fn();
    controller.options.navigate = navigate;
    await openLine(main().state.doc.line(2).text);
    expect(navigate).toHaveBeenCalledWith("/conversations/c1/file?path=src%2Fa.ts&line=1");
  });
  it("（US-025）i で入力を開き、Normal の Esc で閉じても書きかけが残り、メッセージを出さず、Normal の Enter で送れる", async () => {
    const { api, controller } = await mount();
    key(main(), "i");
    act(() => prompt().dispatch({ changes: { from: 0, insert: "作業を頼む" } }));
    key(prompt(), "Escape");
    key(prompt(), "Escape");
    await flush();
    expect(api.saveDraft).toHaveBeenCalledWith("c1", {
      text: "作業を頼む",
      images: [],
      clientId: "tab",
      editedAt: 1000,
    });
    expect(controller.snapshot().notice).toBeNull();
    key(main(), "i");
    expect(prompt().state.doc.toString()).toBe("作業を頼む");
    key(prompt(), "Escape");
    key(prompt(), "Enter");
    await flush();
    expect(api.send).toHaveBeenCalledWith("c1", {
      text: "作業を頼む",
      images: [],
      mode: "send",
      clientMessageId: "message-id",
    });
    expect(controller.snapshot().prompt).toBeNull();
  });
  it("復帰の応答を待つ間に書きかけを残して入力欄を閉じると、預け直しが確定したあとに保存することを知らせる", async () => {
    const send = deferred<MessageResult>();
    const api = persistentQueueApi(
      {
        id: "queue-1",
        text: "後の指示",
        images: [],
        position: 1,
        stockItemId: null,
        clientId: null,
        createdAt: 0,
      },
      { text: "書きかけ", images: [], updatedAt: 10, updatedBy: "other" },
    );
    api.send = vi.fn<ConversationApi["send"]>(() => send.promise);
    const { controller } = await mount(api);
    const view = main();
    const row = Array.from({ length: view.state.doc.lines }, (_, i) =>
      view.state.doc.line(i + 1),
    ).find((line) => line.text === "届く前の指示: 後の指示")!;
    act(() => view.dispatch({ selection: { anchor: row.from } }));
    key(view, "d");
    key(view, "d");
    await flush();
    key(main(), "i");
    act(() => controller.focus("main"));
    key(main(), "u");
    await flush();
    act(() => controller.focus("prompt"));
    key(prompt(), "Escape");
    key(prompt(), "Escape");
    await flush();
    expect(controller.snapshot().notice).toEqual({
      message: "書きかけは預け直しが確定したあとに保存します。",
      kind: "info",
    });
    await act(async () => send.resolve({ result: "delivered", queueItem: null }));
    await flush();
  });
  it("（US-046）/ の候補は名前に絞る語を含むスキルを説明の一行目と並べ、Tab で選んだスキルを書いた文字列のまま送る", async () => {
    const { api } = await mount();
    key(main(), "i");
    act(() => prompt().dispatch({ changes: { from: 0, insert: "/de" }, selection: { anchor: 3 } }));
    expect(completionRows()).toEqual([">/dev-spec 設計を進める"]);
    key(prompt(), "Tab");
    key(prompt(), "Escape");
    key(prompt(), "Enter");
    await flush();
    expect(api.send).toHaveBeenCalledWith("c1", {
      text: "/dev-spec ",
      images: [],
      mode: "send",
      clientMessageId: "message-id",
    });
  });
  it("入力欄を開いたときのスキルの一覧の問い合わせ直しが Ctrl+n の後に届いても、選んだ行のまま Enter でそのスキルを入れる", async () => {
    let release = () => {};
    let hold = false;
    const commands = vi.fn<ConversationApi["commands"]>(async () => {
      if (hold)
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      return { commands: skillList, loading: false };
    });
    await mount(fakeApi({ commands }));
    key(prompt(), "Escape");
    key(prompt(), "Escape");
    await flush();
    hold = true;
    key(main(), "i");
    type(prompt(), "/");
    const before = completionRows();
    key(prompt(), "n", { ctrlKey: true });
    const moved = completionRows();
    await act(async () => release());
    const after = completionRows();
    key(prompt(), "Enter");
    expect({ before, moved, after, text: prompt().state.doc.toString() }).toEqual({
      before: [">/dev-spec 設計を進める", " /review レビューする"],
      moved: [" /dev-spec 設計を進める", ">/review レビューする"],
      after: [" /dev-spec 設計を進める", ">/review レビューする"],
      text: "/review ",
    });
  });
  it("本文の途中の / の語にはスキルの候補を出さず、Enter で改行する", async () => {
    await mount();
    key(main(), "i");
    type(prompt(), "直して /de");
    await flush();
    const rows = completionRows();
    key(prompt(), "Enter");
    expect({ rows, text: prompt().state.doc.toString() }).toEqual({
      rows: null,
      text: "直して /de\n",
    });
  });
  it("（US-082）@ に続けてファイルの名前の一部を打つと、作業ディレクトリのファイルが並び、Ctrl+n / Ctrl+p で選んで Enter で @<パス> を入れ、空白を含むパスは引用符で囲む", async () => {
    const files = vi.fn<ConversationApi["files"]>(async () => ({
      files: ["src/order/confirm.ts", "src/old/docs/c.ts", "docs/設計 メモ.md"],
      truncated: false,
    }));
    await mount(fakeApi({ files }));
    key(main(), "i");
    type(prompt(), "直して @odc");
    await flush();
    const listed = completionRows();
    key(prompt(), "n", { ctrlKey: true });
    const moved = completionRows();
    key(prompt(), "p", { ctrlKey: true });
    key(prompt(), "p", { ctrlKey: true });
    key(prompt(), "Enter");
    type(prompt(), "と @設計");
    key(prompt(), "Enter");
    expect({
      listed,
      moved,
      text: prompt().state.doc.toString(),
      loaded: files.mock.calls,
    }).toEqual({
      listed: [">src/old/docs/c.ts ", " src/order/confirm.ts "],
      moved: [" src/old/docs/c.ts ", ">src/order/confirm.ts "],
      text: '直して @src/order/confirm.ts と @"docs/設計 メモ.md" ',
      loaded: [["c1"]],
    });
  });
  it.each([
    {
      name: "一覧を読めないと、読み込み中の案内のあと失敗の案内を出し、次に打ったときに読み直す",
      files: [
        new ConversationApiError(503, "runner_unavailable", "サーバーにつながりません"),
        { files: ["src/a.ts"], truncated: false },
      ],
      shown: [
        "ファイルを読み込んでいます…",
        "ファイルの一覧を読み込めませんでした: サーバーにつながりません",
        ["src/a.ts"],
      ],
    },
    {
      name: "20,000 件で切れた一覧では、下の段に先頭から探していると出す",
      files: [{ files: ["src/a.ts"], truncated: true }],
      shown: [
        "ファイルを読み込んでいます…",
        "1 件　ファイルが多いため、先頭の 20,000 件から探しています",
        ["src/a.ts"],
      ],
    },
  ])("@ の語のファイルの一覧: $name", async ({ files, shown }) => {
    const responses = [...files];
    let release = () => {};
    const list = vi.fn<ConversationApi["files"]>(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      const next = responses.shift()!;
      if (next instanceof Error) throw next;
      return next;
    });
    const { controller } = await mount(fakeApi({ files: list }));
    key(main(), "i");
    type(prompt(), "@");
    const loading = completionRows();
    await act(async () => release());
    const settled = typeof completionRows() === "string" ? completionRows() : completionStatus();
    type(prompt(), "a");
    await act(async () => release());
    expect({
      rows: [loading, settled, completionRows()],
      notice: controller.snapshot().notice,
    }).toEqual({
      rows: [shown[0], shown[1], (shown[2] as string[]).map((path) => `>${path} `)],
      notice: null,
    });
  });
  it("（US-082）@~/ のようにパスで書き始めると、そのディレクトリの直下が並び、ディレクトリを Enter で入れると空白を置かずに中が並び、ファイルは @<パス> で、空白を含むディレクトリは引用符で囲んで入れる", async () => {
    const listings: Record<string, Awaited<ReturnType<ConversationApi["directory"]>>> = {
      "~/": {
        entries: [
          { name: "srv.log", directory: false },
          { name: "src", directory: true },
          { name: "docs", directory: true },
        ],
        truncated: false,
        status: "listed",
      },
      "~/src/": {
        entries: [
          { name: "shop-web", directory: true },
          { name: "my notes", directory: true },
          { name: "app.ts", directory: false },
        ],
        truncated: false,
        status: "listed",
      },
    };
    const directory = vi.fn<ConversationApi["directory"]>(async (_id, path) => listings[path]!);
    const files = vi.fn<ConversationApi["files"]>(async () => ({ files: [], truncated: false }));
    await mount(fakeApi({ directory, files }));
    key(main(), "i");
    type(prompt(), "直して @~/sr");
    await flush();
    const listed = completionRows();
    key(prompt(), "Enter");
    const entered = prompt().state.doc.toString();
    await flush();
    const inside = completionRows();
    key(prompt(), "Enter");
    type(prompt(), "と @~/src/my");
    key(prompt(), "Enter");
    expect({
      listed,
      entered,
      inside,
      text: prompt().state.doc.toString(),
      loaded: directory.mock.calls,
      files: files.mock.calls,
    }).toEqual({
      listed: [">~/src/ ", " ~/srv.log "],
      entered: "直して @~/src/",
      inside: [">~/src/app.ts ", " ~/src/my notes/ ", " ~/src/shop-web/ "],
      text: '直して @~/src/app.ts と @"~/src/my notes/" ',
      loaded: [
        ["c1", "~/"],
        ["c1", "~/src/"],
      ],
      files: [],
    });
  });
  it.each([
    {
      name: "読めないと失敗の案内を出し、覚えずに次に打ったときに読み直す",
      responses: [
        new ConversationApiError(503, "runner_unavailable", "サーバーにつながりません"),
        { entries: [{ name: "a.ts", directory: false }], truncated: false, status: "listed" },
      ],
      settled: "ファイルの一覧を読み込めませんでした: サーバーにつながりません",
      after: [">~/src/a.ts "],
      calls: ["~/src/", "~/src/"],
    },
    {
      name: "5,000 件で切れた中身では、下の段に先頭から探していると出す",
      responses: [
        { entries: [{ name: "a.ts", directory: false }], truncated: true, status: "listed" },
      ],
      settled: "1 件　項目が多いため、名前の順の先頭 5,000 件から探しています",
      after: [">~/src/a.ts "],
      calls: ["~/src/"],
    },
    {
      name: "読む権限が無いか読み切れないディレクトリでは、読めない案内を出す",
      responses: [{ entries: [], truncated: false, status: "unreadable" }],
      settled: "ディレクトリを読めません: ~/src/",
      after: "ディレクトリを読めません: ~/src/",
      calls: ["~/src/"],
    },
    {
      name: "無いディレクトリでは、ウィンドウを出さない",
      responses: [{ entries: [], truncated: false, status: "missing" }],
      settled: null,
      after: null,
      calls: ["~/src/"],
    },
  ] as const)(
    "@ の語のパスのディレクトリの中: $name",
    async ({ responses, settled, after, calls }) => {
      const queue = [...responses];
      let release = () => {};
      const directory = vi.fn<ConversationApi["directory"]>(async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        const next = queue.shift()!;
        if (next instanceof Error) throw next;
        return { ...next, entries: [...next.entries] };
      });
      const { controller } = await mount(fakeApi({ directory }));
      key(main(), "i");
      type(prompt(), "@~/src/");
      const loading = completionRows();
      await act(async () => release());
      const rows = completionRows();
      const shown = Array.isArray(rows) ? completionStatus() : rows;
      type(prompt(), "a");
      await act(async () => release());
      expect({
        rows: [loading, shown, completionRows()],
        calls: directory.mock.calls.map(([, path]) => path),
        notice: controller.snapshot().notice,
      }).toEqual({
        rows: ["ファイルを読み込んでいます…", settled, after],
        calls,
        notice: null,
      });
    },
  );
  it("@ の語を打ち終えたあいだにファイルの一覧の失敗が届くと、次に @ を打ったときに読み直して候補を並べる", async () => {
    const responses: (Error | { files: string[]; truncated: boolean })[] = [
      new ConversationApiError(503, "runner_unavailable", "サーバーにつながりません"),
      { files: ["src/a.ts"], truncated: false },
    ];
    let release = () => {};
    const list = vi.fn<ConversationApi["files"]>(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      const next = responses.shift()!;
      if (next instanceof Error) throw next;
      return next;
    });
    await mount(fakeApi({ files: list }));
    key(main(), "i");
    type(prompt(), "@");
    type(prompt(), " ");
    await act(async () => release());
    type(prompt(), "@");
    const reloading = completionRows();
    await act(async () => release());
    expect({ reloading, listed: completionRows(), calls: list.mock.calls.length }).toEqual({
      reloading: "ファイルを読み込んでいます…",
      listed: [">src/a.ts "],
      calls: 2,
    });
  });
  it("スキルの一覧が読み込み中のあいだは案内を出し、1 秒後の問い合わせで一覧が届くと候補を並べる", async () => {
    const clock = fakeClock();
    const commands = vi.fn<ConversationApi["commands"]>(async () =>
      clock.time < 3000 ? { commands: [], loading: true } : { commands: skillList, loading: false },
    );
    await mount(fakeApi({ commands }), [], clock.schedule, () => clock.time);
    key(main(), "i");
    type(prompt(), "/");
    await flush();
    const loading = completionRows();
    await clock.advance(1000);
    const before = completionRows();
    await clock.advance(1000);
    expect({ loading, before, after: completionRows() }).toEqual({
      loading: "スキルを読み込んでいます…",
      before: "スキルを読み込んでいます…",
      after: [">/dev-spec 設計を進める", " /review レビューする"],
    });
  });
  it("スキルの一覧が 30 秒たっても読み込み中なら、問い合わせをやめて失敗の案内を出す", async () => {
    const clock = fakeClock();
    const commands = vi.fn<ConversationApi["commands"]>(async () => ({
      commands: [],
      loading: true,
    }));
    await mount(fakeApi({ commands }), [], clock.schedule, () => clock.time);
    key(main(), "i");
    type(prompt(), "/");
    await flush();
    const asked = commands.mock.calls.length;
    await clock.advance(29_000);
    const before = completionRows();
    await clock.advance(1_000);
    const after = completionRows();
    await clock.advance(5_000);
    expect({ before, after, asked: commands.mock.calls.length - asked }).toEqual({
      before: "スキルを読み込んでいます…",
      after: "スキルの一覧を読み込めませんでした: 30 秒たっても届きませんでした",
      asked: 30,
    });
  });
  it("スキルの一覧の問い合わせが失敗したら、/ の語のウィンドウに message を出し、お知らせは出さない", async () => {
    const { controller } = await mount(
      fakeApi({
        commands: async () => {
          throw new ConversationApiError(
            500,
            "commands_failed",
            "スキルの一覧を読み込めませんでした: ログインが切れています",
          );
        },
      }),
    );
    key(main(), "i");
    type(prompt(), "/");
    await flush();
    expect({ rows: completionRows(), notice: controller.snapshot().notice }).toEqual({
      rows: "スキルの一覧を読み込めませんでした: ログインが切れています",
      notice: null,
    });
  });
  it("会話を開いたときのスキルの一覧の問い合わせが失敗しても、入力欄を開くと問い合わせ直して候補を並べる", async () => {
    let failing = true;
    await mount(
      fakeApi({
        commands: async () => {
          if (failing)
            throw new ConversationApiError(
              500,
              "commands_failed",
              "スキルの一覧を読み込めませんでした: ログインが切れています",
            );
          return { commands: skillList, loading: false };
        },
      }),
    );
    failing = false;
    key(prompt(), "Escape");
    key(prompt(), "Escape");
    await flush();
    key(main(), "i");
    type(prompt(), "/");
    await flush();
    expect(completionRows()).toEqual([">/dev-spec 設計を進める", " /review レビューする"]);
  });
  it("（US-015）503 の送信失敗で本文と未送信の理由が入力欄に残る", async () => {
    const api = fakeApi({
      send: createConversationApi(
        async () =>
          new Response(
            JSON.stringify({
              error: { code: "runner_unavailable", message: "ランナーにつながりません" },
            }),
            { status: 503 },
          ),
      ).send,
    });
    await mount(api);
    key(main(), "i");
    act(() => prompt().dispatch({ changes: { from: 0, insert: "残す指示" } }));
    key(prompt(), "Escape");
    key(prompt(), "Enter");
    await flush();
    expect(prompt().state.doc.toString()).toBe("残す指示");
    expect(
      screen.getByText("未送信: ランナーにつながりません", { exact: true }),
    ).toBeInTheDocument();
  });
  it.each([
    { connection: "初回の購読", later: false, expected: "one\n" },
    { connection: "最初の文字が届く前の再購読", later: true, expected: "one plus\n" },
    { connection: "ランナーだけが切断", later: true, expected: "one plus\n" },
    { connection: "切断中に前の発言が確定", later: false, expected: "one\n" },
  ])(
    "同じ節が並んで確定しても、検索して選んだ行の続きまでコピーする ($connection)",
    async ({ connection, later, expected }) => {
      const { session, controller } = await mount();
      const write = vi.fn(async (_text: string) => {});
      controller.options.clipboard = { secure: true, write, fallback: vi.fn(), notify: vi.fn() };
      const partial = "<details>\n<summary>Results</summary>\none";
      await act(async () => {
        session.breakReply();
        const runner = (connected: boolean) =>
          session.receive({ topic: "app", type: "runner", seq: 1, payload: { connected } });
        runner(true);
        if (connection === "ランナーだけが切断" || connection === "切断中に前の発言が確定") {
          runner(false);
          if (!later)
            session.receiveEvent({
              seq: 1,
              createdAt: 0,
              type: "assistant_text",
              payload: { text: "前の発言", parent_tool_use_id: null },
            });
          runner(true);
        } else if (later) {
          session.connection(true);
          session.breakReply();
        }
        session.delta(partial);
      });
      await flush();
      const view = main();
      key(view, "/");
      await flush();
      const input = view.dom.querySelector(".cm-vim-panel input")!;
      fireEvent.input(input, { target: { value: "one" } });
      fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
      key(view, "V");
      act(() =>
        session.receiveEvent({
          seq: session.receivedThrough() + 1,
          createdAt: 0,
          type: "assistant_text",
          payload: {
            text: partial + "\n</details>\n\n" + partial + " plus\n</details>\nmore",
            parent_tool_use_id: null,
          },
        }),
      );
      await flush();
      const expanded = [...view.contentDOM.querySelectorAll("button[data-md-fold]")].map((button) =>
        button.getAttribute("aria-expanded"),
      );
      await act(async () => key(view, "y"));
      expect(expanded).toEqual(later ? ["false", "true"] : ["true", "false"]);
      expect(write.mock.calls).toEqual([[expected]]);
    },
  );

  it.each(["切断の表示後", "切断が表示される前"])(
    "%sに復帰し、開いた節の前に見出しも本文も同じ節が補われても、元の節だけが開く",
    async (timing) => {
      const { session } = await mount();
      const intro = "Intro\n".repeat(9);
      const section = "<details>\n<summary>Results</summary>\none\n</details>\n";
      act(() => {
        session.delta(intro);
        if (timing === "切断の表示後") session.connection(false);
        session.connection(true);
        if (timing === "切断が表示される前") session.breakReply();
        session.delta(section);
      });
      await flush();
      fireEvent.click(main().contentDOM.querySelector("button[data-md-fold]")!);
      act(() =>
        session.receiveEvent({
          seq: 1,
          createdAt: 0,
          type: "assistant_text",
          payload: { text: intro + section + section, parent_tool_use_id: null },
        }),
      );
      await flush();
      expect(
        [...main().contentDOM.querySelectorAll("button[data-md-fold]")].map((button) =>
          button.getAttribute("aria-expanded"),
        ),
      ).toEqual(["false", "true"]);
      expect(getCM(main())?.getCursor()).toEqual({ line: 14, ch: 9 });
    },
  );

  it("（US-014）delta を末尾へ逐次追加し、保存した発言が届くと一度だけ表示し、番の終わりでも消す", async () => {
    const { session } = await mount();
    act(() => {
      session.receive({
        topic: "conversation:c1",
        seq: 0,
        type: "delta",
        payload: { text: "調べ" },
      });
      session.receive({
        topic: "conversation:c1",
        seq: 0,
        type: "delta",
        payload: { text: "ています" },
      });
    });
    await flush();
    expect(main().state.doc.toString()).toBe("調べています");
    act(() => session.delta("\n**太字**\n次"));
    await flush();
    expect(
      [...main().contentDOM.querySelectorAll(".cm-file-strong")].map((el) => el.textContent),
    ).toEqual(["太字"]);
    act(() =>
      session.receiveEvent({
        seq: 1,
        createdAt: 0,
        type: "assistant_text",
        payload: { text: "調べました", parent_tool_use_id: null },
      }),
    );
    await flush();
    expect(main().state.doc.toString()).toBe("調べました");
    act(() => session.delta("続き"));
    await flush();
    expect(main().state.doc.toString()).toBe("調べました\n続き");
    act(() =>
      session.receiveEvent({
        seq: 2,
        createdAt: 0,
        type: "turn_end",
        payload: {
          subtype: "success",
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
          duration_ms: 0,
          permission_denials: 0,
        },
      }),
    );
    await flush();
    expect(main().state.doc.toString()).toBe("調べました");
  });
  it("（US-014）ツールの結果の画像を並びに出し、読み込めない画像は見つからないと出し、2 件目の行で Enter を押すと結果の画像の並びの 2 件目からモーダルに出す", async () => {
    const urls = ["A", "B"].map(
      (id) => `/api/conversations/c1/images/01J000000000000000000000${id}0`,
    );
    const opened = vi.spyOn(window, "open").mockImplementation(() => null);
    onTestFinished(() => opened.mockRestore());
    const { controller } = await mount(
      fakeApi({
        events: async () => ({
          events: [
            {
              seq: 1,
              createdAt: 0,
              type: "tool_use",
              payload: {
                tool_use_id: "t",
                name: "take_screenshot",
                input: {},
                parent_tool_use_id: null,
              },
            },
            {
              seq: 2,
              createdAt: 0,
              type: "tool_result",
              payload: {
                tool_use_id: "t",
                is_error: false,
                content: "Took a screenshot.",
                truncated: false,
                bytes: 18,
                images: ["A", "B"].map((id) => ({
                  id: `01J000000000000000000000${id}0`,
                  media_type: "image/png",
                })),
              },
            },
          ],
          lastSeq: 2,
          hasMore: false,
        }),
      }),
    );
    expect(screen.queryByRole("img", { name: "画像 1 / 2" })).toBeNull();
    await openToolGroups();
    await openLine("  ▸ 結果を表示 (1 行・画像 2 件)");
    const image = screen.getByRole("img", { name: "画像 1 / 2" });
    expect(image).toHaveAttribute("src", urls[0]);
    act(() => {
      fireEvent.error(image);
    });
    expect(screen.getByText("画像が見つかりません", { exact: true })).toBeVisible();
    await openLine("     画像 2 / 2");
    expect({ modal: controller.snapshot().imageModal, opened: opened.mock.calls }).toEqual({
      modal: { urls, index: 1 },
      opened: [],
    });
  });
  it("（US-047）発言の画像を本文の後の並びに畳まずに出し、画像 2 件の 2 件目の行で Enter を押すと発言の画像の並びの 2 件目からモーダルに出す", async () => {
    const urls = ["A", "B"].map(
      (id) => `/api/conversations/c1/images/01J000000000000000000000${id}0`,
    );
    const opened = vi.spyOn(window, "open").mockImplementation(() => null);
    onTestFinished(() => opened.mockRestore());
    const { controller } = await mount(
      fakeApi({
        events: async () => ({
          events: [
            {
              seq: 1,
              createdAt: 0,
              type: "user_message",
              payload: {
                text: "ここを直して",
                images: ["A", "B"].map((id) => ({
                  path: `images/c1/01J000000000000000000000${id}0.png`,
                  media_type: "image/png",
                })),
                origin: "developer",
              },
            },
          ],
          lastSeq: 1,
          hasMore: false,
        }),
      }),
    );
    await flush();
    expect(screen.getByRole("img", { name: "画像 2 / 2" })).toHaveAttribute("src", urls[1]);
    await openLine("画像 2 / 2");
    expect({ modal: controller.snapshot().imageModal, opened: opened.mock.calls }).toEqual({
      modal: { urls, index: 1 },
      opened: [],
    });
  });
  it("（US-077）画像の記法がある行で Enter を押すと、その画像が画面に重ねたモーダルに大きく出て、Ctrl+h / Ctrl+l で同じ発言かファイルのほかの画像に替わる", async () => {
    const local = (path: string) => `/api/local-images?path=${encodeURIComponent(path)}`;
    const text = (seq: number, body: string): Event => ({
      seq,
      createdAt: 0,
      type: "assistant_text",
      payload: { text: body, parent_tool_use_id: null },
    });
    const { controller } = await mount(
      fakeApi({
        events: async () => ({
          events: [
            text(
              1,
              "変更前 ![前](/tmp/before.png)\n\n| 画面 |\n| --- |\n| ![表](docs/cell.png) |\n\n変更後 ![後](/tmp/after.png)",
            ),
            text(2, "別の発言 ![別](/tmp/other.png)"),
          ],
          lastSeq: 2,
          hasMore: false,
        }),
      }),
    );
    const urls = [
      local("/tmp/before.png"),
      "/api/conversations/c1/files/image?path=docs%2Fcell.png",
      local("/tmp/after.png"),
    ];
    const view = main();
    const lineOf = (start: string) =>
      Array.from({ length: view.state.doc.lines }, (_, i) => view.state.doc.line(i + 1)).find(
        (line) => line.text.startsWith(start),
      )!;
    const frame = (alt: string) =>
      view.contentDOM.querySelector(`.cm-md-images img[alt="${alt}"]`)!.parentElement!;

    await openLine(lineOf("変更後").text);
    const entered = controller.snapshot().imageModal;
    key(view, "h", { ctrlKey: true });
    const previous = controller.snapshot().imageModal?.index;
    key(view, "l", { ctrlKey: true });
    expect({ entered, previous, next: controller.snapshot().imageModal?.index }).toEqual({
      entered: { urls, index: 2, descriptions: ["前", "表", "後"] },
      previous: 1,
      next: 2,
    });
    act(() => controller.closeImageModal());

    const cellImage = () =>
      view.contentDOM.querySelector<HTMLImageElement>('.cm-md-cell-image img[alt="表"]')!;
    Object.defineProperty(cellImage(), "naturalWidth", { value: 64 });
    Object.defineProperty(cellImage(), "naturalHeight", { value: 32 });
    act(() => {
      fireEvent.load(cellImage());
    });
    await flush();
    act(() => {
      fireEvent.doubleClick(cellImage());
    });
    expect(controller.snapshot().imageModal).toEqual({
      urls,
      index: 1,
      descriptions: ["前", "表", "後"],
    });
    act(() => controller.closeImageModal());
    act(() => {
      fireEvent.click(cellImage());
    });
    expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe(
      "| ![表](docs/cell.png) |",
    );

    act(() => {
      fireEvent.click(frame("前"));
    });
    expect({
      line: view.state.doc.lineAt(view.state.selection.main.head).text,
      modal: controller.snapshot().imageModal,
    }).toEqual({ line: lineOf("変更前").text, modal: null });

    act(() => {
      fireEvent.doubleClick(frame("前"));
    });
    expect(controller.snapshot().imageModal).toEqual({
      urls,
      index: 0,
      descriptions: ["前", "表", "後"],
    });
    act(() => controller.closeImageModal());

    act(() => {
      fireEvent.error(frame("前").querySelector("img")!);
    });
    await openLine(lineOf("変更前").text);
    const failedLine = controller.snapshot().imageModal;
    await openLine(lineOf("変更後").text);
    expect({ failedLine, after: controller.snapshot().imageModal }).toEqual({
      failedLine: null,
      after: { urls: urls.slice(1), index: 1, descriptions: ["表", "後"] },
    });
  });
  it("（US-047）発言の画像の並びにもあなたの帯を付けて並びの下で角を丸め、ツールの結果の画像の並びには付けない", async () => {
    await mount(
      fakeApi({
        events: async () => ({
          events: [
            {
              seq: 1,
              createdAt: 0,
              type: "user_message",
              payload: {
                text: "ここを直して",
                images: [
                  { path: "images/c1/01J0000000000000000000000A.png", media_type: "image/png" },
                  { path: "images/c1/01J0000000000000000000000B.png", media_type: "image/png" },
                ],
                origin: "developer",
              },
            },
            {
              seq: 2,
              createdAt: 0,
              type: "tool_use",
              payload: {
                tool_use_id: "t",
                name: "take_screenshot",
                input: {},
                parent_tool_use_id: null,
              },
            },
            {
              seq: 3,
              createdAt: 0,
              type: "tool_result",
              payload: {
                tool_use_id: "t",
                is_error: false,
                content: "",
                truncated: false,
                bytes: 0,
                images: [{ id: "01J0000000000000000000000C", media_type: "image/png" }],
              },
            },
          ],
          lastSeq: 3,
          hasMore: false,
        }),
      }),
    );
    await openToolGroups();
    await openLine("  ▸ 結果を表示 (画像 1 件)");
    const row = (name: string) => screen.getByRole("img", { name }).closest(".cm-line")!;
    const bands = (name: string, classes: string[]) =>
      classes.filter((band) => row(name).classList.contains(band));
    expect({
      sent: ["画像 1 / 2", "画像 2 / 2"].map((name) => bands(name, ["cm-band-you"])),
      result: bands("画像 1 / 1", ["cm-band-you", "cm-band-ai"]),
      sameRow: row("画像 1 / 2") === row("画像 2 / 2"),
    }).toEqual({
      sent: [["cm-band-you"], ["cm-band-you"]],
      result: ["cm-band-ai"],
      sameRow: true,
    });
  });
  it("（US-014）ツールの結果の画像の並びは結果の行の 2 文字分の字下げにそろえ、送った画像の並びには字下げを付けない", async () => {
    await mount(
      fakeApi({
        events: async () => ({
          events: [
            {
              seq: 1,
              createdAt: 0,
              type: "user_message",
              payload: {
                text: "ここを直して",
                images: [
                  { path: "images/c1/01J0000000000000000000000A.png", media_type: "image/png" },
                ],
                origin: "developer",
              },
            },
            {
              seq: 2,
              createdAt: 0,
              type: "tool_use",
              payload: {
                tool_use_id: "t",
                name: "take_screenshot",
                input: {},
                parent_tool_use_id: null,
              },
            },
            {
              seq: 3,
              createdAt: 0,
              type: "tool_result",
              payload: {
                tool_use_id: "t",
                is_error: false,
                content: "",
                truncated: false,
                bytes: 0,
                images: ["A", "B"].map((id) => ({
                  id: `01J0000000000000000000000${id}`,
                  media_type: "image/png",
                })),
              },
            },
          ],
          lastSeq: 3,
          hasMore: false,
        }),
      }),
    );
    await openToolGroups();
    await openLine("  ▸ 結果を表示 (画像 2 件)");
    const indent = (name: string) => {
      const item = screen.getByRole("img", { name }).closest<HTMLElement>(".cm-image-item")!;
      return {
        indent: item.style.getPropertyValue("--image-indent"),
        margin: item.style.getPropertyValue("margin-left"),
      };
    };
    expect({
      sent: indent("画像 1 / 1"),
      first: indent("画像 1 / 2"),
      second: indent("画像 2 / 2"),
    }).toEqual({
      sent: { indent: "", margin: "" },
      first: {
        indent: "calc(2ch + var(--line-pad) - var(--image-pad))",
        margin: "var(--image-indent)",
      },
      second: { indent: "", margin: "" },
    });
  });
  describe("（US-014）画像の並び", () => {
    const screenshot = (seq: number, id: string): Event[] => [
      {
        seq,
        createdAt: 0,
        type: "tool_use",
        payload: { tool_use_id: id, name: "take_screenshot", input: {}, parent_tool_use_id: null },
      },
      {
        seq: seq + 1,
        createdAt: 0,
        type: "tool_result",
        payload: {
          tool_use_id: id,
          is_error: false,
          content: "",
          truncated: false,
          bytes: 0,
          images: Array.from({ length: id === "three" ? 3 : 1 }, (_, index) => ({
            id: `01J00000000000000000000${id === "three" ? "T" : "O"}0${index}`,
            media_type: "image/png",
          })),
        },
      },
    ];
    const threeUrls = [0, 1, 2].map(
      (index) => `/api/conversations/c1/images/01J00000000000000000000T0${index}`,
    );
    async function mountRows(order: ["three", "one"] | ["one", "three"] = ["three", "one"]) {
      const mounted = await mount(
        fakeApi({
          events: async () => ({
            events: [...screenshot(1, order[0]), ...screenshot(3, order[1])],
            lastSeq: 4,
            hasMore: false,
          }),
        }),
      );
      await openToolGroups();
      await openLine("  ▸ 結果を表示 (画像 3 件)");
      await openLine("  ▸ 結果を表示 (画像 1 件)");
      return mounted;
    }
    const cursorText = () => main().state.doc.lineAt(main().state.selection.main.head).text;
    const selectedImages = () =>
      Array.from(main().contentDOM.querySelectorAll(".cm-image-selected img"), (image) =>
        image.getAttribute("alt"),
      );
    function docLine(text: string) {
      const { doc } = main().state;
      return Array.from({ length: doc.lines }, (_, i) => doc.line(i + 1)).find(
        (line) => line.text === text,
      )!;
    }
    function place(text: string) {
      act(() => main().dispatch({ selection: { anchor: docLine(text).from } }));
    }
    it("l と h で同じ並びの右と左の画像の行へ移り、3 枚の並びの 1 枚目で h、3 枚目で l を押してもカーソルの行は動かない", async () => {
      await mountRows();
      place("  ⎿  画像 1 / 3");
      key(main(), "h");
      const firstH = cursorText();
      key(main(), "l");
      const firstL = cursorText();
      key(main(), "l");
      key(main(), "l");
      const lastL = cursorText();
      key(main(), "h");
      expect([firstH, firstL, lastL, cursorText()]).toEqual([
        "  ⎿  画像 1 / 3",
        "     画像 2 / 3",
        "     画像 3 / 3",
        "     画像 2 / 3",
      ]);
    });
    it("2 枚目の画像をクリックするとカーソルが 2 枚目の行へ移ってモーダルは開かず、ダブルクリックすると 3 件の並びの 2 件目からモーダルに出る", async () => {
      const { controller } = await mountRows();
      place("  ⎿  画像 1 / 1");
      fireEvent.click(screen.getByRole("img", { name: "画像 2 / 3" }), { detail: 1 });
      await act(async () => {});
      const clicked = { line: cursorText(), modal: controller.snapshot().imageModal };
      fireEvent.click(screen.getByRole("img", { name: "画像 2 / 3" }), { detail: 2 });
      fireEvent.doubleClick(screen.getByRole("img", { name: "画像 2 / 3" }));
      await act(async () => {});
      expect({ clicked, modal: controller.snapshot().imageModal }).toEqual({
        clicked: { line: "     画像 2 / 3", modal: null },
        modal: { urls: threeUrls, index: 1 },
      });
    });
    it("ビジュアルモードのあいだは画像の行で h / l を押してもカーソルの行が動かず、範囲に入った画像だけに選んだ範囲の枠が付く", async () => {
      await mountRows();
      place("     画像 2 / 3");
      key(main(), "V");
      key(main(), "l");
      key(main(), "h");
      await act(async () => {});
      expect({
        line: cursorText(),
        selected: Array.from(
          main().contentDOM.querySelectorAll(".cm-image-selected img"),
          (image) => image.getAttribute("alt"),
        ),
      }).toEqual({ line: "     画像 2 / 3", selected: ["画像 2 / 3"] });
    });
    it("矩形の選択の範囲が 1 枚目から 3 枚目の行にまたがると、主の範囲の外の行や、行の文字より右で空になった行の画像にも選んだ範囲の枠が付く", async () => {
      await mountRows();
      const [first, second, third] = ["  ⎿  画像 1 / 3", "     画像 2 / 3", "     画像 3 / 3"].map(
        docLine,
      );
      act(() =>
        main().dispatch({
          selection: EditorSelection.create(
            [
              EditorSelection.range(first.from, first.from + 2),
              EditorSelection.cursor(second.to),
              EditorSelection.range(third.from, third.from + 2),
            ],
            0,
          ),
        }),
      );
      await act(async () => {});
      expect(selectedImages()).toEqual(["画像 1 / 3", "画像 2 / 3", "画像 3 / 3"]);
    });
    function stubRunLayout() {
      const rects: Record<string, DOMRect> = {
        "画像 1 / 1": new DOMRect(0, 0, 380, 100),
        "画像 1 / 3": new DOMRect(10, 0, 130, 100),
        "画像 2 / 3": new DOMRect(150, 0, 130, 100),
        "画像 3 / 3": new DOMRect(305, 0, 130, 100),
      };
      const alt = (element: Element) =>
        element.querySelector(".cm-image-item img")?.getAttribute("alt");
      const spies = [
        vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
          this: Element,
        ) {
          return this.classList.contains("cm-image-item")
            ? rects[alt(this) ?? ""]!
            : new DOMRect(0, 0, 0, 0);
        }),
        vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
          this: HTMLElement,
        ) {
          return alt(this)?.endsWith(" / 3") ? 300 : 400;
        }),
        vi
          .spyOn(EditorView.prototype, "coordsAtPos")
          .mockReturnValue({ left: 310, right: 310, top: 0, bottom: 0 }),
      ];
      const restore = () => spies.forEach((spy) => spy.mockRestore());
      onTestFinished(restore);
      return restore;
    }
    it("j で並びに入ると、入った並びの見える範囲で見えている画像のうち、移る前の横の位置に近い画像を選び、上の別の並びの見える範囲では選ばない", async () => {
      await mountRows(["one", "three"]);
      stubRunLayout();
      act(() => main().dispatch({ selection: { anchor: docLine("  ⎿  画像 1 / 3").from - 1 } }));
      key(main(), "j");
      await flush();
      await flush();
      expect({ line: cursorText(), selected: selectedImages() }).toEqual({
        line: "     画像 2 / 3",
        selected: [],
      });
    });
    it("矩形の選択のまま j で並びに入ると、近い見えている画像の行を選び直して矩形の範囲を始まりの行から保ち、続く j でも始まりの行を残す", async () => {
      await mountRows(["one", "three"]);
      const restoreLayout = stubRunLayout();
      act(() => main().dispatch({ selection: { anchor: docLine("  ⎿  画像 1 / 3").from - 1 } }));
      key(main(), "v", { ctrlKey: true });
      key(main(), "j");
      await flush();
      await flush();
      const block = () => {
        const { doc, selection } = main().state;
        return {
          line: cursorText(),
          ranges: selection.ranges.map(({ from, to }) => {
            const line = doc.lineAt(from);
            return [line.text, from - line.from, to - line.from];
          }),
          selected: selectedImages(),
        };
      };
      const entered = block();
      restoreLayout();
      key(main(), "j");
      await flush();
      expect({ entered, next: block() }).toEqual({
        entered: {
          line: "     画像 2 / 3",
          ranges: [
            ["  ▾ 結果を隠す (画像 3 件)", 13, 18],
            ["  ⎿  画像 1 / 3", 13, 13],
            ["     画像 2 / 3", 13, 13],
          ],
          selected: ["画像 1 / 3", "画像 2 / 3"],
        },
        next: {
          line: "     画像 3 / 3",
          ranges: [
            ["  ▾ 結果を隠す (画像 3 件)", 13, 18],
            ["  ⎿  画像 1 / 3", 13, 13],
            ["     画像 2 / 3", 13, 13],
            ["     画像 3 / 3", 13, 13],
          ],
          selected: ["画像 1 / 3", "画像 2 / 3", "画像 3 / 3"],
        },
      });
    });
    it("V の範囲の始まりが並びの下にあるとき、k で並びに入ると近い見えている画像の行を選び直し、範囲を始まりの行まで保つ", async () => {
      await mountRows();
      const one = docLine("  ⎿  画像 1 / 1");
      const third = docLine("     画像 3 / 3");
      place("  ⎿  画像 1 / 1");
      key(main(), "V");
      key(main(), "k");
      await flush();
      stubRunLayout();
      act(() => main().dispatch({ selection: EditorSelection.single(one.to, third.from) }));
      await flush();
      await flush();
      expect({ line: cursorText(), selected: selectedImages() }).toEqual({
        line: "     画像 2 / 3",
        selected: ["画像 2 / 3", "画像 3 / 3", "画像 1 / 1"],
      });
    });
    it("V の範囲の始まりが並びの中にあるとき、上下の移動で並びの外から戻ると近い見えている画像の行を選び直し、始まりの行の画像を範囲に残す", async () => {
      await mountRows();
      place("     画像 3 / 3");
      key(main(), "V");
      key(main(), "j");
      await flush();
      const third = docLine("     画像 3 / 3");
      stubRunLayout();
      act(() => main().dispatch({ selection: EditorSelection.single(third.from, third.to) }));
      await flush();
      await flush();
      expect({ line: cursorText(), selected: selectedImages() }).toEqual({
        line: "     画像 2 / 3",
        selected: ["画像 2 / 3", "画像 3 / 3"],
      });
    });
    it("カーソルが並びに出入りしても、並びの画像の要素は作り直されず同じ要素のまま残る", async () => {
      await mountRows();
      const images = () =>
        ["画像 1 / 3", "画像 2 / 3", "画像 3 / 3"].map((name) => screen.getByRole("img", { name }));
      const before = images();
      place("  ⎿  画像 1 / 3");
      await flush();
      key(main(), "l");
      await flush();
      place("● take_screenshot()");
      await flush();
      expect({
        line: cursorText(),
        same: images().map((image, index) => image === before[index]),
      }).toEqual({ line: "● take_screenshot()", same: [true, true, true] });
    });
    it("各画像の左上に並びの中の番号を出す", async () => {
      await mountRows();
      expect(
        Array.from(
          main().contentDOM.querySelectorAll(".cm-image-number"),
          (number) => number.textContent,
        ),
      ).toEqual(["1", "2", "3", "1"]);
    });
    it("並びの後ろに行を追記しても、並びの画像の要素は作り直されず同じ要素のまま残る", async () => {
      const { session } = await mountRows();
      const before = ["画像 3 / 3", "画像 1 / 1"].map((name) => screen.getByRole("img", { name }));
      act(() =>
        session.receiveEvent({
          seq: 5,
          createdAt: 0,
          type: "assistant_text",
          payload: { text: "撮りました", parent_tool_use_id: null },
        }),
      );
      await flush();
      expect({
        appended: main().state.doc.toString().endsWith("撮りました"),
        same: ["画像 3 / 3", "画像 1 / 1"].map(
          (name, index) => screen.getByRole("img", { name }) === before[index],
        ),
      }).toEqual({ appended: true, same: [true, true] });
    });
  });
  it("（US-014）Agent の結果を開くと報告が AI の発言と同じく整って出て、同じ本文の Bash の結果は記号のまま出る", async () => {
    const report = "## 報告\n\n- **期限** は 30 分";
    const run = (seq: number, id: string, name: string, input: object): Event[] => [
      {
        seq,
        createdAt: 0,
        type: "tool_use",
        payload: { tool_use_id: id, name, input, parent_tool_use_id: null },
      },
      {
        seq: seq + 1,
        createdAt: 0,
        type: "tool_result",
        payload: { tool_use_id: id, is_error: false, content: report, truncated: false, bytes: 0 },
      },
    ];
    await mount(fakeApi(), [
      ...run(1, "agent", "Agent", { description: "調べる", prompt: "調べて" }),
      ...run(3, "bash", "Bash", { command: "cat report.md" }),
    ]);
    await openToolGroups();
    await openLine("  ▸ 結果を表示 (2 行)");
    await openLine("  ▸ 結果を表示 (2 行)");
    const parts = (selector: string) =>
      [...main().contentDOM.querySelectorAll(selector)].map((part) => part.textContent);

    expect(parts(".cm-file-heading-2")).toEqual(["報告"]);
    expect(parts(".cm-file-strong")).toEqual(["期限"]);
    expect(main().state.doc.toString().split("\n").slice(-3)).toEqual([
      "  ▾ 結果を隠す (2 行)",
      "  ⎿  ## 報告",
      "     - **期限** は 30 分",
    ]);
  });
  it("（US-015）コードの囲み・箇条書き・強調を含む指示を送ると、開発者の発言で、それらが AI の発言と同じ見た目で出る", async () => {
    const text =
      "出力は次のとおり。\n```\n$ vp i\n```\n**残りの手順**は次の 2 つ。\n- テストを流す";
    await mount(fakeApi(), [
      {
        seq: 1,
        createdAt: 0,
        type: "user_message",
        payload: { text, images: [], origin: "developer" },
      },
      {
        seq: 2,
        createdAt: 0,
        type: "assistant_text",
        payload: { text, parent_tool_use_id: null },
      },
      {
        seq: 3,
        createdAt: 0,
        type: "user_message",
        payload: { text: "了解", images: [], origin: "developer" },
      },
    ]);
    const look = (line: Element) => ({
      text: line.textContent,
      line: [...line.classList].filter((name) => name.startsWith("cm-file-")),
      parts: [...line.querySelectorAll("[class*='cm-file-']")].map(
        (part) => `${part.className}: ${part.textContent}`,
      ),
    });
    const body = (from: number) =>
      [...main().contentDOM.querySelectorAll(".cm-line")].slice(from, from + 6).map(look);

    expect({ you: body(0), ai: body(6) }).toEqual({
      you: [
        { text: "出力は次のとおり。", line: [], parts: [] },
        { text: "", line: ["cm-file-code-pad", "cm-file-code-pad-top"], parts: [] },
        { text: "$ vp i", line: ["cm-file-code-line"], parts: [] },
        { text: "", line: ["cm-file-code-pad", "cm-file-code-pad-bottom"], parts: [] },
        { text: "残りの手順は次の 2 つ。", line: [], parts: ["cm-file-strong: 残りの手順"] },
        {
          text: "テストを流す",
          line: ["cm-file-block"],
          parts: [
            "cm-file-marker cm-file-marker-bullet cm-file-marker-bullet-disc: ",
            "cm-file-bullet cm-file-bullet-disc: ",
          ],
        },
      ],
      ai: body(0),
    });
  });
  it("設計の完了から始まった実装の会話の最初の依頼は、「mantra」の札の下で Markdown として整う", async () => {
    const text =
      "**予約の取消期限**を実装してください。\n設計書　docs/design/booking.md\n1. 実装スキル　api-build";
    await mount(fakeApi(), [
      {
        seq: 1,
        createdAt: 0,
        type: "user_message",
        payload: { text, images: [], origin: "implementation" },
      },
      {
        seq: 2,
        createdAt: 0,
        type: "assistant_text",
        payload: { text: "設計書を確認しました。", parent_tool_use_id: null },
      },
    ]);
    const parts = (selector: string) =>
      [...main().contentDOM.querySelectorAll(selector)].map((part) => part.textContent);

    expect(parts(".cm-file-strong")).toEqual(["予約の取消期限"]);
    expect(main().state.doc.toString().split("\n").slice(0, 4)).toEqual([
      "mantra",
      "**予約の取消期限**を実装してください。",
      "設計書　docs/design/booking.md",
      "1. 実装スキル　api-build",
    ]);
  });
  it("（US-020）引用を含む指示を送ると、開発者の発言で、引用した文は引用の線の右に、指示の本文は引用の外に出る", async () => {
    const text =
      "ストックした指示が 1 件あります。順に対応してください。\n\n1. src/a.ts 5〜6 行目\n> await reserve(tx, id);\n> await commit(tx);\n\n期限は設定値から読むようにして";
    await mount(fakeApi(), [
      {
        seq: 1,
        createdAt: 0,
        type: "user_message",
        payload: { text, images: [], origin: "stock" },
      },
      {
        seq: 2,
        createdAt: 0,
        type: "assistant_text",
        payload: { text: "直します", parent_tool_use_id: null },
      },
    ]);

    expect(
      [...main().contentDOM.querySelectorAll(".cm-line")]
        .slice(0, 7)
        .map((line) => [line.textContent, line.classList.contains("cm-file-quote")]),
    ).toEqual([
      ["ストックした指示が 1 件あります。順に対応してください。", false],
      ["", false],
      ["1.src/a.ts 5〜6 行目", false],
      ["await reserve(tx, id);", true],
      ["await commit(tx);", true],
      ["", false],
      ["期限は設定値から読むようにして", false],
    ]);
  });
  it("（US-016）質問の文は Markdown として整い、閉じていないコードの囲みは選択肢の行と次の問いに及ばない", async () => {
    if (question.type !== "question") throw new Error("質問の記録ではない");
    const [first, second] = question.payload.questions;
    await mount(fakeApi(), [
      {
        ...question,
        payload: {
          ...question.payload,
          questions: [
            { ...first, question: "戻す方法は?\n```ts\nconst a = 1;" },
            { ...second, question: "設定で変える?\n- `config.ts` を直す" },
          ],
        },
      },
    ]);
    const parts = (selector: string) =>
      [...main().contentDOM.querySelectorAll(selector)].map((part) => part.textContent);

    expect(parts(".cm-file-code-line")).toEqual(["const a = 1;"]);
    expect(parts(".cm-file-inline-code")).toEqual(["config.ts"]);
  });
  it("（US-016）選択は保存だけを行い、もう一度 Enter で外れ、未回答を残して送ると y の確認を出す", async () => {
    const { api, controller } = await mount(fakeApi(), [question]);
    await openLine("A. A");
    expect(api.saveAnswers).toHaveBeenLastCalledWith("c1", 1, {
      "0": { choices: ["A"], text: null },
    });
    expect(main().dom.querySelector(".cm-menu-done")?.textContent).toBe("A. A");
    expect(api.sendAnswers).toHaveBeenCalledTimes(0);
    await openLine("A. A");
    expect(api.saveAnswers).toHaveBeenLastCalledWith("c1", 1, { "0": { choices: [], text: null } });
    await openLine("B. B");
    await openLine("回答をまとめて送る (1 / 2 件)");
    expect(screen.getByLabelText("操作の確認").textContent).toBe(
      "答えていない質問が 1 件あります。このまま送りますか? (y / n)",
    );
    key(main(), "y");
    await flush();
    expect(api.sendAnswers).toHaveBeenCalledWith("c1", {
      questionSeq: 1,
      confirmUnanswered: true,
      confirmedAnswers: { "0": { choices: ["B"], text: null } },
    });
    expect(controller.snapshot().notice).toBeNull();
  });
  it("1 問も答えずに回答をまとめて送ろうとすると、送らずにエラーのメッセージを出す", async () => {
    const { api, controller } = await mount(fakeApi(), [question]);
    await openLine("回答をまとめて送る (0 / 2 件)");
    expect({
      sent: vi.mocked(api.sendAnswers).mock.calls,
      notice: controller.snapshot().notice,
    }).toEqual({
      sent: [],
      notice: {
        message: "回答がまだありません。選択肢を選ぶか、回答を書いてください",
        kind: "error",
      },
    });
  });
  it("文章で答えると、自由記述の行の説明に書いた文を出し、質問の下には文を重ねず、メッセージは出さない", async () => {
    const { api, controller } = await mount(fakeApi(), [question]);
    await openLine("選択肢にない (自由に書く)");
    await act(async () => {
      await controller.submitPrompt("在庫から引く");
    });
    await flush();
    const lines = main().state.doc.toString().split("\n");
    const row = [...main().contentDOM.querySelectorAll<HTMLElement>(".cm-line")].find((line) =>
      line.textContent?.includes("選択肢にない (自由に書く)"),
    )!;
    const description = row.querySelector<HTMLElement>(".cm-menu-plain-description")!;
    expect({
      saved: vi.mocked(api.saveAnswers).mock.lastCall,
      notice: controller.snapshot().notice,
      free: lines.find((line) => line.includes("選択肢にない (自由に書く)")),
      pending: lines.filter((line) => line.includes("あなたの回答")),
      description: {
        text: description.textContent,
        display: getComputedStyle(description).display,
        maxWidth: getComputedStyle(description).maxWidth,
      },
    }).toEqual({
      saved: ["c1", 1, { "0": { choices: [], text: "在庫から引く" } }],
      notice: null,
      free: "3.  選択肢にない (自由に書く)  在庫から引く",
      pending: [],
      description: { text: "在庫から引く", display: "block", maxWidth: "46rem" },
    });
  });
  it("改行と長い文を自由記述に書いて決めても、行を増やさずに説明の段へ空白でつないで全文を出す", async () => {
    const { controller } = await mount(fakeApi(), [question]);
    await openLine("選択肢にない (自由に書く)");
    const before = main().state.doc.lines;
    const written = `一行目\n二行目\r\n${"あ".repeat(200)}`;
    await act(async () => {
      await controller.submitPrompt(written);
    });
    await flush();
    const lines = main().state.doc.toString().split("\n");
    expect({
      lines: main().state.doc.lines,
      before,
      free: lines.find((line) => line.includes("選択肢にない (自由に書く)")),
      pending: lines.filter((line) => line.includes("あなたの回答")),
    }).toEqual({
      lines: before,
      before,
      free: `3.  選択肢にない (自由に書く)  一行目 二行目 ${"あ".repeat(200)}`,
      pending: [],
    });
  });
  it("（US-016）質問ツールで選択肢のある質問を渡すと、選択肢の行に番号・記号・名前・説明・推奨が出て、キーボードだけで選んで送れる", async () => {
    const asked: Event = {
      seq: 1,
      createdAt: 0,
      type: "question",
      payload: {
        request_id: "q1",
        questions: [
          {
            question: "戻す方法は?",
            header: "",
            multi_select: false,
            options: [
              { label: "定期処理", description: "1 分ごとに戻す", recommended: true },
              { label: "B. 次の処理", description: "次に引き当てるときに戻す" },
            ],
          },
        ],
      },
    };
    const { api, controller } = await mount(fakeApi(), [asked]);
    const view = main();
    view.focus();
    const lineTexts = () =>
      [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")].map(
        (line) => line.textContent,
      );
    expect(
      lineTexts().filter((text) =>
        /定期処理|次の処理|選択肢にない|回答をまとめて送る|質問をキャンセル/.test(text ?? ""),
      ),
    ).toEqual([
      "1.  A. 定期処理 推奨  1 分ごとに戻す",
      "2.  B. 次の処理  次に引き当てるときに戻す",
      "3.  選択肢にない (自由に書く)  選ぶと入力欄が開く",
      "4.  質問をキャンセル  質問をやめて AI を止める",
    ]);
    const rowWith = (text: string) =>
      [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")].find((line) =>
        line.textContent?.includes(text),
      )!;
    expect({
      ask: rowWith("Q1. 戻す方法は?").classList.contains("cm-band-ai"),
      choice: rowWith("A. 定期処理 推奨").classList.contains("cm-band-ai"),
      free: rowWith("選択肢にない (自由に書く)").classList.contains("cm-band-ai"),
      send: lineTexts().some((text) => text?.includes("回答をまとめて送る")),
      description: {
        display: getComputedStyle(
          rowWith("A. 定期処理 推奨").querySelector<HTMLElement>(".cm-menu-plain-description")!,
        ).display,
        maxWidth: getComputedStyle(
          rowWith("A. 定期処理 推奨").querySelector<HTMLElement>(".cm-menu-plain-description")!,
        ).maxWidth,
      },
    }).toEqual({
      ask: true,
      choice: true,
      free: true,
      send: false,
      description: { display: "block", maxWidth: "46rem" },
    });

    act(() => controller.place("main", 1, 0));
    const cursor = () => view.contentDOM.querySelector<HTMLElement>(".cm-line.cm-activeLine");
    const css = [...document.head.querySelectorAll("style")]
      .map((style) => style.textContent)
      .join("\n");
    expect({
      cursor: cursor()?.textContent,
      cursorRow: cursor()?.classList.contains("cm-menu-plain-cursor"),
      selBackground: getComputedStyle(cursor()!).backgroundColor,
      arrow: /\.cm-menu-plain\.cm-menu-plain-cursor::before[^{]*\{[^}]*content:\s*"›"/.test(css),
    }).toEqual({
      cursor: "1.  A. 定期処理 推奨  1 分ごとに戻す",
      cursorRow: true,
      selBackground: "var(--color-sel)",
      arrow: true,
    });

    key(view, "1");
    key(view, "Enter");
    await flush();
    expect(api.saveAnswers).toHaveBeenLastCalledWith("c1", 1, {
      "0": { choices: ["定期処理"], text: null },
    });
    expect(view.contentDOM.querySelector(".cm-menu-done")?.textContent).toBe("A. 定期処理 推奨");
    expect(api.sendAnswers).toHaveBeenCalledWith("c1", {
      questionSeq: 1,
      confirmUnanswered: true,
      confirmedAnswers: { "0": { choices: ["定期処理"], text: null } },
    });
  });
  it.each([
    ["見えている", "合わせる", { top: 376, bottom: 400 }, 20],
    ["見えていない", "合わせない", { top: 800, bottom: 824 }, 0],
  ] as const)(
    "（US-016）末尾を追っている会話で質問の選択肢の行にカーソルがあるときに回答が届くと、最後に置ける行が%sときはカーソルを新しい末尾の行へ移し表示を末尾へ%s",
    async (_label, _expectation, box, scrollTop) => {
      const long: Event = {
        seq: 1,
        createdAt: 0,
        type: "assistant_text",
        payload: {
          text: Array.from({ length: 40 }, (_, index) => `前の応答 ${index + 1}`).join("\n"),
          parent_tool_use_id: null,
        },
      };
      const asked: Event = { ...question, seq: 2 } as Event;
      const { session } = await mount(fakeApi(), [long, asked]);
      const view = main();
      const option = Array.from({ length: view.state.doc.lines }, (_, index) =>
        view.state.doc.line(index + 1),
      ).find((line) => line.text.includes("A. A"))!;
      act(() => view.dispatch({ selection: EditorSelection.cursor(option.from) }));
      const rectSpy = vi
        .spyOn(Element.prototype, "getBoundingClientRect")
        .mockImplementation(function (this: Element) {
          if (this.classList.contains("cm-scroller")) return new DOMRect(0, 0, 400, 400);
          if (this.classList.contains("cm-working")) return new DOMRect(0, 396, 0, 24);
          if (this.classList.contains("cm-line")) {
            const text = this.textContent ?? "";
            if (text.includes("質問をキャンセル"))
              return new DOMRect(0, box.top, 0, box.bottom - box.top);
            if (text === "Q1: A") return new DOMRect(0, 396, 0, 24);
          }
          return new DOMRect(0, 0, 0, 0);
        });
      try {
        act(() =>
          session.receiveEvent({
            seq: 3,
            createdAt: 3,
            type: "answer",
            payload: {
              request_id: "q1",
              answers: { "0": { choices: ["A"], text: null } },
              as_message: false,
            },
          }),
        );
        await flush();
        await flush();
      } finally {
        rectSpy.mockRestore();
      }

      expect({
        cursor: view.state.doc.lineAt(view.state.selection.main.head).text,
        scrollTop: view.scrollDOM.scrollTop,
      }).toEqual({ cursor: "Q1: A", scrollTop });
    },
  );
  it("（US-016）末尾を追っている会話で質問の区画の行にカーソルがないときに回答が届いても、カーソルも表示も動かさない", async () => {
    const long: Event = {
      seq: 1,
      createdAt: 0,
      type: "assistant_text",
      payload: {
        text: Array.from({ length: 40 }, (_, index) => `前の応答 ${index + 1}`).join("\n"),
        parent_tool_use_id: null,
      },
    };
    const asked: Event = { ...question, seq: 2 } as Event;
    const { session } = await mount(fakeApi(), [long, asked]);
    const view = main();
    const first = Array.from({ length: view.state.doc.lines }, (_, index) =>
      view.state.doc.line(index + 1),
    ).find((line) => line.text === "前の応答 1")!;
    act(() => view.dispatch({ selection: EditorSelection.cursor(first.from) }));
    const rectSpy = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        if (this.classList.contains("cm-scroller")) return new DOMRect(0, 0, 400, 400);
        if (this.classList.contains("cm-line")) {
          const text = this.textContent ?? "";
          if (text.includes("質問をキャンセル")) return new DOMRect(0, 376, 0, 24);
          if (text === "Q1: A") return new DOMRect(0, 396, 0, 24);
        }
        return new DOMRect(0, 0, 0, 0);
      });
    try {
      act(() =>
        session.receiveEvent({
          seq: 3,
          createdAt: 3,
          type: "answer",
          payload: {
            request_id: "q1",
            answers: { "0": { choices: ["A"], text: null } },
            as_message: false,
          },
        }),
      );
      await flush();
      await flush();
    } finally {
      rectSpy.mockRestore();
    }

    expect({
      cursor: view.state.doc.lineAt(view.state.selection.main.head).text,
      scrollTop: view.scrollDOM.scrollTop,
    }).toEqual({ cursor: "前の応答 1", scrollTop: 0 });
  });
  it("（US-016）質問全体と選択肢の画像を質問の文の下と選択肢の説明の下に高さ 4rem で並べ、選択肢の画像はその問いの選択肢の画像すべてを説明文つきで開き、質問全体の画像は説明文なしで開く", async () => {
    const asked: Event = {
      seq: 1,
      createdAt: 0,
      type: "question",
      payload: {
        request_id: "q1",
        source: "ask_developer",
        questions: [
          {
            question: "戻す方法は?",
            header: "",
            multi_select: false,
            images: ["/tmp/question-q.png"],
            options: [
              { label: "A", description: "案 A の説明", images: ["/tmp/question-a.png"] },
              { label: "B", description: "案 B の説明", images: ["/tmp/question-b.png"] },
              { label: "C", description: "   ", images: ["/tmp/question-c.png"] },
            ],
          },
        ],
      },
    };
    const { api, controller } = await mount(fakeApi(), [asked]);
    const view = main();
    const questionFrame = view.contentDOM.querySelector<HTMLElement>(
      ".cm-question-images-question .cm-question-image-frame",
    )!;
    const questionImage = questionFrame.querySelector<HTMLImageElement>("img")!;
    const optionRow = [
      ...view.contentDOM.querySelectorAll<HTMLElement>(".cm-question-images-option"),
    ];
    const optionImage = optionRow[0]!.querySelector<HTMLImageElement>("img")!;
    const optionBImage = optionRow[1]!.querySelector<HTMLImageElement>("img")!;
    expect({
      questionImage: {
        alt: questionImage.alt,
        src: questionImage.getAttribute("src"),
        height: getComputedStyle(questionFrame).height,
        minWidth: getComputedStyle(questionFrame).minWidth,
      },
      optionRows: optionRow.length,
      optionImages: optionRow.map((row) => row.querySelector("img")?.alt),
      optionHasOpen: view.state
        .field(bufferField)
        .lines.some(
          (line) =>
            line.kind === "menu" && line.questionImages !== undefined && line.open !== undefined,
        ),
    }).toEqual({
      questionImage: {
        alt: "質問の画像 1 / 1",
        src: "/api/local-images?path=%2Ftmp%2Fquestion-q.png",
        height: "4rem",
        minWidth: "44px",
      },
      optionRows: 3,
      optionImages: ["案 A の画像 1 / 1", "案 B の画像 1 / 1", "案 C の画像 1 / 1"],
      optionHasOpen: false,
    });

    const modal = () => {
      const dialog = screen.getByRole("dialog");
      return { name: dialog.getAttribute("aria-label"), text: dialog.textContent };
    };
    const urls = [
      "/api/local-images?path=%2Ftmp%2Fquestion-a.png",
      "/api/local-images?path=%2Ftmp%2Fquestion-b.png",
      "/api/local-images?path=%2Ftmp%2Fquestion-c.png",
    ];
    const descriptions = ["案 A の説明", "案 B の説明", undefined];

    await openLine("Q1. 戻す方法は?");
    expect({
      state: controller.snapshot().imageModal,
      shown: modal(),
    }).toEqual({
      state: { urls: ["/api/local-images?path=%2Ftmp%2Fquestion-q.png"], index: 0 },
      shown: { name: "画像 1 / 1", text: "画像 1 / 1Esc 閉じる読み込み中" },
    });
    act(() => controller.closeImageModal());

    act(() => {
      fireEvent.doubleClick(questionImage);
    });
    expect(controller.snapshot().imageModal).toEqual({
      urls: ["/api/local-images?path=%2Ftmp%2Fquestion-q.png"],
      index: 0,
    });
    act(() => controller.closeImageModal());

    act(() => {
      fireEvent.doubleClick(optionImage);
    });
    expect({
      state: controller.snapshot().imageModal,
      saved: vi.mocked(api.saveAnswers).mock.calls,
      shown: modal(),
    }).toEqual({
      state: { urls, index: 0, descriptions },
      saved: [],
      shown: {
        name: "画像 1 / 3",
        text: "画像 1 / 3Ctrl+h 前の画像　Ctrl+l 次の画像　Esc 閉じる読み込み中案 A の説明",
      },
    });
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: "l", ctrlKey: true });
    });
    expect(modal()).toEqual({
      name: "画像 2 / 3",
      text: "画像 2 / 3Ctrl+h 前の画像　Ctrl+l 次の画像　Esc 閉じる読み込み中案 B の説明",
    });
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: "l", ctrlKey: true });
    });
    expect(modal()).toEqual({
      name: "画像 3 / 3",
      text: "画像 3 / 3Ctrl+h 前の画像　Ctrl+l 次の画像　Esc 閉じる読み込み中",
    });
    act(() => controller.closeImageModal());

    act(() => {
      fireEvent.doubleClick(optionBImage);
    });
    expect(controller.snapshot().imageModal).toEqual({
      urls,
      index: 1,
      descriptions,
    });
    act(() => controller.closeImageModal());
  });

  it("（US-016）選択肢の行で gi を押すとその問いの選択肢の画像すべてが説明文つきでモーダルに開き、選択肢を選ばず回答も送らず、画像の無い選択肢では何も開かず、Enter は選択肢を選ぶ", async () => {
    const asked: Event = {
      seq: 1,
      createdAt: 0,
      type: "question",
      payload: {
        request_id: "q1",
        source: "ask_developer",
        questions: [
          {
            question: "戻す方法は?",
            header: "",
            multi_select: false,
            images: ["/tmp/question-q.png"],
            options: [
              {
                label: "A",
                description: "案 A の説明",
                images: ["/tmp/question-a1.png", "/tmp/question-a2.png"],
              },
              { label: "B", description: "案 B の説明", images: ["/tmp/question-b.png"] },
              { label: "C", description: "案 C の説明" },
            ],
          },
        ],
      },
    };
    const { api, controller } = await mount(fakeApi(), [asked]);
    const view = main();
    const urls = [
      "/api/local-images?path=%2Ftmp%2Fquestion-a1.png",
      "/api/local-images?path=%2Ftmp%2Fquestion-a2.png",
      "/api/local-images?path=%2Ftmp%2Fquestion-b.png",
    ];
    const descriptions = ["案 A の説明", "案 A の説明", "案 B の説明"];
    placeLine("1.  A. A  案 A の説明");
    key(view, "g");
    key(view, "i");
    await flush();
    expect({
      modal: controller.snapshot().imageModal,
      saved: vi.mocked(api.saveAnswers).mock.calls,
      sent: vi.mocked(api.sendAnswers).mock.calls,
    }).toEqual({
      modal: { urls, index: 0, descriptions },
      saved: [],
      sent: [],
    });
    act(() => controller.closeImageModal());

    placeLine("2.  B. B  案 B の説明");
    key(view, "g");
    key(view, "i");
    await flush();
    expect({
      modal: controller.snapshot().imageModal,
      saved: vi.mocked(api.saveAnswers).mock.calls,
      sent: vi.mocked(api.sendAnswers).mock.calls,
    }).toEqual({
      modal: { urls, index: 2, descriptions },
      saved: [],
      sent: [],
    });
    act(() => controller.closeImageModal());

    placeLine("3.  C. C  案 C の説明");
    key(view, "g");
    key(view, "i");
    await flush();
    expect({
      modal: controller.snapshot().imageModal,
      saved: vi.mocked(api.saveAnswers).mock.calls,
      sent: vi.mocked(api.sendAnswers).mock.calls,
    }).toEqual({ modal: null, saved: [], sent: [] });

    placeLine("1.  A. A  案 A の説明");
    key(view, "Enter");
    await flush();
    expect({
      saved: vi.mocked(api.saveAnswers).mock.calls,
      sent: vi.mocked(api.sendAnswers).mock.calls,
    }).toEqual({
      saved: [["c1", 1, { "0": { choices: ["A"], text: null } }]],
      sent: [
        [
          "c1",
          {
            questionSeq: 1,
            confirmUnanswered: true,
            confirmedAnswers: { "0": { choices: ["A"], text: null } },
          },
        ],
      ],
    });
  });

  it("（US-016）質問の文の行で gi を押すと質問全体の画像がモーダルに開き、複数行の質問では続きの行でも開く", async () => {
    const asked: Event = {
      seq: 1,
      createdAt: 0,
      type: "question",
      payload: {
        request_id: "q1",
        source: "ask_developer",
        questions: [
          {
            question: "戻す方法は?\n続きの説明",
            header: "",
            multi_select: false,
            images: ["/tmp/question-q1.png", "/tmp/question-q2.png"],
            options: [{ label: "A", description: "案 A の説明" }],
          },
        ],
      },
    };
    const { api, controller } = await mount(fakeApi(), [asked]);
    const view = main();
    const modals = [];
    for (const text of ["Q1. 戻す方法は?", "続きの説明"]) {
      placeLine(text);
      key(view, "g");
      key(view, "i");
      await flush();
      modals.push(controller.snapshot().imageModal);
      act(() => controller.closeImageModal());
    }
    expect({
      modals,
      saved: vi.mocked(api.saveAnswers).mock.calls,
      sent: vi.mocked(api.sendAnswers).mock.calls,
    }).toEqual({
      modals: [
        {
          urls: [
            "/api/local-images?path=%2Ftmp%2Fquestion-q1.png",
            "/api/local-images?path=%2Ftmp%2Fquestion-q2.png",
          ],
          index: 0,
        },
        {
          urls: [
            "/api/local-images?path=%2Ftmp%2Fquestion-q1.png",
            "/api/local-images?path=%2Ftmp%2Fquestion-q2.png",
          ],
          index: 0,
        },
      ],
      saved: [],
      sent: [],
    });
  });

  it("（US-016）質問と選択肢の画像に無いファイルや画像でないファイルを渡されると枠に画像が見つかりませんと出て、外部の動画は再生できず、質問に答えられる", async () => {
    const asked: Event = {
      seq: 1,
      createdAt: 0,
      type: "question",
      payload: {
        request_id: "q1",
        source: "ask_developer",
        questions: [
          {
            question: "戻す方法は?",
            header: "",
            multi_select: false,
            images: ["/tmp/question-missing.png"],
            options: [
              {
                label: "A",
                description: "案 A の説明",
                images: ["/tmp/question-broken.png", "https://example.com/question-video.webm"],
              },
            ],
          },
        ],
      },
    };
    const { api, controller } = await mount(fakeApi(), [asked]);
    const view = main();
    const questionImage = view.contentDOM.querySelector<HTMLImageElement>(
      ".cm-question-images-question img",
    )!;
    const optionImages = [
      ...view.contentDOM.querySelectorAll<HTMLImageElement>(".cm-question-images-option img"),
    ];
    act(() => {
      fireEvent.error(questionImage);
    });
    act(() => {
      for (const image of optionImages) fireEvent.error(image);
    });
    await flush();
    expect({
      missing: screen.getAllByText("画像が見つかりません", { exact: true }).length,
      external: screen.getByText("外部の動画は再生できません", { exact: true }).textContent,
      optionVideo: view.contentDOM.querySelector(".cm-question-images-option video"),
    }).toEqual({ missing: 2, external: "外部の動画は再生できません", optionVideo: null });

    await openLine("Q1. 戻す方法は?");
    expect(controller.snapshot().imageModal).toBeNull();

    act(() => {
      fireEvent.doubleClick(view.contentDOM.querySelector(".cm-question-images-option")!);
    });
    expect(controller.snapshot().imageModal).toBeNull();

    await openLine("1.  A. A  案 A の説明");
    expect(api.saveAnswers).toHaveBeenCalledWith("c1", 1, {
      "0": { choices: ["A"], text: null },
    });
  });

  it("（US-016）ask_developer の質問の自由回答では画像を貼ると縮小が並び、決めると画像だけの回答がそのまま送られる", async () => {
    const asked: Event = {
      seq: 1,
      createdAt: 0,
      type: "question",
      payload: {
        request_id: "q1",
        source: "ask_developer",
        questions: [
          {
            question: "画像を見せて",
            header: "",
            multi_select: false,
            options: [{ label: "A", description: "案A" }],
          },
        ],
      },
    };
    let uploads = 0;
    const { api, controller } = await mount(
      fakeApi({
        upload: async () => ({ image: { id: `img-${++uploads}` } }),
      }),
      [asked],
    );
    await openLine("選択肢にない (自由に書く)");
    const answer = EditorView.findFromDOM(screen.getByRole("textbox", { name: "Q1 への回答" }))!;
    act(() => {
      answer.focus();
      fireEvent.paste(answer.contentDOM, {
        clipboardData: {
          files: [new File(["image"], "a.png", { type: "image/png" })],
        },
      });
    });
    await screen.findByRole("option", { name: "画像 1" });
    await waitFor(() =>
      expect(
        screen.getByRole("option", { name: "画像 1" }).querySelector("img")?.getAttribute("src"),
      ).toBe("/api/conversations/c1/images/img-1"),
    );
    expect(screen.getByText(/画像 1 件 \(送るときに一緒に届く\)/)).toBeVisible();

    await act(async () => {
      await controller.submitPrompt("");
    });
    await flush();
    expect(api.saveAnswers).toHaveBeenLastCalledWith("c1", 1, {
      "0": { choices: [], text: "", images: ["img-1"] },
    });
    expect(api.sendAnswers).toHaveBeenCalledWith("c1", {
      questionSeq: 1,
      confirmUnanswered: true,
      confirmedAnswers: { "0": { choices: [], text: "", images: ["img-1"] } },
    });
    expect(screen.getByRole("img", { name: "画像 1 / 1" })).toBeVisible();
    expect(main().state.doc.toString()).not.toContain("回答をまとめて送る");
    expect(main().state.doc.toString()).toContain("質問をキャンセル");
  });
  it("ネイティブの質問の自由回答では画像の貼り付けの案内を出さず、画像を貼っても添えない", async () => {
    const asked: Event = {
      seq: 1,
      createdAt: 0,
      type: "question",
      payload: {
        request_id: "q1",
        questions: [{ question: "Q", header: "", multi_select: false, options: [] }],
      },
    };
    const { controller } = await mount(fakeApi(), [asked]);
    await openLine("回答を書く");
    const answer = EditorView.findFromDOM(screen.getByRole("textbox", { name: "Q1 への回答" }))!;
    expect({
      paste: typeof controller.snapshot().prompt?.paste,
      pastedImages: controller.snapshot().prompt?.pastedImages,
      hint: screen.queryByText(/貼り付け/),
    }).toEqual({ paste: "undefined", pastedImages: undefined, hint: null });
    act(() => {
      answer.focus();
      fireEvent.paste(answer.contentDOM, {
        clipboardData: {
          files: [new File(["image"], "a.png", { type: "image/png" })],
          getData: () => "",
        },
      });
    });
    await flush();
    expect({
      images: screen.queryByRole("listbox", { name: "貼った画像" }),
      promptImages: controller.snapshot().prompt?.images,
    }).toEqual({ images: null, promptImages: undefined });
  });
  it("（US-014）開発者の発言の直後に呼ばれた新形式の ask_developer の質問は、回答して呼び出しの行が消えたあとも AI の帯と札で出る", async () => {
    await mount(fakeApi(), [
      {
        seq: 1,
        createdAt: 0,
        type: "user_message",
        payload: { text: "直して", images: [], origin: "developer" },
      },
      {
        seq: 2,
        createdAt: 1,
        type: "tool_use",
        payload: {
          tool_use_id: "ask",
          name: "mcp__mantra__ask_developer",
          input: { questions: [{ text: "戻す方法は?" }] },
          parent_tool_use_id: null,
        },
      },
      {
        seq: 3,
        createdAt: 2,
        type: "question",
        payload: {
          request_id: "q",
          questions: [
            {
              question: "戻す方法は?",
              header: "",
              multi_select: false,
              options: [{ label: "定期処理", description: "" }],
            },
          ],
        },
      },
      {
        seq: 4,
        createdAt: 3,
        type: "answer",
        payload: {
          request_id: "q",
          answers: { "0": { choices: ["定期処理"], text: null } },
          as_message: false,
        },
      },
      {
        seq: 5,
        createdAt: 4,
        type: "tool_result",
        payload: {
          tool_use_id: "ask",
          is_error: false,
          content: "開発者の回答:\nQ: 戻す方法は?\nA: 定期処理",
          truncated: false,
          bytes: 0,
        },
      },
    ]);

    const rows = [...main().contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
    const ask = rows.find((row) => row.textContent?.startsWith("Q1. 戻す方法は?"))!;
    expect({
      bandAi: ask.classList.contains("cm-band-ai"),
      bandYou: ask.classList.contains("cm-band-you"),
      speakers: rows.filter((row) => row.textContent === "AI").length,
    }).toEqual({
      bandAi: true,
      bandYou: false,
      speakers: 0,
    });
  });
  it("（US-014）AI の発言の直後に呼ばれた新形式の ask_developer の質問は、AI の札を重ねずに AI の帯で出す", async () => {
    await mount(fakeApi(), [
      {
        seq: 1,
        createdAt: 0,
        type: "user_message",
        payload: { text: "直して", images: [], origin: "developer" },
      },
      {
        seq: 2,
        createdAt: 1,
        type: "assistant_text",
        payload: { text: "確認します", parent_tool_use_id: null },
      },
      {
        seq: 3,
        createdAt: 2,
        type: "tool_use",
        payload: {
          tool_use_id: "ask",
          name: "mcp__mantra__ask_developer",
          input: { questions: [{ text: "戻す方法は?" }] },
          parent_tool_use_id: null,
        },
      },
      {
        seq: 4,
        createdAt: 3,
        type: "question",
        payload: {
          request_id: "q",
          questions: [
            {
              question: "戻す方法は?",
              header: "",
              multi_select: false,
              options: [{ label: "定期処理", description: "" }],
            },
          ],
        },
      },
      {
        seq: 5,
        createdAt: 4,
        type: "answer",
        payload: {
          request_id: "q",
          answers: { "0": { choices: ["定期処理"], text: null } },
          as_message: false,
        },
      },
      {
        seq: 6,
        createdAt: 5,
        type: "tool_result",
        payload: {
          tool_use_id: "ask",
          is_error: false,
          content: "開発者の回答:\nQ: 戻す方法は?\nA: 定期処理",
          truncated: false,
          bytes: 0,
        },
      },
    ]);

    const rows = [...main().contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
    const ask = rows.find((row) => row.textContent?.startsWith("Q1. 戻す方法は?"))!;
    expect({
      bandAi: ask.classList.contains("cm-band-ai"),
      bandYou: ask.classList.contains("cm-band-you"),
      speakers: rows.filter((row) => row.textContent === "AI").length,
    }).toEqual({
      bandAi: true,
      bandYou: false,
      speakers: 0,
    });
  });
  it.each([null, "stock-1"])(
    "届く前の指示を dd で取り消し、u で同じ本文か同じストック %s を預け直す",
    async (stockItemId) => {
      const queued = {
        id: "queue-1",
        text: "後の指示",
        images: [],
        position: 1,
        stockItemId,
        clientId: null,
        createdAt: 0,
      };
      const api = persistentQueueApi(queued);
      const { controller } = await mount(api);
      const view = main();
      const row = Array.from({ length: view.state.doc.lines }, (_, i) =>
        view.state.doc.line(i + 1),
      ).find((line) => line.text === "届く前の指示: 後の指示")!;
      act(() => view.dispatch({ selection: { anchor: row.from } }));
      key(view, "d");
      key(view, "d");
      await flush();
      expect(api.deleteQueue).toHaveBeenCalledWith("c1", "queue-1");
      expect(controller.snapshot().notice).toEqual({
        message: "預けた指示を取り消しました。u で戻せます",
        kind: "info",
      });
      key(view, "u");
      await flush();
      if (stockItemId)
        expect(api.sendStock).toHaveBeenCalledWith("c1", {
          kinds: "instructions",
          stockIds: ["stock-1"],
          clientRequestId: "message-id",
        });
      else
        expect(api.send).toHaveBeenCalledWith("c1", {
          text: "後の指示",
          images: [],
          mode: "send",
          clientMessageId: "message-id",
          preserveDraft: true,
          restoreDraft: {
            expected: { text: "後の指示", images: [], updatedAt: 1000, updatedBy: "other" },
            replacement: { text: "", images: [], updatedAt: 1001, updatedBy: "tab" },
          },
        });
    },
  );
  it("ストックの取消後に u を押すと、その件だけを既存の一括送信APIで送り直す", async () => {
    const requests: { url: string; method: string; body: unknown }[] = [];
    const sendStock = createConversationApi(async (url, init) => {
      requests.push({
        url: typeof url === "string" ? url : url instanceof URL ? url.href : url.url,
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      return Response.json({ instructions: { count: 1, delivery: "queued" }, questions: [] });
    }).sendStock;
    const queued = {
      id: "queue-1",
      text: "この指示だけを戻す",
      images: [],
      position: 1,
      stockItemId: "stock-1",
      clientId: null,
      createdAt: 0,
    };
    await mount(fakeApi({ get: async () => ({ ...snapshot, queue: [queued] }), sendStock }));
    const view = main();
    const row = Array.from({ length: view.state.doc.lines }, (_, i) =>
      view.state.doc.line(i + 1),
    ).find((line) => line.text === "届く前の指示: この指示だけを戻す")!;
    act(() => view.dispatch({ selection: { anchor: row.from } }));
    key(view, "d");
    key(view, "d");
    await flush();
    key(view, "u");
    await flush();
    expect(requests).toEqual([
      {
        url: "/api/conversations/c1/stock/send",
        method: "POST",
        body: { kinds: "instructions", stockIds: ["stock-1"], clientRequestId: "message-id" },
      },
    ]);
  });
});

describe("（US-014）ツールの結果の開閉と結果の本文への移動", () => {
  const records = (id: string): Event[] =>
    id === "c1"
      ? [
          {
            seq: 1,
            createdAt: 0,
            type: "user_message",
            payload: { text: "テストを実行して", images: [], origin: "developer" },
          },
          {
            seq: 2,
            createdAt: 0,
            type: "tool_use",
            payload: {
              tool_use_id: "bash",
              name: "Bash",
              input: { command: "vp test --run" },
              parent_tool_use_id: null,
            },
          },
          {
            seq: 3,
            createdAt: 0,
            type: "tool_result",
            payload: {
              tool_use_id: "bash",
              is_error: false,
              content: "RUN\n\n  ✓ ok\n1 passed",
              truncated: false,
              bytes: 0,
            },
          },
          {
            seq: 4,
            createdAt: 0,
            type: "assistant_text",
            payload: { text: "最後の行", parent_tool_use_id: null },
          },
        ]
      : [
          {
            seq: 1,
            createdAt: 0,
            type: "assistant_text",
            payload: { text: "別の会話の行", parent_tool_use_id: null },
          },
        ];
  const folded = ["テストを実行して", "▸ ツールの実行を表示 (1 件)", "最後の行"].join("\n");
  const collapsed = [
    "テストを実行して",
    "▾ ツールの実行を隠す (1 件)",
    "● Bash(vp test --run)",
    "  ▸ 結果を表示 (3 行)",
    "最後の行",
  ].join("\n");
  const opened = [
    "テストを実行して",
    "▾ ツールの実行を隠す (1 件)",
    "● Bash(vp test --run)",
    "  ▾ 結果を隠す (3 行)",
    "  ⎿  RUN",
    "       ✓ ok",
    "     1 passed",
    "最後の行",
  ].join("\n");
  function conversationApp() {
    const api = fakeApi({
      get: async (id) => ({
        ...structuredClone(snapshot),
        conversation: {
          ...snapshot.conversation,
          id,
          title: id === "c1" ? "予約 API" : "別の会話",
          lastSeq: records(id).length,
        },
      }),
      events: async (id, range) => ({
        events: records(id).filter((record) =>
          "before" in range ? record.seq < range.before : record.seq > range.after,
        ),
        lastSeq: records(id).length,
        hasMore: false,
      }),
    });
    const navigation = createNavigation({ kind: "home" }, () => {});
    const controller = new BufferController({ navigate: navigation.navigate });
    const workspace = createConversationWorkspace(
      api,
      controller,
      { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
      () => {
        throw new Error("このテストでは配信へ接続しない");
      },
    );
    const mounted = render(
      <SWRConfig value={{ provider: () => new Map(), revalidateOnFocus: false }}>
        <App
          controller={controller}
          navigation={navigation}
          loadScreen={workspace.loadScreen}
          connection={{ snapshot: () => false, subscribe: () => () => {} }}
        />
      </SWRConfig>,
    );
    const open = async (url: string, text: string) => {
      await act(() => controller.navigate(url));
      await screen.findByText(text, { exact: true });
      await flush();
    };
    return { controller, open, unmount: mounted.unmount };
  }
  it(
    "結果を開いて別の会話へ移って戻ると畳まれ、戻ったあとも要約の行の Enter で開閉でき、同じ会話を選び直しても開いたまま残る",
    async () => {
      const app = conversationApp();
      try {
        await app.open("/conversations/c1", "最後の行");
        expect(main().state.doc.toString()).toBe(folded);
        await openToolGroups();
        expect(main().state.doc.toString()).toBe(collapsed);
        expect(app.controller.currentLine()?.text).toBe("▾ ツールの実行を隠す (1 件)");
        await openLine("  ▸ 結果を表示 (3 行)");
        expect(main().state.doc.toString()).toBe(opened);
        expect(app.controller.currentLine()?.text).toBe("  ▾ 結果を隠す (3 行)");
        await app.open("/conversations/c1", "最後の行");
        expect(main().state.doc.toString()).toBe(opened);
        await openLine("  ▾ 結果を隠す (3 行)");
        expect(main().state.doc.toString()).toBe(collapsed);
        await openLine("  ▸ 結果を表示 (3 行)");
        await app.open("/conversations/c2", "別の会話の行");
        await app.open("/conversations/c1", "最後の行");
        expect(main().state.doc.toString()).toBe(folded);
        await openToolGroups();
        expect(main().state.doc.toString()).toBe(collapsed);
        await openLine("  ▸ 結果を表示 (3 行)");
        expect(main().state.doc.toString()).toBe(opened);
      } finally {
        app.unmount();
      }
    },
    navigationTestTimeout,
  );
  it(
    "URL で畳んだ結果の本文の行を指定して開くと、別の会話から戻ったときも結果を開いてその行と桁に移り、表示しない空白行なら要約の行に移る",
    async () => {
      const app = conversationApp();
      try {
        await app.open("/conversations/c1?seq=3&quoteLine=2&quoteColumn=7", "最後の行");
        expect(main().state.doc.toString()).toBe(opened);
        expect(app.controller.currentLine()?.text).toBe("       ✓ ok");
        expect(app.controller.currentColumn()).toBe(7);
        await app.open("/conversations/c2", "別の会話の行");
        await app.open("/conversations/c1?seq=3&quoteLine=1&quoteColumn=0", "最後の行");
        expect(main().state.doc.toString()).toBe(opened);
        expect(app.controller.currentLine()?.text).toBe("  ▾ 結果を隠す (3 行)");
      } finally {
        app.unmount();
      }
    },
    navigationTestTimeout,
  );
  it(
    "同じ会話を開いたまま引用の位置へ移ると、畳んだ結果を開いてその行に移り、別の会話から戻ったあとも同じに移る",
    async () => {
      const app = conversationApp();
      try {
        await app.open("/conversations/c1", "最後の行");
        let placed = false;
        await act(async () => {
          placed = await app.controller.placeRecord("main", 3, 3, 6);
        });
        expect(placed).toBe(true);
        await flush();
        expect(main().state.doc.toString()).toBe(opened);
        expect(app.controller.currentLine()?.text).toBe("     1 passed");
        expect(app.controller.currentColumn()).toBe(6);
        await app.open("/conversations/c2", "別の会話の行");
        await app.open("/conversations/c1", "最後の行");
        expect(main().state.doc.toString()).toBe(folded);
        placed = false;
        await act(async () => {
          placed = await app.controller.placeRecord("main", 3, 1, 0);
        });
        expect(placed).toBe(true);
        await flush();
        expect(main().state.doc.toString()).toBe(opened);
        expect(app.controller.currentLine()?.text).toBe("  ▾ 結果を隠す (3 行)");
      } finally {
        app.unmount();
      }
    },
    navigationTestTimeout,
  );
  const selectLine = (text: string) => {
    const view = main();
    const line = Array.from({ length: view.state.doc.lines }, (_, i) =>
      view.state.doc.line(i + 1),
    ).find((line) => line.text === text)!;
    act(() => view.dispatch({ selection: { anchor: line.from } }));
    return line.number - 1;
  };
  it(
    "結果の要約の行へ Ctrl+o で戻ると、畳んだまとまりだけが開いてその行に置かれる",
    async () => {
      const app = conversationApp();
      try {
        await app.open("/conversations/c1", "最後の行");
        await openToolGroups();
        const summary = selectLine("  ▸ 結果を表示 (3 行)");
        act(() => app.controller.pushJump("main", summary));
        selectLine("最後の行");
        await app.open("/conversations/c2", "別の会話の行");
        await act(() => app.controller.jumpBack());
        await screen.findByText("最後の行", { exact: true });
        await flush();
        expect(main().state.doc.toString()).toBe(collapsed);
        expect(app.controller.currentLine()?.text).toBe("  ▸ 結果を表示 (3 行)");
      } finally {
        app.unmount();
      }
    },
    navigationTestTimeout,
  );
  it(
    "覚えた位置の行が畳んだまとまりの中にあると、開き直したときにまとまりを開かずに要約の行に置かれる",
    async () => {
      const app = conversationApp();
      try {
        await app.open("/conversations/c1", "最後の行");
        await openToolGroups();
        selectLine("  ▸ 結果を表示 (3 行)");
        await app.open("/conversations/c2", "別の会話の行");
        await app.open("/conversations/c1", "最後の行");
        expect(main().state.doc.toString()).toBe(folded);
        expect(app.controller.currentLine()?.text).toBe("▸ ツールの実行を表示 (1 件)");
      } finally {
        app.unmount();
      }
    },
    navigationTestTimeout,
  );
});

it(
  "通常の会話購読で届くdelta一件を一度表示し、保存済みイベントへ重複せず置き換える",
  async () => {
    const controller = new BufferController({ url: "/conversations/c1" });
    const navigation = createNavigation({ kind: "conversation", id: "c1" }, () => {});
    const socket: RealtimeSocket = {
      onopen: null,
      onclose: null,
      onmessage: null,
      onerror: null,
      send: () => {},
      close: () => {},
    };
    const settingsChanged = vi.fn<() => void>();
    const workspace = createConversationWorkspace(
      fakeApi(),
      controller,
      { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
      () => socket,
      { settingsChanged },
    );
    const stop = workspace.start();
    socket.onopen?.();
    const mounted = render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <App controller={controller} navigation={navigation} loadScreen={workspace.loadScreen} />
      </SWRConfig>,
    );
    const receive = async (message: unknown) => {
      act(() => socket.onmessage?.({ data: JSON.stringify(message) }));
      await flush();
    };
    const expected = "独立試験の途中出力";
    try {
      await screen.findByRole("region", { name: "予約 API" });
      await receive({
        topic: "conversation:c1",
        seq: 0,
        type: "delta",
        payload: { text: "独立試験の途中出力" },
      });
      await waitFor(() => expect(main().state.doc.lines).toBe(1));
      const interim = main().state.doc.toString();
      await receive({
        topic: "conversation:c1",
        seq: 1,
        type: "event",
        payload: {
          type: "assistant_text",
          payload: { text: "独立試験の途中出力", parent_tool_use_id: null },
          conversation_id: "c1",
          seq: 1,
          created_at: 1,
          sdk_uuid: null,
        },
      });
      await waitFor(() => expect(main().state.doc.toString()).toBe(expected));
      expect([interim, main().state.doc.toString()]).toEqual([expected, expected]);
      const before = settingsChanged.mock.calls.length;
      await receive({
        topic: "app",
        seq: 0,
        type: "settings_changed",
        payload: { keymap: "updated" },
      });
      expect(settingsChanged).toHaveBeenCalledTimes(before + 1);
    } finally {
      mounted.unmount();
      stop();
    }
  },
  navigationTestTimeout,
);

describe("入力欄の画像の段", () => {
  const imageUrl = (id: string) => `/api/conversations/c1/images/${id}`;
  function withDraft(images: string[], overrides: Partial<ConversationApi> = {}) {
    const data = structuredClone(snapshot);
    data.draft = { text: "本文", images, updatedAt: 10, updatedBy: "other" };
    return { data, api: fakeApi({ get: async () => structuredClone(data), ...overrides }) };
  }
  function press(key: string, extra = {}) {
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key, ...extra });
    });
  }
  function thumbnails() {
    return within(screen.getByRole("listbox", { name: "貼った画像" }))
      .getAllByRole("option")
      .map((option) => ({
        number: option.textContent,
        src: option.querySelector("img")?.getAttribute("src") ?? null,
        selected: option.getAttribute("aria-selected") === "true",
      }));
  }
  async function openImages(images: string[], overrides: Partial<ConversationApi> = {}) {
    const { data, api } = withDraft(images, overrides);
    const mounted = await mount(api, []);
    key(main(), "i");
    key(prompt(), "Escape");
    press("w", { ctrlKey: true });
    press("j");
    return { ...mounted, data };
  }
  const selected = () => thumbnails().findIndex((image) => image.selected) + 1;
  it("縮小を貼った順に番号付きで並べ、Ctrl+w j で最後の画像を選び、h と l は端で止まる", async () => {
    const { api } = withDraft(["img-a", "img-b", "img-c"]);
    const { controller } = await mount(api);
    key(main(), "i");
    key(prompt(), "Escape");
    const hint = () => screen.getByText(/^Enter 送る|^h l 選ぶ/).textContent;
    expect({ thumbnails: thumbnails(), hint: hint() }).toEqual({
      thumbnails: [
        { number: "1", src: imageUrl("img-a"), selected: false },
        { number: "2", src: imageUrl("img-b"), selected: false },
        { number: "3", src: imageUrl("img-c"), selected: false },
      ],
      hint: "Enter 送る　Ctrl+Enter 送る　Esc 閉じる (書きかけは残る)画像 3 件 (送信時に一緒に送る)Ctrl+w j 画像を選ぶ",
    });
    press("w", { ctrlKey: true });
    press("j");
    expect({
      selected: selected(),
      mode: within(screen.getByRole("status")).getByText("IMAGE").textContent,
      hint: hint(),
      status: screen.getByRole("status").textContent,
    }).toEqual({
      selected: 3,
      mode: "IMAGE",
      hint: "h l 選ぶ　d 外す　Enter 開く　Ctrl+w k 本文へ画像 3 件 (送信時に一緒に送る)",
      status: "IMAGE",
    });
    press("l");
    expect(selected()).toBe(3);
    press("h");
    press("h");
    press("h");
    expect(selected()).toBe(1);
    act(() => {
      fireEvent.error(screen.getByRole("img", { name: "画像 2" }));
    });
    expect(
      within(screen.getByRole("option", { name: "画像 2" })).getByText("見つかりません", {
        exact: true,
      }),
    ).toBeVisible();
    expect(controller.snapshot().prompt?.label).toBe("指示");
  });
  it("d で選んだ画像を外して番号を振り直し、同じ位置か 1 つ左を選び、すぐに書きかけを保存する", async () => {
    const { api, controller } = await openImages(["img-a", "img-b", "img-c"]);
    press("h");
    press("d");
    await act(async () => {});
    expect({
      thumbnails: thumbnails(),
      notice: controller.snapshot().notice,
      saved: vi.mocked(api.saveDraft).mock.calls.map(([, body]) => body.images),
    }).toEqual({
      thumbnails: [
        { number: "1", src: imageUrl("img-a"), selected: false },
        { number: "2", src: imageUrl("img-c"), selected: true },
      ],
      notice: null,
      saved: [["img-a", "img-c"]],
    });
    press("d");
    await act(async () => {});
    expect(thumbnails()).toEqual([{ number: "1", src: imageUrl("img-a"), selected: true }]);
    press("Escape");
    press("Enter");
    await flush();
    expect(api.send).toHaveBeenCalledWith("c1", {
      text: "本文",
      images: ["img-a"],
      mode: "send",
      clientMessageId: "message-id",
    });
  });
  it("最後の 1 枚を外すと縮小が消え、本文の Normal へ戻る", async () => {
    const { api, controller } = await openImages(["img-a"]);
    expect(controller.snapshot().mode).toBe("IMAGE");
    press("d");
    await act(async () => {});
    expect({
      images: screen.queryByRole("listbox", { name: "貼った画像" }),
      saved: vi.mocked(api.saveDraft).mock.calls.map(([, body]) => body.images),
      mode: controller.snapshot().mode,
      focused: document.activeElement === prompt().contentDOM,
      insert: getCM(prompt())?.state.vim?.insertMode,
    }).toEqual({ images: null, saved: [[]], mode: "NORMAL", focused: true, insert: false });
  });
  it("（US-047）2 枚目を選んで Enter を押すとモーダルに 2 枚目が出て Ctrl+l で 3 枚目、Ctrl+h で 2 枚目に替わり、Esc で閉じると画像の段に戻って 2 枚目が選ばれている", async () => {
    const { controller } = await openImages(["img-a", "img-b", "img-c"]);
    press("h");
    press("Enter");
    const modal = () => {
      const dialog = screen.getByRole("dialog");
      return {
        name: dialog.getAttribute("aria-label"),
        src: within(dialog).getByRole("img").getAttribute("src"),
      };
    };
    const opened = modal();
    press("l", { ctrlKey: true });
    const next = modal();
    press("h", { ctrlKey: true });
    const previous = modal();
    press("Escape");
    expect({
      opened,
      next,
      previous,
      dialog: screen.queryByRole("dialog"),
      mode: controller.snapshot().mode,
      selected: selected(),
      focused: document.activeElement === screen.getByRole("listbox", { name: "貼った画像" }),
    }).toEqual({
      opened: { name: "画像 2 / 3", src: imageUrl("img-b") },
      next: { name: "画像 3 / 3", src: imageUrl("img-c") },
      previous: { name: "画像 2 / 3", src: imageUrl("img-b") },
      dialog: null,
      mode: "IMAGE",
      selected: 2,
      focused: true,
    });
  });
  it("画像の段の Esc か Ctrl+w k で本文の Normal、i で本文の Insert へ戻る", async () => {
    const { controller } = await openImages(["img-a", "img-b"]);
    const body = () => ({
      mode: controller.snapshot().mode,
      selected: selected(),
      focused: document.activeElement === prompt().contentDOM,
    });
    press("Escape");
    expect(body()).toEqual({ mode: "NORMAL", selected: 0, focused: true });
    press("w", { ctrlKey: true });
    press("j");
    press("w", { ctrlKey: true });
    press("k");
    expect(body()).toEqual({ mode: "NORMAL", selected: 0, focused: true });
    press("w", { ctrlKey: true });
    press("j");
    press("i");
    expect({
      mode: controller.snapshot().mode,
      focused: document.activeElement === prompt().contentDOM,
      insert: getCM(prompt())?.state.vim?.insertMode,
    }).toEqual({ mode: "INSERT", focused: true, insert: true });
  });
  it("入力欄の外へ移るかコマンド行を開くと画像の段を抜け、戻ると本文の Normal になる", async () => {
    const { controller } = await openImages(["img-a", "img-b"]);
    let passed = false;
    act(() => {
      passed = fireEvent.keyDown(document.activeElement!, { key: "r", metaKey: true });
    });
    press(":");
    expect({ passed, command: controller.snapshot().command, selected: selected() }).toEqual({
      passed: true,
      command: "",
      selected: 2,
    });
    act(() => controller.closeCommand());
    expect({
      mode: controller.snapshot().mode,
      focused: document.activeElement === prompt().contentDOM,
      selected: selected(),
    }).toEqual({ mode: "NORMAL", focused: true, selected: 0 });
    press("w", { ctrlKey: true });
    press("j");
    press("w", { ctrlKey: true });
    press("h");
    const hint = () =>
      screen.getByText("画像 2 件 (送信時に一緒に送る)", { exact: true }).parentElement!
        .textContent;
    const onMain = hint();
    expect({ active: controller.snapshot().active, selected: selected() }).toEqual({
      active: "main",
      selected: 0,
    });
    press("w", { ctrlKey: true });
    press("j");
    expect({
      active: controller.snapshot().active,
      mode: controller.snapshot().mode,
      focused: document.activeElement === prompt().contentDOM,
      selected: selected(),
    }).toEqual({ active: "prompt", mode: "NORMAL", focused: true, selected: 0 });
    press("w", { ctrlKey: true });
    press("j");
    act(() => main().contentDOM.focus());
    const clicked = {
      active: controller.snapshot().active,
      mode: controller.snapshot().mode,
      selected: selected(),
      hint: hint(),
    };
    press("w", { ctrlKey: true });
    press("k");
    expect({ clicked, afterUp: controller.snapshot().active }).toEqual({
      clicked: { active: "main", mode: "NORMAL", selected: 0, hint: onMain },
      afterUp: "main",
    });
  });
  it("別の端末の保存で画像が変わっても選んだ画像を選び続け、消えたら同じ位置の画像を選ぶ", async () => {
    const { session, data } = await openImages(["img-a", "img-b", "img-c"]);
    press("h");
    const remote = async (images: string[], updatedAt: number) => {
      data.draft = { text: "本文", images, updatedAt, updatedBy: "other" };
      await act(async () => {
        session.receive({
          topic: "conversation:c1",
          seq: 0,
          type: "changed",
          payload: { parts: ["draft"] },
        });
      });
      await flush();
    };
    await remote(["img-x", "img-a", "img-b", "img-c"], 20);
    expect(thumbnails().map(({ number, selected }) => ({ number, selected }))).toEqual([
      { number: "1", selected: false },
      { number: "2", selected: false },
      { number: "3", selected: true },
      { number: "4", selected: false },
    ]);
    await remote(["img-x", "img-a", "img-c"], 30);
    expect(thumbnails()).toEqual([
      { number: "1", src: imageUrl("img-x"), selected: false },
      { number: "2", src: imageUrl("img-a"), selected: false },
      { number: "3", src: imageUrl("img-c"), selected: true },
    ]);
  });
  it.each([
    {
      operation: "d",
      remove: async () => {
        press("w", { ctrlKey: true });
        press("j");
        press("d");
        await act(async () => {});
        press("Escape");
      },
      images: ["img-q1"],
    },
    {
      operation: ":images clear",
      remove: async (controller: BufferController) => {
        await act(async () => controller.command("images clear"));
      },
      images: [],
    },
  ])(
    "届く前の指示を直している入力欄では、$operation がその指示の画像を外し、書きかけを保存しない",
    async ({ remove, images }) => {
      const data = structuredClone(snapshot);
      data.draft = { text: "書きかけ", images: ["draft-image"], updatedAt: 10, updatedBy: "other" };
      data.queue = [
        {
          id: "queued",
          text: "預けた本文",
          images: ["img-q1", "img-q2"],
          position: 1,
          stockItemId: null,
          clientId: null,
          createdAt: 0,
        },
      ];
      const editQueue = vi.fn<ConversationApi["editQueue"]>(async () => ({}));
      const api = fakeApi({ get: async () => structuredClone(data), editQueue });
      const scheduled = new Set<() => void>();
      const { controller } = await mount(api, [], (fn) => {
        scheduled.add(fn);
        return () => scheduled.delete(fn);
      });
      act(() => main().dispatch({ selection: { anchor: 0 } }));
      await act(async () => controller.run("item.edit"));
      const input = EditorView.findFromDOM(
        screen.getByRole("textbox", { name: "預けた指示を直す (1 / 1 件目)" }),
      )!;
      key(input, "Escape");
      await remove(controller);
      await act(async () => {
        [...scheduled].forEach((fn) => {
          scheduled.delete(fn);
          fn();
        });
      });
      const savedBeforeSubmit = vi.mocked(api.saveDraft).mock.calls.map(([, body]) => body);
      key(input, "Enter");
      await flush();
      expect({ savedBeforeSubmit, edited: editQueue.mock.calls }).toEqual({
        savedBeforeSubmit: [],
        edited: [["c1", "queued", { text: "預けた本文", images }]],
      });
    },
  );
  it(":images clear は、入力欄を開いていなければエラーを出し、開いた入力欄の画像をすべて外す", async () => {
    const { api } = withDraft(["img-a", "img-b"]);
    const { controller } = await mount(api);
    key(prompt(), "Escape");
    key(prompt(), "Escape");
    await flush();
    await act(async () => controller.command("images clear"));
    expect(controller.snapshot().notice).toEqual({
      message: "画像を貼れる入力欄を開いてから使ってください",
      kind: "error",
    });
    key(main(), "i");
    await act(async () => controller.command("images clear"));
    expect({
      images: screen.queryByRole("listbox", { name: "貼った画像" }),
      saved: vi.mocked(api.saveDraft).mock.calls.map(([, body]) => body.images),
    }).toEqual({ images: null, saved: [[]] });
  });
  it("下の隣の分割ウィンドウがあるときは Ctrl+w i で画像の段へ移り、Ctrl+w j は下の分割ウィンドウへ移り、ヒントは Ctrl+w i になる", async () => {
    const { data, api } = withDraft(["img-a", "img-b"]);
    const controller = new BufferController({ url: "/conversations/c1" });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    controller.focusSplit("w1");
    const session = new ConversationSession("c1", api, controller, {
      clientId: "tab",
      id: () => "message-id",
      now: () => 1000,
      schedule: (fn, ms) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
    });
    await session.load();
    render(
      <Layout
        controller={controller}
        main={null}
        renderSplit={(id) =>
          id === "w1" ? <ConversationPage session={session} /> : <div>下の画面</div>
        }
      />,
    );
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    key(main(), "i");
    key(prompt(), "Escape");
    const hint = () =>
      screen.getByText("画像 2 件 (送信時に一緒に送る)", { exact: true }).parentElement!
        .textContent;
    expect(hint()).toContain("Ctrl+w i 画像を選ぶ");
    expect(data.draft?.images).toEqual(["img-a", "img-b"]);
    press("w", { ctrlKey: true });
    press("i");
    expect({ selected: selected(), mode: controller.snapshot().mode }).toEqual({
      selected: 2,
      mode: "IMAGE",
    });
    press("Escape");
    press("w", { ctrlKey: true });
    press("j");
    expect(controller.snapshot().splitId).toBe("w2");
  });
  it("上の隣の分割ウィンドウがある分割では画像の段のヒントに Ctrl+w k 本文へを出さず、無い分割では出し、フォーカスのない分割のヒントもその分割の隣に従う", async () => {
    const makeApi = (id: string, title: string) => {
      const data = structuredClone(snapshot);
      data.conversation = { ...data.conversation, id, title, lastSeq: 1 };
      data.draft = {
        text: "本文",
        images: ["img-a", "img-b"],
        updatedAt: 10,
        updatedBy: "other",
      };
      return fakeApi({
        get: async () => structuredClone(data),
        events: async () => ({
          events: [
            {
              seq: 1,
              createdAt: 0,
              type: "assistant_text",
              payload: { text: "既存", parent_tool_use_id: null },
            },
          ],
          hasMore: false,
          lastSeq: 1,
        }),
      });
    };
    const env = {
      clientId: "tab",
      id: () => "message-id",
      now: () => 1000,
      schedule: (fn: () => void, ms: number) => {
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
    };
    const controller = new BufferController({ url: "/conversations/c1" });
    await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    const session1 = new ConversationSession("c1", makeApi("c1", "予約 API"), controller, env);
    const session2 = new ConversationSession("c2", makeApi("c2", "見積もり"), controller, env);
    await session1.load();
    await session2.load();
    render(
      <Layout
        controller={controller}
        main={null}
        renderSplit={(id) =>
          id === "w1" ? (
            <ConversationPage session={session1} />
          ) : (
            <ConversationPage session={session2} />
          )
        }
      />,
    );
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    const split = (id: string) =>
      document.querySelector<HTMLElement>(`[data-split-window="${id}"]`)!;
    const viewOf = (id: string) => {
      const region = within(split(id)).getByRole("region", {
        name: id === "w1" ? "予約 API" : "見積もり",
      });
      return EditorView.findFromDOM(region.querySelector<HTMLElement>(".cm-editor")!)!;
    };
    const openPromptIn = (id: string) => {
      key(viewOf(id), "i");
      key(
        EditorView.findFromDOM(within(split(id)).getByRole("textbox", { name: "指示" })!)!,
        "Escape",
      );
    };
    const hintOf = (id: string) =>
      within(split(id)).getByText("画像 2 件 (送信時に一緒に送る)", { exact: true }).parentElement!
        .textContent;
    openPromptIn("w2");
    const w2Normal = hintOf("w2");
    act(() => {
      controller.focusSplit("w1");
    });
    const w2Background = hintOf("w2");
    openPromptIn("w1");
    const w1Normal = hintOf("w1");
    press("w", { ctrlKey: true });
    press("i");
    const w1Image = hintOf("w1");
    act(() => {
      controller.focusSplit("w2");
    });
    act(() => controller.focus("prompt"));
    press("w", { ctrlKey: true });
    press("j");
    const w2Image = hintOf("w2");
    expect({ w2Normal, w2Background, w1Normal, w1Image, w2Image }).toEqual({
      w2Normal:
        "Enter 送る　Ctrl+Enter 送る　Esc 閉じる (書きかけは残る)画像 2 件 (送信時に一緒に送る)Ctrl+w j 画像を選ぶ",
      w2Background:
        "Enter 送る　Ctrl+Enter 送る　Esc 閉じる (書きかけは残る)画像 2 件 (送信時に一緒に送る)Ctrl+w j 画像を選ぶ",
      w1Normal:
        "Enter 送る　Ctrl+Enter 送る　Esc 閉じる (書きかけは残る)画像 2 件 (送信時に一緒に送る)Ctrl+w i 画像を選ぶ",
      w1Image: "h l 選ぶ　d 外す　Enter 開く　Ctrl+w k 本文へ画像 2 件 (送信時に一緒に送る)",
      w2Image: "h l 選ぶ　d 外す　Enter 開く画像 2 件 (送信時に一緒に送る)",
    });
  });
});

it("背景の分割の空の会話は入力欄を自分の分割に開き、横のファイルの幅判定に自分の分割の mainWidth を使う", async () => {
  const empty = structuredClone(snapshot);
  empty.conversation = { ...empty.conversation, id: "c2", title: "空の会話" };
  const api = fakeApi({
    get: async (id) => structuredClone(id === "c2" ? empty : snapshot),
    events: async () => ({ events: [], hasMore: false, lastSeq: 0 }),
  });
  const controller = new BufferController({ url: "/" });
  await controller.openInNewSplit("vertical", "/conversations/c2", "none");
  const [w1, w2] = controller.splitWindows.ids();
  controller.positions.setSideFile("c2", { path: "src/order.ts" });
  const mainWidth = vi.fn((splitId?: string) => (splitId === w2 ? 40 : 0));
  const files = {
    list: vi.fn(async () => ({
      files: ["src/order.ts"],
      changed: [],
      truncated: false,
    })),
    content: vi.fn(async (_id: string, path: string) => ({
      path,
      kind: "text" as const,
      size: 1,
      content: "x",
    })),
    search: vi.fn(),
    changes: vi.fn(async () => ({ files: [] })),
    threads: vi.fn(async () => []),
    open: vi.fn(),
  } as unknown as FilesApi;
  const socket: RealtimeSocket = {
    onopen: null,
    onclose: null,
    onmessage: null,
    onerror: null,
    send() {},
    close() {},
  };
  const workspace = createConversationWorkspace(
    api,
    controller,
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    () => socket,
    { files, mainWidth },
  );
  const stop = workspace.start();
  socket.onopen?.();
  controller.focusSplit(w1);
  const content = await workspace.loadScreen({ kind: "conversation", id: "c2" }, w2);
  const mounted = render(
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) => (id === w2 && content.kind === "ready" ? content.content : <div />)}
    />,
  );
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  const side = await screen.findByRole("region", { name: /^src\/order\.ts/ });
  expect({
    focused: controller.snapshot().splitId,
    activePrompt: controller.snapshot().prompt,
    storedPrompt: controller.splitPromptsFor(w2)?.spec.label,
    widthCalls: mainWidth.mock.calls.map(([id]) => id),
    side: side !== null,
  }).toEqual({
    focused: w1,
    activePrompt: null,
    storedPrompt: "指示",
    widthCalls: [w2],
    side: true,
  });
  mounted.unmount();
  act(() => stop());
});

it("背景の分割の入力欄を開いたままサーバーが書きかけを差し替えても、戻ると文・画像数・ヒントが新しい値になる", async () => {
  const data1 = structuredClone(snapshot);
  data1.conversation = { ...data1.conversation, id: "c1", title: "予約 API", lastSeq: 1 };
  const data2 = structuredClone(snapshot);
  data2.conversation = { ...data2.conversation, id: "c2", title: "見積もり", lastSeq: 1 };
  data2.draft = { text: "古い文", images: ["img-a", "img-b"], updatedAt: 10, updatedBy: "other" };
  const events = async () => ({
    events: [
      {
        seq: 1,
        createdAt: 0,
        type: "assistant_text" as const,
        payload: { text: "既存", parent_tool_use_id: null },
      },
    ],
    hasMore: false,
    lastSeq: 1,
  });
  const env = {
    clientId: "tab",
    id: () => "message-id",
    now: () => 1000,
    schedule: (fn: () => void, ms: number) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  };
  const controller = new BufferController({ url: "/conversations/c1" });
  await controller.openInNewSplit("vertical", "/conversations/c2", "none");
  const session1 = new ConversationSession(
    "c1",
    fakeApi({ get: async () => structuredClone(data1), events }),
    controller,
    env,
  );
  const session2 = new ConversationSession(
    "c2",
    fakeApi({ get: async () => structuredClone(data2), events }),
    controller,
    env,
  );
  await session1.load();
  await session2.load();
  render(
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) =>
        id === "w1" ? (
          <ConversationPage session={session1} />
        ) : (
          <ConversationPage session={session2} />
        )
      }
    />,
  );
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  const split = (id: string) => document.querySelector<HTMLElement>(`[data-split-window="${id}"]`)!;
  const viewOf = (id: string) => {
    const region = within(split(id)).getByRole("region", {
      name: id === "w1" ? "予約 API" : "見積もり",
    });
    return EditorView.findFromDOM(region.querySelector<HTMLElement>(".cm-editor")!)!;
  };
  key(viewOf("w2"), "i");
  key(
    EditorView.findFromDOM(within(split("w2")).getByRole("textbox", { name: "指示" })!)!,
    "Escape",
  );
  act(() => {
    controller.focusSplit("w1");
  });
  data2.draft = {
    text: "新しい文",
    images: ["img-a", "img-b", "img-c"],
    updatedAt: 20,
    updatedBy: "other",
  };
  await act(async () => {
    session2.receive({
      topic: "conversation:c2",
      seq: 0,
      type: "changed",
      payload: { parts: ["draft"] },
    });
  });
  await flush();
  const hintOf = () =>
    within(split("w2")).getByText("画像 3 件 (送信時に一緒に送る)", { exact: true }).parentElement!
      .textContent;
  const background = {
    text: EditorView.findFromDOM(
      within(split("w2")).getByRole("textbox", { name: "指示" })!,
    )!.state.doc.toString(),
    hint: hintOf(),
  };
  act(() => {
    controller.focusSplit("w2");
  });
  expect({
    background,
    focused: {
      split: controller.snapshot().splitId,
      text: controller.promptText(),
      hint: hintOf(),
    },
  }).toEqual({
    background: {
      text: "新しい文",
      hint: "Enter 送る　Ctrl+Enter 送る　Esc 閉じる (書きかけは残る)画像 3 件 (送信時に一緒に送る)Ctrl+w j 画像を選ぶ",
    },
    focused: {
      split: "w2",
      text: "新しい文",
      hint: "Enter 送る　Ctrl+Enter 送る　Esc 閉じる (書きかけは残る)画像 3 件 (送信時に一緒に送る)Ctrl+w j 画像を選ぶ",
    },
  });
});

describe("届く前の指示を入力欄で直す", () => {
  const queued = (id: string, text: string, position: number): Snapshot["queue"][number] => ({
    id,
    text,
    images: [],
    position,
    stockItemId: null,
    clientId: null,
    createdAt: position,
  });
  function workingApi() {
    const data = structuredClone(snapshot);
    data.conversation.runState = "working";
    data.queue = [
      queued("q1", "BOM 付きのときも確かめて", 1),
      queued("q2", "終わったらテストの件数を教えて", 2),
    ];
    const saveDraft = vi.fn<ConversationApi["saveDraft"]>(async (_id, body) => {
      data.draft = {
        text: body.text,
        images: body.images,
        updatedAt: body.editedAt,
        updatedBy: body.clientId,
      };
      return { draft: data.draft, applied: true };
    });
    const editQueue = vi.fn<ConversationApi["editQueue"]>(async () => ({}));
    return { data, api: fakeApi({ get: async () => structuredClone(data), saveDraft, editQueue }) };
  }
  const input = (controller: BufferController) =>
    EditorView.findFromDOM(
      screen.getByRole("textbox", { name: controller.snapshot().prompt!.label }),
    )!;

  async function finishPrompt(text = "前\n") {
    const { api, data } = workingApi();
    data.draft = { text, images: [], updatedAt: 1, updatedBy: "other" };
    const { controller, session } = await mount(api);
    const submit = vi.fn(async () => {});
    act(() => session.proposeFinish("", submit));
    return { api, data, controller, session, submit };
  }
  function focusEnd(controller: BufferController) {
    act(() => controller.focus("prompt"));
    const editor = input(controller);
    act(() => editor.dispatch({ selection: { anchor: editor.state.doc.length } }));
  }
  it("確定事項の :r! を実行する前に共有下書きが変われば、最新の本文の下に結果を入れて保存する", async () => {
    const { api, data, controller, session } = await finishPrompt();
    data.draft = { images: [], updatedBy: "other", text: "更新した本文\n", updatedAt: 2 };
    await act(() => session.refresh());
    focusEnd(controller);
    await runShellRead(controller, "echo 結果", { output: "結果" });
    await act(async () => controller.closePrompt());
    expect(vi.mocked(api.saveDraft).mock.calls.map(([, body]) => body.text)).toEqual([
      "更新した本文\n\n結果",
    ]);
  });
  it("確定事項の :r! を実行しているあいだに共有下書きが変われば、追記せず最新の本文を残す", async () => {
    const { api, data, controller, session } = await finishPrompt();
    const shell = await startShellRead(controller, "echo 結果");
    data.draft = { images: [], updatedBy: "other", text: "更新した本文\n", updatedAt: 2 };
    await act(() => session.refresh());
    shell.frame({ type: "output", data: "結果" });
    shell.frame({ type: "exit", code: 0, signal: null });
    expect(screen.getByRole("alert").textContent).toBe("! 入力欄が変わったため追記しませんでした");
    expect(input(controller).state.doc.toString()).toBe("前\n");
    await act(() => controller.submitPrompt(controller.promptText()));
    expect(input(controller).state.doc.toString()).toBe("更新した本文\n");
    await act(async () => controller.closePrompt());
    expect(vi.mocked(api.saveDraft).mock.calls.map(([, body]) => body.text)).toEqual([]);
  });
  it("確定事項の :r! は追記後の本文が 1 万文字ちょうどなら入れ、1 文字超えるときは断る", async () => {
    const { controller } = await finishPrompt("");
    await runShellRead(controller, "echo over", { output: "あ".repeat(10000) });
    expect(controller.promptText()).toBe("");
    expect(controller.snapshot().notice?.message).toBe(
      "本文は 10,000 文字までです。出力を絞って実行してください",
    );
    const exact = "あ".repeat(9999);
    await runShellRead(controller, "echo exact", { output: exact });
    expect(controller.promptText()).toBe(`\n${exact}`);
  });
  it("結果を挿入して保存した確定事項が別端末で変わったら、古い結果をストックに入れない", async () => {
    const { controller, session, data, submit } = await finishPrompt("");
    type(input(controller), "結果");
    await act(() => session.saveDraft());
    data.draft = { text: "更新", images: [], updatedAt: 2000, updatedBy: "other" };
    await act(() => session.refresh());
    await act(() => controller.submitPrompt(controller.promptText()));
    expect([
      controller.snapshot().prompt?.label,
      controller.promptText(),
      submit.mock.calls,
    ]).toEqual(["確定事項", "更新", []]);
  });
  async function finishDuringSave() {
    const f = await finishPrompt("");
    const response = deferred<Awaited<ReturnType<ConversationApi["saveDraft"]>>>();
    vi.mocked(f.api.saveDraft).mockReturnValueOnce(response.promise);
    type(input(f.controller), "結果");
    const saving = f.session.saveDraft();
    const finishing = f.controller.submitPrompt(f.controller.promptText());
    const respond = (text: string) =>
      act(async () => {
        response.resolve({
          applied: false,
          draft: { text, images: [], updatedAt: 2000, updatedBy: "other" },
        });
        await Promise.all([saving, finishing]);
      });
    return { ...f, respond };
  }
  it("確定事項の保存待ちに別端末の本文が届いたら、再び確定するまで新しい本文を欄に残す", async () => {
    const { controller, submit, respond } = await finishDuringSave();
    await respond("別端末の本文");
    expect([controller.snapshot().prompt?.label, submit.mock.calls]).toEqual(["確定事項", []]);
    expect(input(controller).state.doc.toString()).toBe("別端末の本文");
    await act(() => controller.submitPrompt(controller.promptText()));
    expect(submit).toHaveBeenCalledWith("別端末の本文", expect.any(Function));
  });
  it("確定事項の保存待ちに別端末から同じ本文が届いたら、そのままストックに入れる", async () => {
    const { controller, submit, respond } = await finishDuringSave();
    await respond("結果");
    expect(submit).toHaveBeenCalledWith("結果", expect.any(Function));
    expect(controller.snapshot().prompt).toBeNull();
  });
  it("確定事項の保存待ちに手元で追記したら、古い本文を確定せず追記した下書きを保存する", async () => {
    const { controller, api, submit, respond } = await finishDuringSave();
    type(input(controller), "を追記");
    await respond("結果");
    expect({
      text: input(controller).state.doc.toString(),
      saved: vi.mocked(api.saveDraft).mock.calls.map(([, body]) => body.text),
      submitted: submit.mock.calls,
    }).toEqual({ text: "結果を追記", saved: ["結果", "結果を追記"], submitted: [] });
  });
  it("確定事項の保存待ちに同じ本文で欄を開き直したら、前の確定操作は取り消す", async () => {
    const { controller, session, submit, respond } = await finishDuringSave();
    act(() => controller.closePrompt());
    act(() => session.proposeFinish("", async () => {}));
    await respond("結果");
    expect([input(controller).state.doc.toString(), submit.mock.calls]).toEqual(["結果", []]);
  });
  it("保存前の確定事項は別端末で下書きが変わっても手元の編集に結果を加えて保存する", async () => {
    const { controller, session, api, data } = await finishPrompt("");
    type(input(controller), "手元\n");
    data.draft = { text: "更新", images: [], updatedAt: 2, updatedBy: "other" };
    await act(() => session.refresh());
    act(() => controller.focus("prompt"));
    type(input(controller), "結果");
    await act(async () => controller.closePrompt());
    expect(vi.mocked(api.saveDraft).mock.calls.map(([, body]) => body.text)).toEqual([
      "手元\n結果",
    ]);
  });
  it("預けた指示は別件の追加時には保ち、本文が替わったら新しい引用と画像を使う", async () => {
    const { api, data } = workingApi();
    const item = { ...queued("q1", "指示\n> 引用\n\n前\n", 1), stockItemId: "s" };
    data.queue = [item];
    const { controller, session } = await mount(api);
    key(main(), "i");
    key(input(controller), "ArrowUp");
    await flush();
    data.queue.push(queued("q2", "別件", 2));
    await act(() => session.refresh());
    data.queue[0] = { ...item, text: "指示\n> 新しい引用\n\n更新\n", images: ["photo"] };
    await act(() => session.refresh());
    expect([controller.snapshot().mode, controller.promptText()]).toEqual(["INSERT", "更新\n"]);
    type(input(controller), "追記");
    await act(() => controller.submitPrompt(controller.promptText()));
    expect(vi.mocked(api.editQueue).mock.calls).toEqual([
      ["c1", "q1", { text: "指示\n> 新しい引用\n\n更新\n追記", images: ["photo"] }],
    ]);
  });
  it("預けた指示の編集では前置きと引用を戻す長さも含め、:r! の追記後の本文が上限ちょうどなら入れ、1 文字超えるときは断って保存しない", async () => {
    const { api, data } = workingApi();
    const head = "指示\n> 引用\n\n";
    data.queue = [{ ...queued("q1", head + "本文\n", 1), stockItemId: "s" }];
    const { controller } = await mount(api);
    key(main(), "i");
    key(input(controller), "ArrowUp");
    await flush();
    const target = { projectId: "p1", conversationId: "c1", worktreeId: null };
    await runShellRead(controller, "echo over", { output: "a".repeat(99988), target });
    expect([controller.promptText(), controller.snapshot().notice?.message]).toEqual([
      "本文\n",
      "本文と合わせて 10 万文字を超えます。出力を絞って実行してください",
    ]);
    const exact = "a".repeat(99987);
    await runShellRead(controller, "echo exact", { output: exact, target });
    expect(controller.promptText()).toBe(`本文\n\n${exact}`);
    await act(() => controller.submitPrompt(controller.promptText()));
    expect(
      vi.mocked(api.editQueue).mock.calls.map(([id, item, body]) => [id, item, body.text]),
    ).toEqual([["c1", "q1", head + "本文\n\n" + exact]]);
  });
  it("↑ で届く前の指示を新しい順に呼び出し、↓ で書きかけに戻ると、書きかけが元のまま残っている", async () => {
    const { api } = workingApi();
    const { controller } = await mount(api);
    key(main(), "i");
    act(() => prompt().dispatch({ changes: { from: 0, insert: "書きかけの文" } }));
    const shown = () => ({
      label: controller.snapshot().prompt?.label,
      text: input(controller).state.doc.toString(),
    });
    const press = async (arrow: string) => {
      key(input(controller), arrow);
      await flush();
      return shown();
    };
    expect([
      await press("ArrowUp"),
      await press("ArrowUp"),
      await press("ArrowDown"),
      await press("ArrowDown"),
    ]).toEqual([
      { label: "預けた指示を直す (2 / 2 件目)", text: "終わったらテストの件数を教えて" },
      { label: "預けた指示を直す (1 / 2 件目)", text: "BOM 付きのときも確かめて" },
      { label: "預けた指示を直す (2 / 2 件目)", text: "終わったらテストの件数を教えて" },
      { label: "指示", text: "書きかけの文" },
    ]);
    expect(vi.mocked(api.saveDraft).mock.calls.map(([, body]) => body.text)).toEqual([
      "書きかけの文",
    ]);
    expect(vi.mocked(api.editQueue).mock.calls).toEqual([]);
  });

  it("Insert のまま Ctrl+Enter を押すと、AI が作業中なら止めてすぐに送る", async () => {
    const { api, data } = workingApi();
    data.queue = [];
    const { controller } = await mount(api);
    key(main(), "i");
    act(() => prompt().dispatch({ changes: { from: 0, insert: "急ぎの指示" } }));
    key(prompt(), "Enter", { ctrlKey: true });
    await flush();
    expect({
      sent: vi.mocked(api.send).mock.calls,
      notice: controller.snapshot().notice,
      prompt: controller.snapshot().prompt,
    }).toEqual({
      sent: [
        [
          "c1",
          { text: "急ぎの指示", images: [], mode: "interrupt", clientMessageId: "message-id" },
        ],
      ],
      notice: null,
      prompt: null,
    });
  });
});

describe("（US-015）送った発言の取り消し", () => {
  const sent: Event = {
    seq: 1,
    createdAt: 1000,
    type: "user_message",
    payload: {
      text: "直して",
      images: [],
      origin: "developer",
      client_ids: ["message-id"],
      client_receipts: [{ client_id: "message-id", result: "delivered", received_at: 1000 }],
      retract: {
        sdk_uuid: "u1",
        resume_at: null,
        first: true,
        before: { run_state: "idle", stop_reason: null, resets_at: null },
      },
    },
  };
  const restored = { text: "直して", images: [], updatedAt: 2000, updatedBy: "tab" };
  async function sendRetractable() {
    const retract = vi.fn<ConversationApi["retract"]>(async () => ({ draft: restored }));
    const { controller, session } = await mount(fakeApi({ retract }));
    key(main(), "i");
    await act(async () => {
      await controller.submitPrompt("直して");
    });
    act(() => session.receiveEvent(sent));
    await flush();
    return { controller, session, retract };
  }

  it("取り消せる発言を送ると「送りました。u で取り消せます」を出し、u を押すとその発言を取り消して、戻った文で入力欄を開く", async () => {
    const { controller, retract } = await sendRetractable();
    const notice = controller.snapshot().notice;
    act(() => controller.closePrompt());

    key(main(), "u");
    await flush();

    expect({
      notice,
      retracted: retract.mock.calls,
      prompt: prompt().state.doc.toString(),
    }).toEqual({
      notice: { message: "送りました。u で取り消せます", kind: "info" },
      retracted: [["c1", "message-id", sent.seq]],
      prompt: "直して",
    });
  });

  it.each([
    { order: ["dd", "send"], undone: "送った発言を取り消す" },
    { order: ["send", "dd"], undone: "預けた指示を預け直す" },
  ] as const)(
    "$order の順に操作して u を押すと、あとの操作を戻して$undone",
    async ({ order, undone }) => {
      const api = persistentQueueApi({
        id: "queue-1",
        text: "後の指示",
        images: [],
        position: 1,
        stockItemId: null,
        clientId: null,
        createdAt: 0,
      });
      const retract = vi.fn<ConversationApi["retract"]>(async () => ({ draft: restored }));
      api.retract = retract;
      const { controller, session } = await mount(api);
      const operations = {
        dd: async () => {
          const view = main();
          const row = Array.from({ length: view.state.doc.lines }, (_, i) =>
            view.state.doc.line(i + 1),
          ).find((line) => line.text === "届く前の指示: 後の指示")!;
          act(() => view.dispatch({ selection: { anchor: row.from } }));
          key(view, "d");
          key(view, "d");
          await flush();
        },
        send: async () => {
          key(main(), "i");
          await act(async () => {
            await controller.submitPrompt("直して");
          });
          act(() => session.receiveEvent(sent));
          act(() => controller.closePrompt());
        },
      };
      for (const operation of order) await operations[operation]();

      key(main(), "u");
      await flush();

      expect({
        retracted: retract.mock.calls.length > 0,
        requeued: vi.mocked(api.send).mock.calls.some(([, body]) => body.restoreDraft),
      }).toEqual(
        undone === "送った発言を取り消す"
          ? { retracted: true, requeued: false }
          : { retracted: false, requeued: true },
      );
    },
  );

  it("送ったあとに入力欄に書いた文は、u で取り消す前に書きかけとして保存する", async () => {
    const calls: string[] = [];
    const retract = vi.fn<ConversationApi["retract"]>(async () => {
      calls.push("retract");
      return { draft: restored };
    });
    let saved = () => {};
    const saveDraft = vi.fn<ConversationApi["saveDraft"]>(async (_id, body) => {
      calls.push(`save:${body.text}`);
      await new Promise<void>((resolve) => {
        saved = resolve;
      });
      calls.push("saved");
      return {
        draft: { ...body, updatedAt: body.editedAt, updatedBy: body.clientId },
        applied: true,
      };
    });
    const { controller, session } = await mount(fakeApi({ retract, saveDraft }));
    key(main(), "i");
    await act(async () => {
      await controller.submitPrompt("直して");
    });
    act(() => session.receiveEvent(sent));
    type(prompt(), "書き足す");
    act(() => controller.closePrompt());

    key(main(), "u");
    await flush();
    await act(async () => saved());
    await flush();

    expect(calls).toEqual(["save:書き足す", "saved", "retract"]);
  });

  const retractPending = "送った発言を取り消しています。入力欄は、取り消しの結果が出てから使えます";
  function pendingRetract(draft: Draft | null) {
    let respond = () => {};
    let refuse = () => {};
    const retract = vi.fn<ConversationApi["retract"]>(
      () =>
        new Promise((resolve, reject) => {
          respond = () => resolve({ draft });
          refuse = () =>
            reject(new ConversationApiError(409, "conflict", "取り消せる時間を過ぎました"));
        }),
    );
    return { retract, respond: () => respond(), refuse: () => refuse() };
  }

  it("u の応答を待つあいだは、i を押しても入力欄を開かずに取り消し中の案内を出し、応答が届くと戻った文で入力欄を開く", async () => {
    const pending = pendingRetract(restored);
    const { controller, session } = await mount(fakeApi({ retract: pending.retract }));
    key(main(), "i");
    await act(async () => {
      await controller.submitPrompt("直して");
    });
    act(() => session.receiveEvent(sent));
    act(() => controller.closePrompt());
    key(main(), "u");
    await flush();

    key(main(), "i");
    const waiting = {
      prompt: controller.snapshot().prompt?.label ?? null,
      notice: controller.snapshot().notice,
    };
    await act(async () => pending.respond());
    await flush();

    expect({ waiting, prompt: prompt().state.doc.toString() }).toEqual({
      waiting: { prompt: null, notice: { message: retractPending, kind: "error" } },
      prompt: "直して",
    });
  });

  it("u の応答を待つあいだは、確定事項の入力欄を開かずに取り消し中の案内を出す", async () => {
    const pending = pendingRetract(restored);
    const { controller, session } = await mount(fakeApi({ retract: pending.retract }));
    key(main(), "i");
    await act(async () => {
      await controller.submitPrompt("直して");
    });
    act(() => session.receiveEvent(sent));
    act(() => controller.closePrompt());
    key(main(), "u");
    await flush();

    act(() => session.proposeFinish("確定事項の案", async () => {}));
    const waiting = {
      prompt: controller.snapshot().prompt?.label ?? null,
      notice: controller.snapshot().notice,
    };
    await act(async () => pending.respond());
    await flush();

    expect(waiting).toEqual({ prompt: null, notice: { message: retractPending, kind: "error" } });
  });

  it("u を押してから応答が届くまでは、取り消す前の書きかけの保存の最中も含めて、開いたままの入力欄に書けず、書きかけの文を送れない", async () => {
    const pending = pendingRetract({ ...restored, text: "書き足す\n\n直して" });
    let saved = () => {};
    const saveDraft = vi.fn<ConversationApi["saveDraft"]>(async (_id, body) => {
      await new Promise<void>((resolve) => {
        saved = resolve;
      });
      return {
        draft: { ...body, updatedAt: body.editedAt, updatedBy: body.clientId },
        applied: true,
      };
    });
    const api = fakeApi({ retract: pending.retract, saveDraft });
    const { controller, session } = await mount(api);
    key(main(), "i");
    await act(async () => {
      await controller.submitPrompt("直して");
    });
    act(() => session.receiveEvent(sent));
    type(prompt(), "書き足す");
    act(() => controller.focus("main"));
    key(main(), "u");
    await flush();

    type(prompt(), "、途中");
    const typed = prompt().state.doc.toString();
    await act(async () => {
      await controller.submitPrompt("書き足す");
    });
    const notice = controller.snapshot().notice;
    await act(async () => saved());
    await flush();
    await act(async () => pending.respond());
    await flush();

    expect({
      typed,
      notice,
      sent: vi.mocked(api.send).mock.calls.map(([, body]) => body.text),
      prompt: prompt().state.doc.toString(),
    }).toEqual({
      typed: "書き足す",
      notice: { message: retractPending, kind: "error" },
      sent: ["直して"],
      prompt: "書き足す\n\n直して",
    });
  });

  it("まとめて貼った画像を貼り終える前に u を押すと、まだ送り始めていない画像も送って書きかけに入れ、すべて届いてから書きかけを保存し、そのあとで取り消しを送る", async () => {
    const calls: string[] = [];
    const uploaded = new Map<string, () => void>();
    const upload = vi.fn<ConversationApi["upload"]>(
      (_id, file) =>
        new Promise((resolve) => {
          uploaded.set(file.name, () => resolve({ image: { id: file.name.replace(".png", "") } }));
        }),
    );
    const saveDraft = vi.fn<ConversationApi["saveDraft"]>(async (_id, body) => {
      calls.push(`save:${body.text}:${body.images.join(",")}`);
      return {
        draft: { ...body, updatedAt: body.editedAt, updatedBy: body.clientId },
        applied: true,
      };
    });
    const retract = vi.fn<ConversationApi["retract"]>(async () => {
      calls.push("retract");
      return { draft: restored };
    });
    const { controller, session } = await mount(fakeApi({ upload, saveDraft, retract }));
    key(main(), "i");
    await act(async () => {
      await controller.submitPrompt("直して");
    });
    act(() => session.receiveEvent(sent));
    act(() => {
      fireEvent.paste(prompt().contentDOM, {
        clipboardData: {
          files: [
            new File(["image"], "image-1.png", { type: "image/png" }),
            new File(["image"], "image-2.png", { type: "image/png" }),
          ],
        },
      });
    });
    act(() => controller.focus("main"));

    key(main(), "u");
    await flush();
    await act(async () => uploaded.get("image-1.png")?.());
    await flush();
    const first = { uploads: upload.mock.calls.map(([, file]) => file.name), calls: [...calls] };
    await act(async () => uploaded.get("image-2.png")?.());
    await flush();

    expect({ first, calls }).toEqual({
      first: { uploads: ["image-1.png", "image-2.png"], calls: [] },
      calls: ["save::image-1,image-2", "retract"],
    });
  });

  it("画像を貼り終える前に u を押すと、画像が届くまでのあいだも、開いたままの入力欄に書けず、書きかけを送れず、新しく貼った画像を送らない", async () => {
    let uploaded = () => {};
    const upload = vi
      .fn<ConversationApi["upload"]>(async () => ({ image: { id: "image-2" } }))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            uploaded = () => resolve({ image: { id: "image-1" } });
          }),
      );
    const retract = vi.fn<ConversationApi["retract"]>(async () => ({ draft: restored }));
    const api = fakeApi({ upload, retract });
    const { controller, session } = await mount(api);
    key(main(), "i");
    await act(async () => {
      await controller.submitPrompt("直して");
    });
    act(() => session.receiveEvent(sent));
    const paste = (name: string) =>
      act(() => {
        fireEvent.paste(prompt().contentDOM, {
          clipboardData: { files: [new File(["image"], name, { type: "image/png" })] },
        });
      });
    paste("image-1.png");
    act(() => controller.focus("main"));
    key(main(), "u");
    await flush();

    type(prompt(), "途中");
    const typed = prompt().state.doc.toString();
    await act(async () => {
      await controller.submitPrompt("書き換え");
    });
    paste("image-2.png");
    await flush();
    const notice = controller.snapshot().notice;
    await act(async () => uploaded());
    await flush();

    expect({
      typed,
      notice,
      sent: vi.mocked(api.send).mock.calls.map(([, body]) => body.text),
      uploads: upload.mock.calls.map(([, file]) => file.name),
      retracted: retract.mock.calls,
    }).toEqual({
      typed: "",
      notice: { message: retractPending, kind: "error" },
      sent: ["直して"],
      uploads: ["image-1.png"],
      retracted: [["c1", "message-id", sent.seq]],
    });
  });

  it("u で取り消せなかったら、入力欄を開いて書けるように戻す", async () => {
    const pending = pendingRetract(null);
    const { controller, session } = await mount(fakeApi({ retract: pending.retract }));
    key(main(), "i");
    await act(async () => {
      await controller.submitPrompt("直して");
    });
    act(() => session.receiveEvent(sent));
    act(() => controller.closePrompt());
    key(main(), "u");
    await flush();
    await act(async () => pending.refuse());
    await flush();

    key(main(), "i");
    type(prompt(), "書き直す");

    expect(prompt().state.doc.toString()).toBe("書き直す");
  });

  it("書きかけを保存できずに u で取り消せなかったあと、もう一度 u を押すと取り消しを送る", async () => {
    const saveDraft = vi
      .fn<ConversationApi["saveDraft"]>()
      .mockRejectedValueOnce(
        new ConversationApiError(503, "runner_unavailable", "サーバーにつながりません"),
      )
      .mockImplementation(async (_id, body) => ({
        draft: { ...body, updatedAt: body.editedAt, updatedBy: body.clientId },
        applied: true,
      }));
    const retract = vi.fn<ConversationApi["retract"]>(async () => ({ draft: restored }));
    const { controller, session } = await mount(fakeApi({ saveDraft, retract }));
    key(main(), "i");
    await act(async () => {
      await controller.submitPrompt("直して");
    });
    act(() => session.receiveEvent(sent));
    type(prompt(), "書き足す");
    act(() => controller.focus("main"));
    key(main(), "u");
    await flush();
    const refused = retract.mock.calls.length;

    key(main(), "u");
    await flush();

    expect({ refused, retracted: retract.mock.calls }).toEqual({
      refused: 0,
      retracted: [["c1", "message-id", sent.seq]],
    });
  });

  it("u の応答を待つあいだにもう一度 u を押しても、取り消しを 2 度送らない", async () => {
    const pending = pendingRetract(restored);
    const { controller, session } = await mount(fakeApi({ retract: pending.retract }));
    key(main(), "i");
    await act(async () => {
      await controller.submitPrompt("直して");
    });
    act(() => session.receiveEvent(sent));
    act(() => controller.closePrompt());
    key(main(), "u");
    await flush();

    key(main(), "u");
    await flush();
    await act(async () => pending.respond());
    await flush();

    expect({
      retracted: pending.retract.mock.calls,
      prompt: prompt().state.doc.toString(),
    }).toEqual({ retracted: [["c1", "message-id", sent.seq]], prompt: "直して" });
  });

  it("AI の最初の記録が届くと「送りました。u で取り消せます」を消す", async () => {
    const { controller, session } = await sendRetractable();
    const before = controller.snapshot().notice?.message;

    act(() =>
      session.receiveEvent({
        seq: 2,
        createdAt: 2000,
        type: "assistant_text",
        payload: { text: "見ます", parent_tool_use_id: null },
      }),
    );

    expect({ before, after: controller.snapshot().notice }).toEqual({
      before: "送りました。u で取り消せます",
      after: null,
    });
  });

  it("取り消してから送り直すと、送り直した発言の案内を送り直しから 5 秒まで出す", async () => {
    const clock = fakeClock();
    const retract = vi.fn<ConversationApi["retract"]>(async () => ({ draft: restored }));
    const { controller, session } = await mount(
      fakeApi({ retract }),
      [],
      clock.schedule,
      () => clock.time,
    );
    key(main(), "i");
    await act(async () => {
      await controller.submitPrompt("直して");
    });
    act(() => session.receiveEvent(sent));
    await clock.advance(1000);
    act(() => controller.closePrompt());
    key(main(), "u");
    await flush();
    act(() =>
      session.receiveEvent({
        seq: 2,
        createdAt: 2000,
        type: "retracted",
        payload: { seq: 1, client_id: "message-id" },
      }),
    );
    await act(async () => {
      await controller.submitPrompt("直して");
    });
    act(() => session.receiveEvent({ ...sent, seq: 3, createdAt: 2000 }));

    await clock.advance(4999);
    const before = controller.snapshot().notice?.message;
    await clock.advance(1);

    expect({
      retracted: retract.mock.calls.length,
      before,
      after: controller.snapshot().notice,
    }).toEqual({ retracted: 1, before: "送りました。u で取り消せます", after: null });
  });

  it("取り消しの記録が届くと、取り消した発言とその番の書きかけの返事を会話に出さない", async () => {
    const { controller, session } = await sendRetractable();
    act(() => controller.closePrompt());
    act(() => session.delta("書きかけの返事"));
    await flush();
    const before = main().state.doc.toString();

    act(() =>
      session.receiveEvent({
        seq: 2,
        createdAt: 2000,
        type: "retracted",
        payload: { seq: 1, client_id: "message-id" },
      }),
    );
    await flush();

    expect({ before, after: main().state.doc.toString() }).toEqual({
      before: "直して\n書きかけの返事",
      after: "i で指示を書いて送ると、AI が作業を始めます。",
    });
  });

  it("最初の指示を取り消したあとに新しい発言が届くと、空の会話の案内を消して発言を並べる", async () => {
    const { controller, session } = await sendRetractable();
    act(() => controller.closePrompt());
    act(() =>
      session.receiveEvent({
        seq: 2,
        createdAt: 2000,
        type: "retracted",
        payload: { seq: 1, client_id: "message-id" },
      }),
    );
    await flush();
    const afterRetract = main().state.doc.toString();

    act(() =>
      session.receiveEvent({
        seq: 3,
        createdAt: 3000,
        type: "user_message",
        payload: { text: "新しい指示", images: [], origin: "developer" },
      }),
    );
    await flush();

    expect({ afterRetract, afterMessage: main().state.doc.toString() }).toEqual({
      afterRetract: "i で指示を書いて送ると、AI が作業を始めます。",
      afterMessage: "新しい指示",
    });
  });
});

it("切り替え先を選ぶと自動で渡す上限と同じ会話の古い発言も検索できることを知らせる", async () => {
  const { controller } = await mount();
  key(prompt(), "Escape");
  key(prompt(), "Escape");
  await flush();
  await act(async () => controller.run("conversation.settings"));
  const dialog = within(screen.getByRole("dialog", { name: "会話の設定" }));
  const agent = dialog.getByRole("button", { name: "エージェント" });
  fireEvent.click(agent);
  fireEvent.click(dialog.getByRole("menuitemradio", { name: "Codex" }));
  const guidance = dialog.getByText(
    "あなたと AI の直近の発言を、テキストで合計 24,000 文字まで自動で引き継ぎます。新しい AI は必要に応じて、この会話の古い発言も検索できます。",
  );
  expect(guidance).toBeVisible();
  fireEvent.click(agent);
  fireEvent.click(dialog.getByRole("menuitemradio", { name: "Claude Code" }));
  expect(guidance).not.toBeInTheDocument();
});

it.each([{ key: "Escape" }, { key: "[", ctrlKey: true }])(
  "会話の設定は $key で閉じ、開く前のウィンドウに戻る",
  async ({ key: escapeKey, ...extra }) => {
    const { controller } = await mount();
    key(prompt(), "Escape");
    key(prompt(), "Escape");
    await flush();
    const view = main();
    act(() => view.focus());
    await act(async () => controller.run("conversation.settings"));
    const dialog = screen.getByRole("dialog", { name: "会話の設定" });
    const close = within(dialog).getByRole("button", { name: "閉じる" });
    const select = within(dialog).getByRole("button", { name: "モデル" });
    fireEvent.keyDown(dialog, { key: "Tab" });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(select).toHaveFocus();
    await act(async () => fireEvent.keyDown(select, { key: escapeKey, ...extra }));
    expect(dialog).not.toBeInTheDocument();
    expect(view.contentDOM).toHaveFocus();
  },
);

it("会話の設定で「閉じる」から Tab を押すと、題名の欄に移る", async () => {
  const { controller } = await mount();
  key(prompt(), "Escape");
  key(prompt(), "Escape");
  await flush();
  await act(async () => controller.run("conversation.settings"));
  const dialog = screen.getByRole("dialog", { name: "会話の設定" });
  const close = within(dialog).getByRole("button", { name: "閉じる" });
  close.focus();

  fireEvent.keyDown(close, { key: "Tab" });

  expect(within(dialog).getByRole("textbox", { name: "題名" })).toHaveFocus();
});

it("会話の設定は、題名の欄でかな漢字を変換している途中の Esc では閉じない", async () => {
  const { controller } = await mount();
  key(prompt(), "Escape");
  key(prompt(), "Escape");
  await flush();
  await act(async () => controller.run("conversation.settings"));
  const dialog = screen.getByRole("dialog", { name: "会話の設定" });
  const field = within(dialog).getByRole("textbox", { name: "題名" });

  await act(async () => fireEvent.keyDown(field, { key: "Escape", isComposing: true }));

  expect(screen.getByRole("dialog", { name: "会話の設定" })).toBe(dialog);
});

it("（US-024）PC の会話の見出しには「会話の設定」のボタンも送り先の名前も出ず、見出しの下に送り先の行は出ず、Normal の Space , を押すと会話の設定のダイアログが開く", async () => {
  await mount();
  key(prompt(), "Escape");
  key(prompt(), "Escape");
  await flush();
  const region = screen.getByRole("region", { name: "予約 API" });
  const heading = within(region).getByRole("heading", { name: "予約 API" });
  const shown = {
    header: heading.parentElement?.textContent,
    settingsButton: within(region).queryByRole("button", { name: "会話の設定" }),
    destinationLine: within(region).queryByText(/^送り先: /),
  };
  act(() => main().focus());
  key(main(), " ");
  key(main(), ",");
  await flush();

  expect({
    shown,
    dialog: screen.getByRole("dialog", { name: "会話の設定" }).getAttribute("aria-label"),
  }).toEqual({
    shown: { header: "予約 API", settingsButton: null, destinationLine: null },
    dialog: "会話の設定",
  });
});

it("閉じた未読の会話をプレビューして Esc で戻っても、表示中の購読と既読更新は通常の会話を開くまで起きない", async () => {
  const target = {
    ...snapshot.conversation,
    id: "archived",
    title: "閉じた履歴",
    closedAt: 500,
    lastReadSeq: 0,
    lastSeq: 1,
  };
  const record: Event = {
    seq: 1,
    createdAt: 400,
    type: "assistant_text",
    payload: { text: "閉じた会話の未読の発言", parent_tool_use_id: null },
  };
  const requests: string[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const path = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? "GET";
    requests.push(`${method} ${path}`);
    if (path === "/api/projects/p1/conversations")
      return Response.json({
        conversations: [{ ...target, lastActivityAt: 500, threads: [] }],
        issueThreads: [],
      });
    if (path.includes("/cli-sessions/")) return Response.json({ sessions: [], nextCursor: null });
    if (path === "/api/conversations/archived") return Response.json({ conversation: target });
    if (path.startsWith("/api/conversations/archived/events?"))
      return Response.json({ events: [record], hasMore: false });
    if (path === "/api/conversations/archived/read" && method === "POST") {
      if (typeof init?.body !== "string") throw new Error("既読更新には JSON の本文が必要です");
      const { readSeq } = JSON.parse(init.body) as { readSeq?: number };
      if (readSeq !== undefined) target.lastReadSeq = readSeq;
      return new Response(null, { status: 204 });
    }
    throw new Error("Unexpected route " + path);
  };
  const sent: ClientMessage[] = [];
  const socket: RealtimeSocket = {
    onopen: null,
    onclose: null,
    onmessage: null,
    onerror: null,
    close: () => {},
    send: (message) => sent.push(JSON.parse(message) as ClientMessage),
  };
  const navigation = createNavigation({ kind: "conversation", id: "c1" }, () => {});
  const controller = new BufferController({
    url: "/conversations/c1",
    navigate: navigation.navigate,
  });
  const api = fakeApi({
    get: async (id) =>
      id === target.id
        ? { ...structuredClone(snapshot), conversation: { ...target } }
        : structuredClone(snapshot),
    events: async (id, range) => ({
      events:
        id === target.id &&
        ("before" in range ? record.seq < range.before : record.seq > range.after)
          ? [record]
          : [],
      lastSeq: id === target.id ? record.seq : 0,
      hasMore: false,
    }),
  });
  const workspace = createConversationWorkspace(
    api,
    controller,
    { clientId: "tab", id: () => "id", now: () => 1000, schedule: () => () => {} },
    () => socket,
    {
      resumeApi: createResumeApi(fetcher),
      recap: { api: createRecapApi(fetcher), storage: window.sessionStorage },
    },
  );
  const stop = workspace.start();
  socket.onopen?.();
  const mounted = render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <App controller={controller} navigation={navigation} loadScreen={workspace.loadScreen} />
    </SWRConfig>,
  );
  const targetTopic = "conversation:archived";
  const targetMessages = () =>
    sent.filter(
      (message) =>
        (message.op === "subscribe" && message.topic === targetTopic) ||
        (message.op === "shown" && message.topics.includes(targetTopic)),
    );

  try {
    const original = within(await screen.findByRole("region", { name: "予約 API" })).getByRole(
      "textbox",
      { name: "バッファ" },
    );
    await act(async () => {
      original.focus();
      await controller.command(":resume");
    });
    const dialog = within(screen.getByRole("dialog", { name: "会話を探す" }));
    expect(await dialog.findByText(record.payload.text, { exact: true })).toBeVisible();
    await act(async () => fireEvent.keyDown(dialog.getByRole("combobox"), { key: "Escape" }));

    expect(original).toHaveFocus();
    expect(targetMessages()).toEqual([]);
    expect(requests.filter((request) => !request.startsWith("GET "))).toEqual([]);
    expect(api.send).not.toHaveBeenCalled();
    expect(target).toMatchObject({ lastReadSeq: 0, closedAt: 500 });

    await act(async () => controller.navigate("/conversations/archived"));
    await screen.findByRole("region", { name: "閉じた履歴" });
    await waitFor(() => expect(target.lastReadSeq).toBe(1));
    expect(target.closedAt).toBe(500);
    expect(targetMessages()).toEqual([
      { op: "subscribe", topic: targetTopic, after: 1 },
      { op: "shown", topics: [targetTopic] },
    ]);
  } finally {
    mounted.unmount();
    stop();
    window.sessionStorage.removeItem("mantra:recap:archived");
    window.sessionStorage.removeItem("mantra:recap:c1");
  }
});

async function menuKeys(
  view: "conversation" | "stock-thread",
  api: ConversationApi,
  keys: Record<string, string>,
  initial: Event[] = [],
) {
  let config: KeymapConfig = {
    version: 1,
    entries: Object.entries(keys).map(([keys, action]) => ({
      keys,
      context: "normal",
      to: { action },
    })),
  };
  const loadLatest = vi.fn(async () => config);
  const replace = vi.fn(async (entries: KeymapConfig["entries"]) => {
    config = { ...config, entries };
    return config;
  });
  const controller = new BufferController({
    keymap: { load: async () => config, loadLatest, replace, subscribe: () => () => {} },
  });
  controller.actions.declareHelp(conversationActionHelp(true, true));
  const session = new ConversationSession(
    "c1",
    api,
    controller,
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    { view },
  );
  await session.load();
  initial.forEach((event) => session.receiveEvent(event));
  onTestFinished(session.connect());
  const side = view === "conversation" ? "main" : "right";
  const pane = <Buffer side={side} viewName={view} lines={[]} onReady={session.bind} />;
  await act(async () => {
    render(
      <Layout
        controller={controller}
        main={side === "main" ? pane : null}
        right={side === "right" ? pane : null}
      />,
    );
  });
  act(() => controller.focus(side));
  const editor = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!;
  const press = async (...tokens: string[]) => {
    await act(async () => {
      for (const token of tokens) key(editor, token);
    });
  };
  return { controller, session, press, editor, loadLatest, replace };
}

it.each(["conversation", "stock-thread"] as const)(
  "%s の許可操作は先頭の打鍵で見えた同じ依頼だけに答える",
  async (view) => {
    const permission = vi.fn<ConversationApi["permission"]>(async () => {});
    const data = structuredClone(snapshot);
    const api = fakeApi({ get: async () => structuredClone(data), permission });
    const { session, press } = await menuKeys(view, api, {
      "<Leader><F4>": "conversation.permission.allow",
      "<Leader><F5>": "conversation.permission.deny",
    });
    await press(" ");
    data.pendingPermission = { seq: 1, requestId: "a", toolName: "Read", summary: "A.txt" };
    await act(() => session.refresh());
    await press("F4", " ");
    data.pendingPermission = { ...data.pendingPermission, requestId: "b" };
    await act(() => session.refresh());
    await press("F5", " ");
    data.pendingPermission = { ...data.pendingPermission, seq: 2 };
    await act(() => session.refresh());
    await press("F4", " ");
    await act(() => session.refresh());
    await press("F5");
    expect(permission.mock.calls).toEqual([["c1", "b", "deny"]]);
  },
);

it("スレッドで質問が替わったら前の打鍵で文章回答を開かず、同じ質問のままなら開く", async () => {
  const { controller, session, press } = await menuKeys(
    "stock-thread",
    fakeApi(),
    { "<Leader>Qx": "conversation.answer.0" },
    [question],
  );
  await press(" ");
  act(() => session.receiveEvent({ ...question, seq: 2 }));
  await press("Q", "x");
  expect(controller.snapshot().prompt).toBeNull();
  await press(" ", "Q", "x");
  expect(controller.snapshot().prompt?.label).toBe("Q1 への回答");
});

it("会話で質問が替わったら前の打鍵で新しい選択肢を保存しない", async () => {
  const api = fakeApi();
  const { session, press } = await menuKeys(
    "conversation",
    api,
    { "<Leader><F1>": "conversation.choice.0.0" },
    [question],
  );
  await press(" ");
  act(() => session.receiveEvent({ ...question, seq: 2 }));
  await press("F1", " ", "F1");
  expect(vi.mocked(api.saveAnswers).mock.calls).toEqual([
    ["c1", 2, { 0: { choices: ["A"], text: null } }],
  ]);
});

it.each(["send", "confirm"])(
  "回答の %s では質問が替わる前に押したキーで次の回答を送らない",
  async (action) => {
    const api = fakeApi();
    const { session, press } = await menuKeys(
      "conversation",
      api,
      { "<Leader><F1>": "conversation.answers." + action },
      [question],
    );
    await press(" ");
    act(() => session.receiveEvent({ ...question, seq: 2 }));
    api.get = async () => ({
      ...snapshot,
      pendingAnswers: {
        questionSeq: 2,
        answers: { 0: { choices: ["B"], text: null }, 1: { choices: ["はい"], text: null } },
      },
    });
    await act(() => session.refresh());
    await press("F1", " ", "F1");
    expect(vi.mocked(api.sendAnswers).mock.calls).toEqual([
      ["c1", { confirmUnanswered: false, questionSeq: 2 }],
    ]);
  },
);

it("途中で届いた差分を前のプレフィックスでは開かず、押し直せば展開できる", async () => {
  const { session, press } = await menuKeys("conversation", fakeApi(), {
    "<Leader><F6>": "conversation.diff.1",
  });
  await press(" ");
  act(() =>
    session.receiveEvent({
      type: "diff",
      seq: 1,
      createdAt: 1,
      payload: {
        tool_use_id: "t",
        change: "create",
        path: "x",
        hunks: [],
        content: Array.from({ length: 26 }, (_, i) => "line" + (i + 1)).join("\n"),
        truncated: false,
      },
    }),
  );
  act(() => {
    void session.openRecord(1);
  });
  const expanded = () => session.bodyLines().some((line) => line.text === "26 +line26");
  await press("F6");
  expect(expanded()).toBe(false);
  await press(" ", "F6");
  expect(expanded()).toBe(true);
});

it("会話の選択肢の直通キーで保存する間、番号・クリック・別の直通キーで回答を重ねない", async () => {
  const saving = deferred<void>();
  const saveAnswers = vi.fn<ConversationApi["saveAnswers"]>(async (_id, questionSeq, answers) => {
    await saving.promise;
    return { pendingAnswers: { questionSeq, answers } };
  });
  const api = fakeApi({ saveAnswers });
  const { controller, press } = await menuKeys(
    "conversation",
    api,
    {
      "<F1>": "conversation.choice.0.0",
      "<F2>": "conversation.choice.0.1",
      "<F3>": "conversation.answer.0",
    },
    [
      {
        ...question,
        payload: {
          ...question.payload,
          questions: [{ ...question.payload.questions[0], multi_select: true }],
        },
      },
    ],
  );
  await press("F1", "2", "Enter");
  act(() =>
    controller.openFromPointer(
      "main",
      controller.windowLines().findIndex((line) => line.action === "conversation.choice.0.1"),
    ),
  );
  await press("F2", "F3");
  expect(controller.snapshot().prompt).toBeNull();
  await act(async () => saving.resolve());
  await press("F2");
  expect(saveAnswers.mock.calls).toEqual([
    ["c1", 1, { 0: { choices: ["A"], text: null } }],
    ["c1", 1, { 0: { choices: ["A", "B"], text: null } }],
  ]);
});

it("右スレッドで番号から許可を処理している間は拒否のキーを止め、失敗後は受け付ける", async () => {
  const saving = deferred<void>();
  const permission = vi
    .fn<ConversationApi["permission"]>()
    .mockReturnValueOnce(saving.promise)
    .mockResolvedValue(undefined);
  const api = fakeApi({
    get: async () => ({
      ...snapshot,
      pendingPermission: { seq: 1, requestId: "req", toolName: "Read", summary: "a" },
    }),
    permission,
  });
  const { press } = await menuKeys("stock-thread", api, { "<F1>": "conversation.permission.deny" });
  await press("1", "Enter", "F1");
  await act(async () => saving.reject(new Error("失敗")));
  await press("F1");
  expect(permission.mock.calls).toEqual([
    ["c1", "req", "allow"],
    ["c1", "req", "deny"],
  ]);
});

it.each([
  {
    via: "エージェント変更",
    event: { type: "agent_changed", payload: { from: "claude", to: "codex" } },
  },
  {
    via: "接続先変更",
    event: { type: "api_provider_changed", payload: { from: "default", to: "ollama-cloud" } },
  },
  { via: "モデル変更", event: { type: "model_changed", payload: { from: null, to: "sonnet" } } },
  { via: "設定変更後の詳細の再取得", event: null },
] as const)(
  "$via で回答欄と結果を閉じ、変更が重ねて届いても理由を一度だけ知らせる",
  async ({ event }) => {
    const data = structuredClone(snapshot);
    const { controller, session } = await mount(
      fakeApi({ get: async () => structuredClone(data) }),
      [question],
    );
    await act(() =>
      controller.run("conversation.answer.0", { view: "conversation", window: "main", line: 0 }),
    );
    act(() => controller.focus("prompt"));
    const notices = vi.spyOn(controller, "notify");
    data.conversation.agentRevision = 2;
    const boundary: Event = {
      ...(event ?? { type: "model_changed", payload: { from: null, to: "sonnet" } }),
      seq: 2,
      createdAt: 2,
    };
    if (event) act(() => session.receiveEvent(boundary));
    else await act(() => session.refresh());
    expect([controller.snapshot().prompt, session.hasQuestion()]).toEqual([null, false]);
    key(main(), "i");
    act(() => session.receiveEvent(boundary));
    await act(() => session.refresh());
    expect([controller.snapshot().prompt?.label, notices.mock.calls]).toEqual([
      "指示",
      [["回答する質問が変わりました。読み直してください。", "error"]],
    ]);
  },
);

it("別の設問の回答では確認を保ち、同じ設問の更新で入れ替え、回答済みなら閉じて知らせる", async () => {
  const answers = { 0: { choices: [], text: "元\n" }, 1: { choices: [], text: "別" } };
  const api = fakeApi({
    get: async () => ({
      ...snapshot,
      pendingAnswers: { questionSeq: 1, answers: structuredClone(answers) },
    }),
  });
  const { controller, session } = await mount(api, [question]);
  await act(() =>
    controller.run("conversation.answer.0", { view: "conversation", window: "main", line: 0 }),
  );
  expect(controller.promptText()).toBe("元\n");
  act(() => controller.focus("prompt"));
  const answer = EditorView.findFromDOM(screen.getByRole("textbox", { name: "Q1 への回答" }))!;
  act(() => answer.dispatch({ selection: { anchor: answer.state.doc.length } }));
  answers[1].text = "ほかの回答";
  await act(() => session.refresh());
  answers[0].text = "更新\n";
  await act(() => session.refresh());
  expect([controller.promptText(), controller.snapshot().mode]).toEqual(["更新\n", "INSERT"]);
  act(() => controller.focus("prompt"));
  act(() => answer.dispatch({ selection: { anchor: answer.state.doc.length } }));
  act(() =>
    session.receiveEvent({
      type: "answer",
      seq: 2,
      createdAt: 2,
      payload: { request_id: "q1", as_message: false, answers },
    }),
  );
  expect([
    controller.snapshot().prompt,
    controller.snapshot().notice?.message,
    vi.mocked(api.saveAnswers).mock.calls,
  ]).toEqual([null, "この質問には、回答を送ってあります", []]);
});

it("文章回答の確定を保存中に会話へ戻っても、更新前の回答を送信しない", async () => {
  const saving = deferred<void>();
  const answer = {
    questionSeq: 1,
    answers: { 0: { choices: ["A"], text: null }, 1: { choices: ["はい"], text: null } },
  };
  const api = fakeApi({
    get: async () => ({ ...snapshot, pendingAnswers: answer }),
    saveAnswers: async (_id, questionSeq, answers) => {
      await saving.promise;
      return { pendingAnswers: { questionSeq, answers } };
    },
  });
  const { press, controller } = await menuKeys(
    "conversation",
    api,
    { "<F1>": "conversation.answer.0", "<F2>": "conversation.answers.confirm" },
    [question],
  );
  await press("F1");
  let submission: Promise<boolean>;
  act(() => {
    controller.setPromptDraft("文章");
    submission = controller.submitPrompt("文章");
    controller.focus("main");
  });
  await press("F2");
  await act(async () => {
    saving.resolve();
    await submission;
  });
  await press("F2");
  expect(vi.mocked(api.sendAnswers).mock.calls).toEqual([
    ["c1", { confirmUnanswered: false, questionSeq: 1 }],
  ]);
});

it.each(["queue.send", "resume"])(
  "会話で %s の直通キーと番号を続けて押しても処理を重ねない",
  async (action) => {
    const saving = deferred<void>();
    const started = vi.fn(async () => {
      await saving.promise;
      return { result: "delivered" as const, queueItem: null };
    });
    const api = fakeApi({
      get: async () =>
        action === "resume"
          ? { ...snapshot, conversation: { ...snapshot.conversation, runState: "failed" } }
          : {
              ...snapshot,
              queue: [
                {
                  id: "q1",
                  text: "続ける",
                  images: [],
                  position: 1,
                  stockItemId: null,
                  clientId: null,
                  createdAt: 0,
                },
              ],
            },
      send: started,
      resume: started,
    });
    const { press } = await menuKeys("conversation", api, { "<F1>": "conversation." + action });
    await press("F1", "1", "Enter");
    await act(async () => saving.resolve());
    expect(started).toHaveBeenCalledTimes(1);
    await press("1", "Enter");
    expect(started).toHaveBeenCalledTimes(2);
  },
);

it("許可を押してから離す間に同じ記録番号の依頼IDが変わったら、新しい依頼には答えない", async () => {
  const permission = vi.fn<ConversationApi["permission"]>(async () => {});
  const data = {
    ...snapshot,
    pendingPermission: { seq: 1, requestId: "a", toolName: "Read", summary: "a" },
  };
  const { session, editor } = await menuKeys(
    "conversation",
    fakeApi({ get: async () => structuredClone(data), permission }),
    {},
  );
  const button = () => editor.contentDOM.querySelector(".cm-menu-button")!;
  fireEvent.mouseDown(button());
  data.pendingPermission.requestId = "b";
  await act(async () => {
    await session.refresh();
    fireEvent.mouseUp(button());
    fireEvent.click(button());
  });
  expect(permission).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.mouseDown(button());
    fireEvent.mouseUp(button());
    fireEvent.click(button());
  });
  expect(permission.mock.calls).toEqual([["c1", "b", "allow"]]);
});

function permissionSetup() {
  const permission = vi.fn<ConversationApi["permission"]>(async () => {});
  const request = { seq: 1, requestId: "a", toolName: "Read", summary: "A.txt" };
  const api = fakeApi({
    get: async () => ({ ...snapshot, pendingPermission: { ...request } }),
    permission,
  });
  return { api, request, permission };
}

it("会話で許可の行を開く複数打は同じ依頼の再取得だけを引き継ぐ", async () => {
  const { api, request, permission } = permissionSetup();
  const { controller, session, press } = await menuKeys("conversation", api, {
    "<Leader><F5>": "open",
  });
  act(() =>
    controller.place(
      "main",
      controller.windowLines().findIndex((line) => line.action === "conversation.permission.allow"),
      0,
    ),
  );
  await press(" ");
  request.requestId = "b";
  await act(() => session.refresh());
  await flush();
  await press("F5");
  await press(" ");
  await act(() => session.refresh());
  await flush();
  await press("F5");
  expect(permission.mock.calls).toEqual([["c1", "b", "allow"]]);
});

it("スレッドで番号を押した時点の依頼が替わったら、Enter で番号の行もカーソル行も実行しない", async () => {
  const { api, request, permission } = permissionSetup();
  const { controller, session, press } = await menuKeys("stock-thread", api, {});
  act(() =>
    controller.place(
      "right",
      controller.windowLines().findIndex((line) => line.action === "conversation.permission.deny"),
      0,
    ),
  );
  await press("1");
  request.seq++;
  await act(() => session.refresh());
  await flush();
  await press("Enter");
  await press("Enter");
  expect(permission.mock.calls).toEqual([["c1", "a", "deny"]]);
});

it("番号入力の後で届いた質問に、続けて打った複数打で答えない", async () => {
  const api = fakeApi();
  const { session, press } = await menuKeys("conversation", api, { "<Leader><F5>": "open" });
  await press("2");
  act(() => session.receiveEvent(question));
  await flush();
  await press(" ", "F5");
  await press("1", " ", "F5");
  expect(vi.mocked(api.saveAnswers).mock.calls).toEqual([
    ["c1", 1, { 0: { choices: ["A"], text: null } }],
  ]);
});

it("質問が替わったら前の番号では文章回答を開けず、番号を押し直せば開ける", async () => {
  const { controller, session, press } = await menuKeys("stock-thread", fakeApi(), {}, [question]);
  await press("3");
  act(() => session.receiveEvent({ ...question, seq: 2 }));
  await flush();
  await press("Enter");
  expect(controller.snapshot().prompt).toBeNull();
  await press("6", "Enter");
  expect(controller.snapshot().prompt?.label).toBe("Q1 への回答");
});

it("新しい依頼の描画前に押した先頭キー・単打・クリックでは新しい依頼を許可しない", async () => {
  const { api, request, permission } = permissionSetup();
  const { session, editor, press } = await menuKeys("stock-thread", api, {
    "<Leader><F4>": "conversation.permission.allow",
    "<F6>": "conversation.permission.allow",
  });
  await act(async () => {
    request.requestId = "b";
    await session.refresh();
    key(editor, " ");
  });
  await flush();
  await press("F4");
  await act(async () => {
    request.requestId = "c";
    await session.refresh();
    key(editor, "F6");
  });
  await flush();
  await act(async () => {
    request.requestId = "d";
    await session.refresh();
    const button = editor.contentDOM.querySelector(".cm-menu-button")!;
    fireEvent.mouseDown(button);
    fireEvent.mouseUp(button);
    fireEvent.click(button);
  });
  await press("F6");
  expect(permission.mock.calls).toEqual([["c1", "d", "allow"]]);
});

it("依頼が替わると候補から許可と拒否の組だけが消え、打ちかけの続きでは単打も実行しない", async () => {
  const { api, request, permission } = permissionSetup();
  const { controller, session, press } = await menuKeys("conversation", api, {
    "<Leader><F4>y": "conversation.permission.allow",
    "<Leader><F4>n": "conversation.permission.deny",
    "<F4>": "tree.toggle",
  });
  const choices = () => within(screen.getByLabelText("続けて押せるキー"));
  await press(" ");
  expect(choices().getByText("F4")).toBeVisible();
  request.requestId = "b";
  await act(() => session.refresh());
  await flush();
  expect(choices().queryByText("F4")).toBeNull();
  await press("F4");
  expect(controller.snapshot().treeOpen).toBe(true);
  await press(" ");
  await act(() => session.refresh());
  await flush();
  await press("F4", "n");
  expect(permission.mock.calls).toEqual([["c1", "b", "deny"]]);
});

it("質問が替わると続きの候補から古い選択肢が消え、同じ組の別の操作は使える", async () => {
  const { controller, session, press } = await menuKeys(
    "stock-thread",
    fakeApi(),
    {
      "<Leader>Qx": "conversation.choice.0.0",
      "<Leader>Qm": "tree.toggle",
    },
    [question],
  );
  await press(" ", "Q");
  const choices = () => screen.getByLabelText("続けて押せるキー").textContent;
  expect(choices()).toBe("Space Qx 質問 1 の選択肢 1 を選ぶm ツリーを開く・閉じる");
  act(() => session.receiveEvent({ ...question, seq: 2 }));
  await flush();
  expect(choices()).toBe("Space Qm ツリーを開く・閉じる");
  await press("m");
  expect(controller.snapshot().treeOpen).toBe(false);
});

it("選択肢の保存中にキー変更を承認しても、先の保存が終わるまで次の選択肢を保存しない", async () => {
  const first = deferred<void>();
  const saveAnswers = vi.fn<ConversationApi["saveAnswers"]>(async (_id, questionSeq, answers) => {
    await first.promise;
    return { pendingAnswers: { questionSeq, answers } };
  });
  const { controller, press, editor, replace } = await menuKeys(
    "conversation",
    fakeApi({ saveAnswers }),
    {
      "<F1>": "conversation.choice.0.0",
      "<F2>": "conversation.choice.0.1",
    },
    [
      {
        ...question,
        payload: {
          ...question.payload,
          questions: [{ ...question.payload.questions[0], multi_select: true }],
        },
      },
    ],
  );
  await press("F1");
  await press(":");
  await act(() => controller.command("map j back"));
  await press("y");
  expect(replace).toHaveBeenCalledOnce();
  await press("F2");
  await press("2", "Enter");
  await act(async () => {
    const row = editor.contentDOM.querySelectorAll(".cm-menu-plain")[1]!;
    fireEvent.mouseDown(row);
    fireEvent.mouseUp(row);
    fireEvent.click(row);
  });
  await act(async () => first.resolve());
  await press("F2");
  expect(saveAnswers.mock.calls).toEqual([
    ["c1", 1, { 0: { choices: ["A"], text: null } }],
    ["c1", 1, { 0: { choices: ["A", "B"], text: null } }],
  ]);
});

it("依頼への応答とキー変更が順に失敗しても、最後の失敗後だけスレッドのメニューを再実行できる", async () => {
  const responding = deferred<void>();
  const saving = deferred<KeymapConfig>();
  const { api, permission } = permissionSetup();
  permission.mockReturnValueOnce(responding.promise);
  const { controller, press, replace } = await menuKeys("stock-thread", api, {
    "<F1>": "conversation.permission.allow",
  });
  replace.mockReturnValueOnce(saving.promise);
  await press("F1");
  await press(":");
  await act(() => controller.command("map j back"));
  await press("y");
  expect(replace).toHaveBeenCalledOnce();
  await act(async () => responding.reject(new Error("応答失敗")));
  await press("1", "Enter");
  await act(async () => saving.reject(new Error("保存失敗")));
  expect(controller.snapshot().notice).toEqual({ message: "保存失敗", kind: "error" });
  await press("2", "Enter");
  expect(permission.mock.calls).toEqual([
    ["c1", "a", "allow"],
    ["c1", "a", "deny"],
  ]);
});

it("回答の保存中に押した番号は保存直後の Enter に渡さず、移動には回数を使える", async () => {
  const responding = deferred<void>();
  const { api, permission } = permissionSetup();
  permission.mockReturnValueOnce(responding.promise);
  const { controller, press } = await menuKeys("conversation", api, {
    "<F1>": "conversation.permission.allow",
  });
  await press("F1", "2");
  await act(async () => responding.resolve());
  await press("Enter");
  expect(permission.mock.calls).toEqual([["c1", "a", "allow"]]);
  await press("2", "G");
  expect(controller.currentLine()?.text).toBe("許可の確認: Read(A.txt)");
});

it("割り当ての確認が遅れて届いても、未回答を含む送信の確認で y を押すと回答だけを送る", async () => {
  const answers = { 0: { choices: ["A"], text: null } };
  const api = fakeApi({
    get: async () => ({ ...snapshot, pendingAnswers: { questionSeq: 1, answers } }),
  });
  const { controller, loadLatest, replace, press } = await menuKeys(
    "stock-thread",
    api,
    {
      "<F1>": "conversation.answers.send",
    },
    [question],
  );
  const read = deferred<KeymapConfig>();
  const current = await loadLatest();
  loadLatest.mockReturnValueOnce(read.promise);
  await press(":");
  let command: Promise<void>;
  await act(async () => {
    command = controller.command("map j back");
  });
  await press("F1");
  expect(screen.getByLabelText("操作の確認").textContent).toBe(
    "答えていない質問が 1 件あります。このまま送りますか? (y / n)",
  );
  await act(async () => {
    read.resolve(current);
    await command;
  });
  await press("y");
  expect(vi.mocked(api.sendAnswers).mock.calls).toEqual([
    ["c1", { questionSeq: 1, confirmUnanswered: true, confirmedAnswers: answers }],
  ]);
  expect(replace.mock.calls).toEqual([]);
});

it("会話の許可を押してから離すまでに同じ依頼が再配信されても、その依頼に一度だけ答える", async () => {
  const { api, permission } = permissionSetup();
  const { session, editor, press } = await menuKeys("conversation", api, {});
  const button = () => editor.contentDOM.querySelector(".cm-menu-button")!;
  await press("2");
  fireEvent.mouseDown(button());
  await act(() => session.refresh());
  await flush();
  await act(async () => {
    fireEvent.mouseUp(button());
    fireEvent.click(button());
  });
  expect(permission.mock.calls).toEqual([["c1", "a", "allow"]]);
});

describe("作業中の表示の置き場所", () => {
  const reply = (seq: number, text: string): Event => ({
    seq,
    createdAt: seq,
    type: "assistant_text",
    payload: { text, parent_tool_use_id: null },
  });
  const queued = (id: string, text: string, position: number): Snapshot["queue"][number] => ({
    id,
    text,
    images: [],
    position,
    stockItemId: null,
    clientId: null,
    createdAt: position,
  });
  async function mountWorking(events: Event[], queue: Snapshot["queue"] = []) {
    const data = structuredClone(snapshot);
    data.conversation.runState = "working";
    data.conversation.lastSeq = events.at(-1)?.seq ?? 0;
    data.queue = queue;
    const api = fakeApi({
      get: async () => structuredClone(data),
      events: async (_id, range) => ({
        events: events.filter((event) =>
          "before" in range ? event.seq < range.before : event.seq > range.after,
        ),
        lastSeq: data.conversation.lastSeq,
        hasMore: false,
      }),
    });
    return mount(api, events);
  }
  const host = () =>
    within(screen.getByRole("region", { name: "予約 API" }))
      .getByLabelText("作業中の状況")
      .closest<HTMLElement>(".cm-working")!;
  const lines = () => [...main().contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
  const lineWith = (text: string) => lines().find((line) => line.textContent === text)!;

  it("（US-078）AI が作業中のあいだ、作業中の表示は会話の本文の末尾の最後の行のすぐ下に出て、ステータス行には出ない", async () => {
    await mountWorking([reply(1, "最後の行")]);

    const working = host();
    const linesBefore = lines().map((line) => line.textContent);
    expect({
      previous: working.previousElementSibling?.textContent,
      next: working.nextElementSibling,
      inLines: linesBefore.some((text) => text?.includes("考え中")),
      status: screen.getByRole("status").querySelector('[aria-label="作業中の状況"]'),
      bufferLines: main()
        .state.field(bufferField)
        .lines.some((line) => line.text.includes("考え中")),
    }).toEqual({
      previous: "最後の行",
      next: null,
      inLines: false,
      status: null,
      bufferLines: false,
    });
  });

  it("（US-078）AI がまだ何も出力していない番では、作業中の表示は最後の行 (開発者の発言) のすぐ下に出る", async () => {
    await mountWorking([
      {
        seq: 1,
        createdAt: 0,
        type: "user_message",
        payload: { text: "実装して", images: [], origin: "developer" },
      },
    ]);

    expect(host().previousElementSibling?.textContent).toBe("実装して");
  });

  it("（US-078）AI が出力を書き進めると、作業中の表示は新しい最後の行のすぐ下に移り、届く前の指示の行はその下に残る", async () => {
    const { session } = await mountWorking(
      [reply(1, "最初の行")],
      [queued("q1", "BOM 付きのときも確かめて", 1)],
    );
    const queue = lineWith("届く前の指示: BOM 付きのときも確かめて");
    expect({
      previous: host().previousElementSibling?.textContent,
      next: host().nextElementSibling?.textContent,
      color: getComputedStyle(queue).color,
      queueClass: queue.className,
    }).toEqual({
      previous: "最初の行",
      next: "届く前の指示: BOM 付きのときも確かめて",
      color: "var(--color-muted)",
      queueClass: expect.stringContaining("cm-kind-queued"),
    });

    await act(async () => {
      session.receiveEvent(reply(2, "次の行"));
      await flush();
    });

    expect({
      previous: host().previousElementSibling?.textContent,
      next: host().nextElementSibling?.textContent,
    }).toEqual({
      previous: "次の行",
      next: "届く前の指示: BOM 付きのときも確かめて",
    });
  });

  it("（US-078）末尾について行くとき、カーソルは最後に置ける行に残り、作業中の表示には乗らない", async () => {
    const { session, controller } = await mountWorking([reply(1, "最初の行")]);
    key(main(), "G");
    await flush();
    expect(controller.currentLine()?.text).toBe("最初の行");

    await act(async () => {
      session.receiveEvent(reply(2, "次の行"));
      await flush();
    });

    expect(controller.currentLine()?.text).toBe("次の行");
  });
});

describe("末尾の追従と画面の高さの変化", () => {
  const reply = (seq: number, text: string): Event => ({
    seq,
    createdAt: 0,
    type: "assistant_text",
    payload: { text, parent_tool_use_id: null },
  });
  async function mountConversation(events: Event[]) {
    const data = structuredClone(snapshot);
    data.conversation.runState = "working";
    data.conversation.lastSeq = events.at(-1)?.seq ?? 0;
    const api = fakeApi({
      get: async () => structuredClone(data),
      events: async (_id, range) => ({
        events: events.filter((event) =>
          "before" in range ? event.seq < range.before : event.seq > range.after,
        ),
        lastSeq: data.conversation.lastSeq,
        hasMore: false,
      }),
    });
    return mount(api, events);
  }
  function fakeResize() {
    const observed = new Map<Element, () => void>();
    const Original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      private readonly callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        observed.set(target, () => this.callback([], this as unknown as ResizeObserver));
      }
      unobserve(target: Element) {
        observed.delete(target);
      }
      disconnect() {
        observed.clear();
      }
    } as unknown as typeof ResizeObserver;
    return {
      run: (target: Element) => {
        const callback = observed.get(target);
        if (!callback) throw new Error("観測されていない要素です");
        act(() => callback());
      },
      restore: () => {
        globalThis.ResizeObserver = Original;
      },
    };
  }
  function mockLayout(box: () => { top: number; bottom: number }, height: () => number) {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains("cm-scroller")) return new DOMRect(0, 0, 400, height());
      if (
        this.classList.contains("cm-working") ||
        (this.classList.contains("cm-line") && this.textContent === "終わり")
      ) {
        const { top, bottom } = box();
        return new DOMRect(0, top, 0, bottom - top);
      }
      return new DOMRect(0, 0, 0, 0);
    });
  }
  const placeAtLastLine = (view: EditorView) =>
    act(() =>
      view.dispatch({
        selection: EditorSelection.cursor(view.state.doc.line(view.state.doc.lines).from),
      }),
    );
  const atLastLine = (view: EditorView) =>
    view.state.doc.lineAt(view.state.selection.main.head).text;

  it.each([
    ["見えている", "合わせる", { top: 396, bottom: 420 }, 20],
    ["見えていない", "合わせない", { top: 800, bottom: 824 }, 0],
  ] as const)(
    "（US-014）末尾を追っている会話で画像の読み込みで高さが変わるとき、変わる前に最後に置ける行が%sときは表示を末尾へ%s",
    async (_label, _expectation, box, scrollTop) => {
      const { session } = await mountConversation([
        reply(1, "画像 ![前](/tmp/tail-follow-conversation.png)\n\n終わり"),
      ]);
      const view = main();
      placeAtLastLine(view);
      mockLayout(
        () => box,
        () => 400,
      );
      const image = view.contentDOM.querySelector<HTMLImageElement>(".cm-md-images img")!;
      expect(image).not.toBeNull();

      act(() => {
        fireEvent.load(image);
      });
      await flush();
      await flush();

      expect({ cursor: atLastLine(view), scrollTop: view.scrollDOM.scrollTop }).toEqual({
        cursor: "終わり",
        scrollTop,
      });
      expect(session.snapshot().data?.conversation.runState).toBe("working");
    },
  );

  it.each([
    ["見えている", "合わせる", { top: 396, bottom: 420 }, 48],
    ["見えていない", "合わせない", { top: 800, bottom: 824 }, 0],
  ] as const)(
    "（US-014）末尾を追っている会話で入力欄を開いて画面の高さが変わるとき、変わる前に最後に置ける行が%sときは表示を末尾へ%s",
    async (_label, _expectation, box, scrollTop) => {
      const resize = fakeResize();
      try {
        let promptOpen = false;
        mockLayout(
          () => box,
          () => (promptOpen ? 372 : 400),
        );
        const { session } = await mountConversation([reply(1, "最初の行\n終わり")]);
        const view = main();
        placeAtLastLine(view);
        await flush();
        view.scrollDOM.scrollTop = 0;

        key(view, "i");
        promptOpen = true;
        resize.run(view.scrollDOM);
        await flush();
        await flush();

        expect({
          cursor: atLastLine(view),
          scrollTop: view.scrollDOM.scrollTop,
          prompt: screen.queryByRole("textbox", { name: "指示" }) !== null,
        }).toEqual({ cursor: "終わり", scrollTop, prompt: true });
        expect(session.snapshot().data?.conversation.runState).toBe("working");
      } finally {
        resize.restore();
      }
    },
  );
});

it("2 つの会話分割で操作中の分割の Space x / dd / 回答 / :images clear は操作中の会話だけを変え、背景の分割を閉じた後も残った分割の操作が動く", async () => {
  const makeData = (id: string, title: string) => {
    const data = structuredClone(snapshot);
    data.conversation = { ...data.conversation, id, title, lastSeq: 1, runState: "working" };
    data.draft = { text: "", images: ["img-a"], updatedAt: 10, updatedBy: "other" };
    data.queue = [
      {
        id: id === "c1" ? "q1" : "q2",
        text: `${title} の指示`,
        images: [],
        position: 1,
        stockItemId: null,
        clientId: null,
        createdAt: 0,
      },
    ];
    return data;
  };
  const makeApi = (data: Snapshot) => {
    const stop = vi.fn<ConversationApi["stop"]>(async () => ({}));
    const deleteQueue = vi.fn<ConversationApi["deleteQueue"]>(async () => {});
    const saveAnswers = vi.fn<ConversationApi["saveAnswers"]>(
      async (_id, questionSeq, answers) => ({ pendingAnswers: { questionSeq, answers } }),
    );
    const saveDraft = vi.fn<ConversationApi["saveDraft"]>(async (_id, body) => ({
      draft: {
        text: body.text,
        images: body.images,
        updatedAt: body.editedAt,
        updatedBy: body.clientId,
      },
      applied: true,
    }));
    const api = fakeApi({
      get: async () => structuredClone(data),
      events: async () => ({ events: [question], hasMore: false, lastSeq: 1 }),
      stop,
      deleteQueue,
      saveAnswers,
      saveDraft,
    });
    return { api, stop, deleteQueue, saveAnswers, saveDraft };
  };
  const env = {
    clientId: "tab",
    id: () => "message-id",
    now: () => 1000,
    schedule: (fn: () => void, ms: number) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  };
  const first = makeApi(makeData("c1", "予約 API"));
  const second = makeApi(makeData("c2", "見積もり"));
  const controller = new BufferController({ url: "/conversations/c1" });
  await controller.openInNewSplit("vertical", "/conversations/c2", "none");
  act(() => {
    controller.focusSplit("w1");
  });
  const session1 = new ConversationSession("c1", first.api, controller, env);
  const session2 = new ConversationSession("c2", second.api, controller, env);
  await session1.load();
  await session2.load();
  render(
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) =>
        id === "w1" ? (
          <ConversationPage session={session1} />
        ) : (
          <ConversationPage session={session2} />
        )
      }
    />,
  );
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  const queueLine = controller.windowLines("main").findIndex((line) => line.id === "queue:q1");
  act(() => controller.place("main", queueLine, 0));
  await act(async () => {
    await controller.run("agent.stop");
  });
  await act(async () => {
    await controller.run("item.delete");
  });
  await act(async () => {
    await controller.run("conversation.answer.0", controller.context("main"));
  });
  const answerPrompt = {
    label: controller.snapshot().prompt?.label,
    target: controller.snapshot().prompt?.target,
  };
  act(() => controller.setPromptDraft("回答文"));
  await act(async () => {
    await controller.submitPrompt("回答文");
  });
  await act(async () => {
    await controller.run("prompt.open", controller.context("main"));
  });
  const promptBefore = {
    label: controller.snapshot().prompt?.label,
    images: controller.snapshot().prompt?.images,
  };
  first.saveDraft.mockClear();
  second.saveDraft.mockClear();
  await act(async () => {
    await controller.command("images clear");
  });
  const cleared = {
    images: controller.snapshot().prompt?.images,
    saved1: first.saveDraft.mock.calls.map(([, body]) => body.images),
    saved2: second.saveDraft.mock.calls.map(([, body]) => body.images),
  };
  act(() => {
    controller.focusSplit("w2");
    controller.closeSplitWindow();
  });
  act(() => controller.closePrompt());
  await act(async () => {
    await controller.command("images clear");
  });
  const afterCloseCommand = controller.snapshot().notice;
  await act(async () => {
    await controller.run("agent.stop");
  });
  expect({
    queueLine: queueLine >= 0,
    answerPrompt,
    promptBefore,
    cleared,
    stopped: {
      first: first.stop.mock.calls.map(([id]) => id),
      second: second.stop.mock.calls.map(([id]) => id),
    },
    deleted: {
      first: first.deleteQueue.mock.calls.map(([id, item]) => [id, item]),
      second: second.deleteQueue.mock.calls.map(([id, item]) => [id, item]),
    },
    answered: {
      first: first.saveAnswers.mock.calls.map(([id]) => id),
      second: second.saveAnswers.mock.calls.map(([id]) => id),
    },
    ids: controller.splitWindows.ids(),
    afterCloseCommand,
  }).toEqual({
    queueLine: true,
    answerPrompt: { label: "Q1 への回答", target: "予約 API" },
    promptBefore: { label: "指示", images: 1 },
    cleared: { images: 0, saved1: [[]], saved2: [] },
    stopped: { first: ["c1", "c1"], second: [] },
    deleted: { first: [["c1", "q1"]], second: [] },
    answered: { first: ["c1"], second: [] },
    ids: ["w1"],
    afterCloseCommand: {
      message: "画像を貼れる入力欄を開いてから使ってください",
      kind: "error",
    },
  });
});

async function mountTwoSplitDrafts() {
  const data1 = structuredClone(snapshot);
  data1.conversation = { ...data1.conversation, id: "c1", title: "予約 API", lastSeq: 1 };
  const data2 = structuredClone(snapshot);
  data2.conversation = { ...data2.conversation, id: "c2", title: "見積もり", lastSeq: 0 };
  data2.draft = { text: "書きかけ B", images: [], updatedAt: 10, updatedBy: "other" };
  const send1 = vi.fn<ConversationApi["send"]>(async () => ({
    result: "delivered",
    queueItem: null,
  }));
  const send2 = vi.fn<ConversationApi["send"]>(async () => ({
    result: "delivered",
    queueItem: null,
  }));
  const api1 = fakeApi({
    get: async () => structuredClone(data1),
    events: async () => ({
      events: [
        {
          seq: 1,
          createdAt: 0,
          type: "assistant_text" as const,
          payload: { text: "既存", parent_tool_use_id: null },
        },
      ],
      hasMore: false,
      lastSeq: 1,
    }),
    send: send1,
  });
  const api2 = fakeApi({
    get: async () => structuredClone(data2),
    events: async () => ({ events: [], hasMore: false, lastSeq: 0 }),
    send: send2,
  });
  const env = {
    clientId: "tab",
    id: () => "message-id",
    now: () => 1000,
    schedule: (fn: () => void, ms: number) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  };
  const controller = new BufferController({ url: "/conversations/c1" });
  await controller.openInNewSplit("vertical", "/conversations/c2", "none");
  act(() => {
    controller.focusSplit("w1");
  });
  const session1 = new ConversationSession("c1", api1, controller, env);
  const session2 = new ConversationSession("c2", api2, controller, env);
  await session1.load();
  await session2.load();
  render(
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) =>
        id === "w1" ? (
          <ConversationPage session={session1} />
        ) : (
          <ConversationPage session={session2} />
        )
      }
    />,
  );
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  const split = (id: string) => document.querySelector<HTMLElement>(`[data-split-window="${id}"]`)!;
  const viewOf = (id: string) => {
    const region = within(split(id)).getByRole("region", {
      name: id === "w1" ? "予約 API" : "見積もり",
    });
    return EditorView.findFromDOM(region.querySelector<HTMLElement>(".cm-editor")!)!;
  };
  key(viewOf("w1"), "i");
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  const w1Prompt = EditorView.findFromDOM(
    within(split("w1")).getByRole("textbox", { name: "指示" })!,
  )!;
  type(w1Prompt, "A");
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  return { controller, send1, send2, split, w1Prompt };
}

it("背景の分割ウィンドウの入力欄は自分の分割の書きかけで開き、フォーカスを移してから送るとその書きかけを送る", async () => {
  const { controller, send1, send2, split } = await mountTwoSplitDrafts();
  const w2Prompt = EditorView.findFromDOM(
    within(split("w2")).getByRole("textbox", { name: "指示" })!,
  )!;
  const background = {
    split: controller.snapshot().splitId,
    text: w2Prompt.state.doc.toString(),
    stored: controller.splitPromptsFor("w2")?.draft,
    w1: controller.splitPromptsFor("w1")?.draft,
  };
  act(() => w2Prompt.contentDOM.focus());
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  const focused = {
    split: controller.snapshot().splitId,
    active: controller.snapshot().active,
    text: controller.promptText(),
  };
  key(w2Prompt, "Escape");
  key(w2Prompt, "Enter");
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect({
    background,
    focused,
    sent: send2.mock.calls.map(([id, body]) => [id, body.text]),
    firstSent: send1.mock.calls.length,
  }).toEqual({
    background: { split: "w1", text: "書きかけ B", stored: "書きかけ B", w1: "A" },
    focused: { split: "w2", active: "prompt", text: "書きかけ B" },
    sent: [["c2", "書きかけ B"]],
    firstSent: 0,
  });
});

it("操作中を w1 にしたまま背景の分割の入力欄にフォーカスすると w2 の入力欄が操作中になり、w1 の入力欄の書きかけと開閉は変わらない", async () => {
  const { controller, split, w1Prompt } = await mountTwoSplitDrafts();
  const w2Prompt = EditorView.findFromDOM(
    within(split("w2")).getByRole("textbox", { name: "指示" })!,
  )!;
  const before = {
    split: controller.snapshot().splitId,
    active: controller.snapshot().active,
    w1Text: w1Prompt.state.doc.toString(),
    w1Stored: controller.splitPromptsFor("w1")?.draft,
  };
  act(() => w2Prompt.contentDOM.focus());
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect({
    before,
    after: {
      split: controller.snapshot().splitId,
      active: controller.snapshot().active,
      w1Text: EditorView.findFromDOM(
        within(split("w1")).getByRole("textbox", { name: "指示" })!,
      )!.state.doc.toString(),
      w1Stored: controller.splitPromptsFor("w1")?.draft,
      w1Open: controller.splitPromptsFor("w1") !== null,
      w2Stored: controller.splitPromptsFor("w2")?.draft,
    },
  }).toEqual({
    before: { split: "w1", active: "prompt", w1Text: "A", w1Stored: "A" },
    after: {
      split: "w2",
      active: "prompt",
      w1Text: "A",
      w1Stored: "A",
      w1Open: true,
      w2Stored: "書きかけ B",
    },
  });
});

it("背景の空の会話は自分の分割の入力欄が開いているときの案内を出し、操作中の分割の入力欄の開閉で案内が変わらない", async () => {
  const data1 = structuredClone(snapshot);
  data1.conversation = { ...data1.conversation, id: "c1", title: "予約 API", lastSeq: 1 };
  const data2 = structuredClone(snapshot);
  data2.conversation = { ...data2.conversation, id: "c2", title: "見積もり", lastSeq: 0 };
  const send1 = vi.fn<ConversationApi["send"]>(async () => ({
    result: "delivered",
    queueItem: null,
  }));
  const send2 = vi.fn<ConversationApi["send"]>(async () => ({
    result: "delivered",
    queueItem: null,
  }));
  const api1 = fakeApi({
    get: async () => structuredClone(data1),
    events: async () => ({
      events: [
        {
          seq: 1,
          createdAt: 0,
          type: "assistant_text" as const,
          payload: { text: "既存", parent_tool_use_id: null },
        },
      ],
      hasMore: false,
      lastSeq: 1,
    }),
    send: send1,
  });
  const api2 = fakeApi({
    get: async () => structuredClone(data2),
    events: async () => ({ events: [], hasMore: false, lastSeq: 0 }),
    send: send2,
  });
  const env = {
    clientId: "tab",
    id: () => "message-id",
    now: () => 1000,
    schedule: (fn: () => void, ms: number) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  };
  const controller = new BufferController({ url: "/conversations/c1" });
  await controller.openInNewSplit("vertical", "/conversations/c2", "none");
  act(() => {
    controller.focusSplit("w1");
  });
  const session1 = new ConversationSession("c1", api1, controller, env);
  const session2 = new ConversationSession("c2", api2, controller, env);
  await session1.load();
  await session2.load();
  render(
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) =>
        id === "w1" ? (
          <ConversationPage session={session1} />
        ) : (
          <ConversationPage session={session2} />
        )
      }
    />,
  );
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  const split = (id: string) => document.querySelector<HTMLElement>(`[data-split-window="${id}"]`)!;
  const viewOf = (id: string) => {
    const region = within(split(id)).getByRole("region", {
      name: id === "w1" ? "予約 API" : "見積もり",
    });
    return EditorView.findFromDOM(region.querySelector<HTMLElement>(".cm-editor")!)!;
  };
  const backgroundHint = () => viewOf("w2").state.doc.toString();
  const initial = {
    hint: backgroundHint(),
    prompt: controller.splitPromptsFor("w2")?.spec.label,
  };
  key(viewOf("w1"), "i");
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  const opened = {
    hint: backgroundHint(),
    focusedPrompt: controller.snapshot().prompt?.label,
  };
  act(() => controller.closePrompt());
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect({
    initial,
    opened,
    closed: { hint: backgroundHint(), focusedPrompt: controller.snapshot().prompt },
  }).toEqual({
    initial: { hint: "指示を書いて送ると、AI が作業を始めます。", prompt: "指示" },
    opened: { hint: "指示を書いて送ると、AI が作業を始めます。", focusedPrompt: "指示" },
    closed: { hint: "指示を書いて送ると、AI が作業を始めます。", focusedPrompt: null },
  });
});

it("（US-093）PC の会話の末尾に、マージ中の回る印と「マージしています… (<経過>)」と段階の文を出し、1 秒ごとに経過を計算し直す", async () => {
  const api = fakeApi({
    get: async () => ({
      ...structuredClone(snapshot),
      currentStage: "done",
      merge: { state: "merging", startedAt: 88_000, phase: "closing_issues", issue: 519 },
    }),
  });
  const schedules: { fn: () => void; ms: number }[] = [];
  let now = 100_000;
  await mount(
    api,
    [],
    (fn, ms) => {
      schedules.push({ fn, ms });
      return () => {};
    },
    () => now,
  );
  expect(await screen.findByText(/マージしています…/)).toHaveTextContent(
    "マージしています… (12秒)",
  );
  expect(screen.getByText("issue #519 を閉じています")).toBeVisible();
  expect(screen.getByText("12秒").getAttribute("aria-live")).toBe("off");
  const tick = schedules.find((entry) => entry.ms === 1000)!;
  now = 101_000;
  await act(async () => {
    tick.fn();
  });
  expect(screen.getByText(/マージしています…/)).toHaveTextContent("マージしています… (13秒)");
});

it("（US-093）PC の会話でマージに失敗したら、失敗の文を role=alert で出す", async () => {
  const api = fakeApi({
    get: async () => ({
      ...structuredClone(snapshot),
      currentStage: "merge_approval",
      merge: { state: "failed", error: "マージできませんでした。理由" },
    }),
  });
  await mount(api);
  expect(await screen.findByRole("alert")).toHaveTextContent("マージできませんでした。理由");
  expect(screen.getByText("もう一度マージする")).toBeVisible();
});

it("（US-093）PC の会話でマージ待ちは「マージ待ちです (<位置>番目)」を出し、マージの操作を出さない", async () => {
  const api = fakeApi({
    get: async () => ({
      ...structuredClone(snapshot),
      currentStage: "merge_approval",
      merge: { state: "queued", position: 2 },
    }),
  });
  await mount(api);
  const note = await screen.findByText("マージ待ちです (2番目)");
  expect(note).toBeVisible();
  expect(note.closest('[role="status"]')).not.toBeNull();
  expect(screen.queryByText("マージ", { exact: true })).toBeNull();
  expect(screen.queryByText("PRマージ", { exact: true })).toBeNull();
});

it("（US-093）PC の会話で PR の状態の文を出し、人間の判断待ちの理由と続けるボタンを出す", async () => {
  const creating = fakeApi({
    get: async () => ({
      ...structuredClone(snapshot),
      currentStage: "merge_approval",
      prMerge: { state: "creating", number: null, reason: null, cause: null },
    }),
  });
  const first = await mount(creating);
  const status = await screen.findByText("PR を作っています…");
  expect(status).toBeVisible();
  expect(status.closest('[role="status"]')).not.toBeNull();
  first.unmount();

  const waiting = fakeApi({
    get: async () => ({
      ...structuredClone(snapshot),
      currentStage: "pr",
      prMerge: {
        state: "waiting_human",
        number: 12,
        reason: "PR のレビューが必要です。レビューが承認されたら、自動でマージを続けます。",
        cause: null,
      },
    }),
  });
  await mount(waiting);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "PR のレビューが必要です。レビューが承認されたら、自動でマージを続けます。",
  );
  expect(screen.getByText("もう一度 PR のマージを続ける")).toBeVisible();
});

it("（US-093）PC の会話で PR のコンフリクトを解いているときは、role=status に文と回る印を出す", async () => {
  const api = fakeApi({
    get: async () => ({
      ...structuredClone(snapshot),
      currentStage: "pr",
      prMerge: { state: "fixing", number: 12, reason: null, cause: "conflict" },
    }),
  });
  await mount(
    api,
    [],
    () => () => {},
    () => 1000,
  );
  const text = await screen.findByText("PR #12 のコンフリクトを解いています");
  const status = text.closest('[role="status"]');
  expect(status).not.toBeNull();
  expect({
    mark: status!.querySelector('[aria-hidden="true"]')?.textContent,
    doing: status!.className.includes("text-doing"),
  }).toEqual({ mark: "·", doing: true });
});

it("（US-016）質問をキャンセルすると、質問の区画は打ち切られた表示で履歴に移り、通常会話に戻れる", async () => {
  const cancelQuestion = vi.fn(async () => ({}));
  const { api, session } = await mount(fakeApi({ cancelQuestion }), [question]);
  const view = main();
  const cancelRow = [...view.contentDOM.querySelectorAll<HTMLElement>(".cm-line")].find((line) =>
    line.textContent?.includes("質問をキャンセル"),
  )!;
  const name = cancelRow.querySelector<HTMLElement>(".cm-menu-plain-name")!;
  expect({
    text: cancelRow.textContent,
    plain: cancelRow.classList.contains("cm-menu-plain"),
    danger: name.classList.contains("cm-menu-danger"),
    color: getComputedStyle(name).color,
  }).toEqual({
    text: "7.  質問をキャンセル  質問をやめて AI を止める",
    plain: true,
    danger: true,
    color: "var(--color-wait)",
  });
  await openLine("質問をキャンセル");
  expect(api.cancelQuestion).toHaveBeenCalledWith("c1");
  await act(async () => {
    session.receiveEvent({
      seq: 2,
      createdAt: 2,
      type: "stopped",
      payload: { reason: "user", question_cancelled: true },
    });
  });
  await flush();
  const doc = main().state.doc.toString();
  const rows = [...main().contentDOM.querySelectorAll<HTMLElement>(".cm-line")];
  expect({
    cancel: doc.includes("質問をやめて AI を止める"),
    send: doc.includes("回答をまとめて送る"),
    done: rows.filter((row) => row.querySelector(".cm-menu-done") !== null).length,
    options: rows
      .filter((row) => /定期処理|次の処理|変えられる/.test(row.textContent ?? ""))
      .map((row) => row.textContent),
    separator: doc.includes("質問をキャンセルしました"),
  }).toEqual({
    cancel: false,
    send: false,
    done: 0,
    options: ["1.  A. A  定期処理", "2.  B. B  次の処理", "3.  A. はい  変えられる"],
    separator: true,
  });
  key(main(), "i");
  await flush();
  expect(screen.getByRole("textbox", { name: "指示" })).toBeVisible();
});

describe("worktree の準備の表示", () => {
  const preparation = (
    values: Partial<NonNullable<Snapshot["worktreePreparation"]>> = {},
  ): NonNullable<Snapshot["worktreePreparation"]> => ({
    state: "preparing",
    phase: "creating",
    startedAt: 1000,
    finishedAt: null,
    error: null,
    notice: null,
    ...values,
  });
  it("作成中の会話では、段階の行を role=status で出し、経過を aria-live=off にして分ける", async () => {
    const api = fakeApi({
      get: async () => ({ ...structuredClone(snapshot), worktreePreparation: preparation() }),
    });
    await mount(api, [], undefined, () => 1000);
    await flush();
    const statuses = screen.getAllByRole("status").map((element) => element.textContent);
    expect(statuses).toContain("チェックアウトとリポジトリのフックを実行しています");
    const elapsed = Array.from(document.querySelectorAll('[aria-live="off"]')).map(
      (element) => element.textContent,
    );
    expect(elapsed).toContain("(0秒)");
    expect(screen.getByText("指示を書いて送ると、作成が終わってから AI が始めます。")).toBeTruthy();
  });
  it("作成中に預けた指示があるときは、届く前の指示を送る行を出さない", async () => {
    const api = fakeApi({
      get: async () => ({
        ...structuredClone(snapshot),
        worktreePreparation: preparation(),
        queue: [
          {
            id: "q1",
            position: 1,
            text: "依存を入れてからテストを流して",
            images: [],
            stockItemId: null,
            clientId: null,
            createdAt: 1,
          },
        ],
      }),
    });
    await mount(api);
    await flush();
    expect(main().state.doc.toString()).toContain("届く前の指示: 依存を入れてからテストを流して");
    expect(main().state.doc.toString()).not.toContain("届く前の指示を送る");
  });
  it("失敗した会話では、失敗の文を role=alert で出し、作り直しの行を Enter で実行できる", async () => {
    const retryWorktree = vi.fn(async () => ({ result: "started" as const }));
    const api = fakeApi({
      get: async () => ({
        ...structuredClone(snapshot),
        worktreePreparation: preparation({
          state: "failed",
          phase: null,
          finishedAt: 2000,
          error: "fatal: hook failed",
        }),
      }),
      retryWorktree,
    });
    await mount(api);
    await flush();
    expect(screen.getByRole("alert").textContent).toBe(
      "worktree を作成できませんでした: fatal: hook failed",
    );
    key(prompt(), "Escape");
    key(prompt(), "Escape");
    await flush();
    await openLine("worktree を作り直す");
    expect(retryWorktree).toHaveBeenCalledWith("c1");
  });
  it("既定ブランチを取得できなかった会話では、記録が無いあいだ本文の末尾に注意の行を出し、最初の指示が届くと消す", async () => {
    const notice = "GitHub から取得できなかったので、手元の既定ブランチから worktree を作りました";
    const api = fakeApi({
      get: async () => ({
        ...structuredClone(snapshot),
        worktreePreparation: preparation({
          state: "ready",
          phase: null,
          finishedAt: 2000,
          notice,
        }),
      }),
    });
    const { session } = await mount(api);
    await flush();
    expect(main().state.doc.toString()).toContain(notice);
    await act(async () => {
      session.receiveEvent({
        seq: 1,
        createdAt: 1,
        type: "user_message",
        payload: { text: "最初の指示", images: [], origin: "developer" },
      } as Event);
    });
    await flush();
    expect(main().state.doc.toString()).not.toContain(notice);
  });
  it("定期タスクの配達で始めた会話では、記録があっても本文の末尾に注意の行を出し、会話を終了すると消す", async () => {
    const notice = "GitHub から取得できなかったので、手元の既定ブランチから worktree を作りました";
    const scheduleEvent = {
      seq: 1,
      createdAt: 1,
      type: "user_message",
      payload: { text: "定期タスクの指示", images: [], origin: "schedule" },
    } as Event;
    const api = fakeApi({
      get: async () => ({
        ...structuredClone(snapshot),
        worktreePreparation: preparation({
          state: "ready",
          phase: null,
          finishedAt: 2000,
          notice,
        }),
      }),
    });
    const { session, unmount } = await mount(api, [scheduleEvent]);
    await flush();
    expect(main().state.doc.toString()).toContain(notice);
    await act(async () => {
      session.receiveEvent({
        seq: 2,
        createdAt: 2,
        type: "user_message",
        payload: { text: "続きの指示", images: [], origin: "developer" },
      } as Event);
    });
    await flush();
    expect(main().state.doc.toString()).toContain(notice);
    unmount();
    const endedApi = fakeApi({
      get: async () => ({
        ...structuredClone(snapshot),
        conversation: { ...snapshot.conversation, ended: true },
        worktreePreparation: preparation({
          state: "ready",
          phase: null,
          finishedAt: 2000,
          notice,
        }),
      }),
    });
    await mount(endedApi, [scheduleEvent]);
    await flush();
    expect(main().state.doc.toString()).not.toContain(notice);
  });
});

it("（US-103）会話の画面に schedule_new=1 が付いているときは、配信の schedule_changed でタスクを読み、あれば詳細に置き換える", async () => {
  const event: Event = {
    seq: 1,
    createdAt: 0,
    type: "assistant_text",
    payload: { text: "作ります。", parent_tool_use_id: null },
  };
  const api = fakeApi({
    get: async () => ({
      ...structuredClone(snapshot),
      conversation: { ...snapshot.conversation, lastSeq: 1 },
    }),
    events: async () => ({ events: [event], lastSeq: 1, hasMore: false }),
  });
  const controller = new BufferController({ url: "/conversations/c1?schedule_new=1" });
  const session = new ConversationSession("c1", api, controller, {
    clientId: "tab",
    id: () => "message-id",
    now: () => 1000,
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  });
  await session.load();
  let listener: ((message?: { type: string }) => void) | undefined;
  const loadTask = vi.fn(async () => ({ id: "t2" }));
  const openTask = vi.fn();
  render(
    <Layout
      controller={controller}
      main={
        <ConversationPage
          session={session}
          scheduleNew={{
            subscribe: (_topic, receive) => {
              listener = receive;
              return () => {};
            },
            loadTask,
            openTask,
          }}
        />
      }
    />,
  );
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  expect(listener).toBeDefined();
  await act(async () => {
    listener?.({ type: "schedule_changed" });
  });
  await waitFor(() => expect(loadTask).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(openTask).toHaveBeenCalledWith("t2"));
});

describe("古い記録の読み込み", () => {
  const assistant = (seq: number, text = `発言${seq}`): Event => ({
    seq,
    createdAt: seq,
    type: "assistant_text",
    payload: { text, parent_tool_use_id: null },
  });
  const all = Array.from({ length: 6 }, (_, index) => assistant(index + 1));
  function pagedApi(
    pageSize: number,
    options: { fail?: () => boolean; calls?: string[]; lastReadSeq?: number } = {},
  ) {
    const calls = options.calls ?? [];
    return fakeApi({
      get: async () => ({
        ...structuredClone(snapshot),
        conversation: {
          ...snapshot.conversation,
          lastSeq: 6,
          lastReadSeq: options.lastReadSeq ?? 6,
        },
      }),
      events: async (_id, range) => {
        calls.push("before" in range ? `before:${range.before}` : `after:${range.after}`);
        if (options.fail?.())
          throw new ConversationApiError(500, "internal", "取得できませんでした");
        if ("before" in range) {
          const older = all.filter((entry) => entry.seq < range.before);
          const page = older.slice(-pageSize);
          return { events: page, lastSeq: 6, hasMore: older.length > page.length };
        }
        return { events: [], lastSeq: 6, hasMore: false };
      },
    });
  }
  const lineHeight = 24;
  function mockLineBlocks() {
    const at = vi.spyOn(EditorView.prototype, "lineBlockAt").mockImplementation(function (
      this: EditorView,
      pos: number | { from: number; to: number },
    ) {
      const position = typeof pos === "number" ? pos : pos.from;
      const index = this.state.doc.lineAt(position).number - 1;
      const line = this.state.doc.line(index + 1);
      return {
        from: line.from,
        to: line.to,
        top: index * lineHeight,
        bottom: (index + 1) * lineHeight,
        height: lineHeight,
      } as never;
    });
    const height = vi.spyOn(EditorView.prototype, "lineBlockAtHeight").mockImplementation(function (
      this: EditorView,
      value: number,
    ) {
      const index = Math.max(0, Math.min(this.state.doc.lines - 1, Math.floor(value / lineHeight)));
      return this.lineBlockAt(this.state.doc.line(index + 1).from);
    });
    return [at, height];
  }
  const scrollTo = (value: number, user = true) => {
    const view = main();
    view.scrollDOM.scrollTop = value;
    if (user) fireEvent.wheel(view.scrollDOM, { deltaY: -1 });
    act(() => {
      view.scrollDOM.dispatchEvent(new Event("scroll"));
    });
  };

  it("先頭までスクロールすると 1 ページ前を読み込んで先頭に足し、失敗したら知らせて自動では再試行せず、もう一度先頭までスクロールすると読み込む", async () => {
    const spies = mockLineBlocks();
    let fail = false;
    const calls: string[] = [];
    const mounted = await mount(pagedApi(2, { fail: () => fail, calls }));
    try {
      scrollTo(lineHeight);
      expect(calls).toEqual(["before:7"]);
      scrollTo(0);
      await flush();
      expect({
        doc: main().state.doc.toString(),
        cursor: main().state.doc.lineAt(main().state.selection.main.head).text,
        scrollTop: main().scrollDOM.scrollTop,
        calls,
      }).toEqual({
        doc: "発言3\n発言4\n発言5\n発言6",
        cursor: "発言5",
        scrollTop: lineHeight * 2,
        calls: ["before:7", "before:5"],
      });

      fail = true;
      scrollTo(0);
      await flush();
      expect({
        notice: mounted.controller.snapshot().notice,
        calls,
      }).toEqual({
        notice: {
          kind: "error",
          message: "前の記録を読み込めませんでした。もう一度読み込んでください",
        },
        calls: ["before:7", "before:5", "before:3"],
      });
      await flush();
      expect(calls).toEqual(["before:7", "before:5", "before:3"]);

      fail = false;
      scrollTo(lineHeight);
      scrollTo(0);
      await flush();
      expect({
        doc: main().state.doc.toString(),
        calls,
      }).toEqual({
        doc: "発言1\n発言2\n発言3\n発言4\n発言5\n発言6",
        calls: ["before:7", "before:5", "before:3", "before:3"],
      });
    } finally {
      spies.forEach((spy) => spy.mockRestore());
      await act(async () => mounted.unmount());
    }
  });

  it("会話内の検索は、未読み込みの古い記録があるときは全部読み込んでから探し、全部読み込んだときと同じ結果になる", async () => {
    const search = async () => {
      const view = main();
      key(view, "/");
      await waitFor(() => expect(view.dom.querySelector(".cm-vim-panel input")).not.toBeNull());
      const input = view.dom.querySelector<HTMLInputElement>(".cm-vim-panel input")!;
      fireEvent.input(input, { target: { value: "発言1" } });
      fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
      await flush();
      return view.state.doc.lineAt(view.state.selection.main.head).text;
    };
    const calls: string[] = [];
    const paged = await mount(pagedApi(2, { calls }));
    let pagedResult: { cursor: string; doc: string[]; hasOlder: boolean };
    try {
      const cursor = await search();
      pagedResult = {
        cursor,
        doc: paged.controller.windowLines("main").map((line) => line.text),
        hasOlder: paged.session.store.hasOlder,
      };
    } finally {
      await act(async () => paged.unmount());
    }
    const full = await mount(pagedApi(10));
    let fullResult: { cursor: string; doc: string[] };
    try {
      const cursor = await search();
      fullResult = {
        cursor,
        doc: full.controller.windowLines("main").map((line) => line.text),
      };
    } finally {
      await act(async () => full.unmount());
    }
    expect({ ...pagedResult, calls }).toEqual({
      ...fullResult,
      hasOlder: false,
      calls: ["before:7", "before:5", "before:3"],
    });
  });

  it("会話内の検索のための古い記録の読み込みに失敗したときは探さず、理由を出す", async () => {
    const calls: string[] = [];
    let fail = false;
    const mounted = await mount(pagedApi(2, { fail: () => fail, calls }));
    try {
      fail = true;
      key(main(), "/");
      await flush();
      expect({
        panel: main().dom.querySelector(".cm-vim-panel input") !== null,
        notice: mounted.controller.snapshot().notice,
        calls,
      }).toEqual({
        panel: false,
        notice: { kind: "error", message: "取得できませんでした" },
        calls: ["before:7", "before:5"],
      });
    } finally {
      await act(async () => mounted.unmount());
    }
  });

  it("未読がある会話を開いた直後は、表示の先頭が 0 のスクロールイベントでも古い記録を読まず、上へスクロールすると読む", async () => {
    const spies = mockLineBlocks();
    const calls: string[] = [];
    const mounted = await mount(pagedApi(4, { calls, lastReadSeq: 4 }), [], undefined, undefined, {
      recap: true,
    });
    try {
      expect({
        calls,
        hasOlder: mounted.session.store.hasOlder,
        cursor: mounted.controller.currentLine()?.text,
        scrollTop: main().scrollDOM.scrollTop,
      }).toEqual({
        calls: ["before:7"],
        hasOlder: true,
        cursor: "発言5",
        scrollTop: 0,
      });
      scrollTo(0, false);
      await flush();
      expect(calls).toEqual(["before:7"]);
      scrollTo(lineHeight);
      scrollTo(0);
      await flush();
      expect(calls).toEqual(["before:7", "before:3"]);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
      await act(async () => mounted.unmount());
    }
  });

  it("古い位置へ移るときは、その記録を含むページまで読み込んでから移る", async () => {
    const calls: string[] = [];
    const mounted = await mount(pagedApi(2, { calls }));
    try {
      let result: boolean | Promise<boolean> = false;
      await act(async () => {
        result = mounted.controller.placeRecord("main", 1, 0, 0);
        expect(result).toBeInstanceOf(Promise);
        expect(await result).toBe(true);
      });
      await flush();
      expect({
        cursor: mounted.controller.currentLine()?.text,
        hasOlder: mounted.session.store.hasOlder,
        calls,
      }).toEqual({
        cursor: "発言1",
        hasOlder: false,
        calls: ["before:7", "before:5", "before:3"],
      });
    } finally {
      await act(async () => mounted.unmount());
    }
  });
});
