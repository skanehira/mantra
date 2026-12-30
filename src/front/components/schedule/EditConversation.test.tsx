import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { EditorView } from "@codemirror/view";
import { BufferController, scheduleConversationHost } from "../../buffer/controller";
import { Layout } from "../../buffer/Layout";
import {
  createEditConversationSession,
  editConversationMessage,
  editConversationSnapshot,
  fakeConversationApi,
} from "./EditConversation.test-support";
import { EditConversation, type ScheduleConversationServices } from "./EditConversation";
import type { StockApi } from "../../lib/stock/api";
import { ConversationCompletion } from "../../lib/conversation/completion";
import { createStockWorkspace } from "../../lib/stock/workspace";

const stops: (() => void)[] = [];
afterEach(() => {
  cleanup();
  stops.splice(0).forEach((stop) => stop());
});

function newController() {
  const controller = new BufferController({ url: "/schedule/t1" });
  controller.navigate = vi.fn() as unknown as BufferController["navigate"];
  controller.notify = vi.fn() as unknown as BufferController["notify"];
  return controller;
}

function editTree(
  controller: BufferController,
  services: ScheduleConversationServices,
  conversationId: string | null,
  options: {
    taskTitle?: string;
    onOpenConversation?: (id: string) => void;
    onStartConversation?: () => void;
    startError?: string | null;
    starting?: boolean;
    stockSession?: (id: string) => ReturnType<ReturnType<typeof createStockWorkspace>["session"]>;
  } = {},
) {
  return (
    <Layout
      controller={controller}
      main={
        <EditConversation
          controller={controller}
          taskTitle={options.taskTitle ?? "デプロイの確認"}
          conversationId={conversationId}
          services={services}
          onOpenConversation={options.onOpenConversation ?? vi.fn()}
          onStartConversation={options.onStartConversation ?? vi.fn()}
          startError={options.startError ?? null}
          starting={options.starting ?? false}
          stockSession={options.stockSession}
        />
      }
    />
  );
}

async function mountEdit(
  options: {
    conversationId?: string | null;
    events?: (typeof editConversationMessage)[];
    onOpenConversation?: (id: string) => void;
    onStartConversation?: () => void;
    startError?: string | null;
    starting?: boolean;
  } = {},
) {
  const api = fakeConversationApi({
    get: async () => ({
      ...structuredClone(editConversationSnapshot),
      conversation: {
        ...editConversationSnapshot.conversation,
        lastSeq: options.events?.length ?? 0,
      },
    }),
    events: async () => ({
      events: options.events ?? [],
      lastSeq: options.events?.length ?? 0,
      hasMore: false,
    }),
  });
  const controller = newController();
  const session = createEditConversationSession("edit-chat", api, controller);
  const services = {
    load: async () => {
      await session.load();
      return session;
    },
    subscribe: () => () => {},
  };
  const onOpenConversation = options.onOpenConversation ?? vi.fn();
  const onStartConversation = options.onStartConversation ?? vi.fn();
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      {editTree(
        controller,
        services,
        options.conversationId === undefined ? "edit-chat" : options.conversationId,
        {
          onOpenConversation,
          onStartConversation,
          startError: options.startError ?? null,
          starting: options.starting ?? false,
        },
      )}
    </SWRConfig>,
  );
  await act(async () => {
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  });
  return { api, controller, session, onOpenConversation, onStartConversation };
}

describe("定期タスクの編集の会話", () => {
  it("編集の会話がまだ無いときは案内と「会話を始める」のボタンを出し、押すと始める処理を呼ぶ", async () => {
    const onStartConversation = vi.fn();
    await mountEdit({
      conversationId: null,
      onStartConversation,
      startError: "配達先のプロジェクトの登録が解除されています。",
    });
    expect(
      screen.getByText("まだ会話はありません。会話を始めると、AI と話してこのタスクを直せます。"),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "配達先のプロジェクトの登録が解除されています。",
    );
    fireEvent.click(screen.getByRole("button", { name: "会話を始める" }));
    expect(onStartConversation).toHaveBeenCalledTimes(1);
    cleanup();
    await mountEdit({ conversationId: null, starting: true });
    expect(screen.getByRole("button", { name: "会話を始める" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("会話の題名と「会話の画面で開く」のボタンを出し、本文にフォーカスを置いて i で入力欄を開き Normal の Enter で送れる", async () => {
    const onOpenConversation = vi.fn();
    const { api, controller } = await mountEdit({
      events: [editConversationMessage],
      onOpenConversation,
    });
    expect(await screen.findByText("デプロイの確認 の編集", { exact: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "会話の画面で開く" }));
    expect(onOpenConversation).toHaveBeenCalledWith("edit-chat");
    const body = document.querySelector<HTMLElement>("[data-schedule-conversation] .cm-content")!;
    await waitFor(() => expect(document.activeElement).toBe(body));
    expect(controller.snapshot().active).toBe("schedule-conversation");
    const view = EditorView.findFromDOM(body)!;
    act(() => {
      fireEvent.keyDown(view.contentDOM, { key: "i" });
    });
    const prompt = await screen.findByRole("textbox", { name: "指示" });
    expect(controller.snapshot().active).toBe("prompt");
    expect(controller.snapshot().mode).toBe("INSERT");
    expect(statusLineText()).toContain("INSERT");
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
      expect(api.send).toHaveBeenCalledWith(
        "edit-chat",
        expect.objectContaining({ text: "指示を短くして" }),
      ),
    );
    await waitFor(() => expect(controller.snapshot().active).toBe("schedule-conversation"));
    expect(statusLineText()).toContain("NORMAL");
  });

  it("会話の本文にフォーカスがあるあいだは会話の窓の Space のプレフィックスが働き、ページのキーは使わない", async () => {
    const { controller } = await mountEdit({ events: [editConversationMessage] });
    const body = document.querySelector<HTMLElement>("[data-schedule-conversation] .cm-content")!;
    await waitFor(() => expect(document.activeElement).toBe(body));
    const before = controller.snapshot().treeOpen;
    act(() => {
      fireEvent.keyDown(body, { key: " " });
    });
    expect(controller.snapshot().prefix).toBe("<Space>");
    act(() => {
      fireEvent.keyDown(body, { key: "m" });
    });
    expect(controller.snapshot().treeOpen).toBe(!before);
    expect(controller.snapshot().prefix).toBe("");
  });

  it("空の会話では入力欄が開いて Insert モードになる", async () => {
    const { controller } = await mountEdit({ events: [] });
    const prompt = await screen.findByRole("textbox", { name: "指示" });
    await waitFor(() => expect(document.activeElement).toBe(prompt));
    expect(controller.snapshot().active).toBe("prompt");
    expect(controller.snapshot().mode).toBe("INSERT");
  });

  it("入力欄を開いたまま画面を離れて別の会話の画面を開いても、前の会話の入力欄は残らず、マウントしている会話の入力欄だけを返す", async () => {
    const controller = newController();
    const splitId = controller.snapshot().splitId;
    const hostKey = scheduleConversationHost(splitId);
    const apiA = fakeConversationApi({
      get: async () => ({
        ...structuredClone(editConversationSnapshot),
        conversation: { ...editConversationSnapshot.conversation, id: "edit-a" },
      }),
      events: async () => ({ events: [], lastSeq: 0, hasMore: false }),
    });
    const sessionA = createEditConversationSession("edit-a", apiA, controller);
    const cache = new Map();
    const first = render(
      <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
        {editTree(
          controller,
          {
            load: async () => {
              await sessionA.load();
              return sessionA;
            },
            subscribe: () => () => {},
          },
          "edit-a",
        )}
      </SWRConfig>,
    );
    const prompt = await screen.findByRole("textbox", { name: "指示" });
    await waitFor(() => expect(document.activeElement).toBe(prompt));
    expect(controller.scheduleConversationPrompt(splitId, "edit-a")).not.toBeNull();
    expect(controller.scheduleConversationPrompt(splitId, "edit-b")).toBeNull();
    expect(controller.promptStateFor(hostKey, "edit-a")).not.toBeNull();
    expect(controller.promptStateFor(hostKey, "edit-b")).toBeNull();
    act(() => controller.leaveScheduleConversation());
    first.unmount();
    expect(controller.scheduleConversationPrompt(splitId, "edit-a")).toBeNull();
    expect(controller.promptStateFor(hostKey, "edit-a")).toBeNull();

    const apiB = fakeConversationApi({
      get: async () => ({
        ...structuredClone(editConversationSnapshot),
        conversation: {
          ...editConversationSnapshot.conversation,
          id: "edit-b",
          title: "別のタスク の編集",
          lastSeq: 1,
        },
      }),
      events: async () => ({ events: [editConversationMessage], lastSeq: 1, hasMore: false }),
    });
    const sessionB = createEditConversationSession("edit-b", apiB, controller);
    render(
      <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
        {editTree(
          controller,
          {
            load: async () => {
              await sessionB.load();
              return sessionB;
            },
            subscribe: () => () => {},
          },
          "edit-b",
          { taskTitle: "別のタスク" },
        )}
      </SWRConfig>,
    );
    await screen.findByText("確認しました。");
    const body = document.querySelector<HTMLElement>("[data-schedule-conversation] .cm-content")!;
    await waitFor(() => expect(document.activeElement).toBe(body));
    expect(screen.queryByRole("textbox", { name: "指示" })).toBeNull();
    expect(controller.snapshot().active).toBe("schedule-conversation");
  });

  it("会話の窓にフォーカスがあるまま画面を離れると、ページの状態に戻りスコープを片付ける", async () => {
    const { controller } = await mountEdit({ events: [] });
    const splitId = controller.snapshot().splitId;
    const prompt = await screen.findByRole("textbox", { name: "指示" });
    await waitFor(() => expect(document.activeElement).toBe(prompt));
    expect(controller.scheduleConversationFocused()).toBe(true);
    cleanup();
    expect(controller.scheduleConversationFocused()).toBe(false);
    expect(controller.snapshot().active).toBe("main");
    expect(controller.scheduleConversationPrompt(splitId, "edit-chat")).toBeNull();
  });

  it("画面の読み込み直しで services が新しいオブジェクトに変わっても、開いた入力欄は閉じず購読を張り直さない", async () => {
    const controller = newController();
    const api = fakeConversationApi({
      events: async () => ({ events: [], lastSeq: 0, hasMore: false }),
    });
    const session = createEditConversationSession("edit-chat", api, controller);
    const load = vi.fn(async () => {
      await session.load();
      return session;
    });
    const subscribe = vi.fn(() => () => {});
    const cache = new Map();
    const tree = (services: ScheduleConversationServices) => (
      <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
        {editTree(controller, services, "edit-chat")}
      </SWRConfig>
    );
    const { rerender } = render(tree({ load, subscribe }));
    const prompt = await screen.findByRole("textbox", { name: "指示" });
    await waitFor(() => expect(document.activeElement).toBe(prompt));
    rerender(tree({ load, subscribe }));
    await waitFor(() => expect(controller.snapshot().active).toBe("prompt"));
    expect(screen.getByRole("textbox", { name: "指示" })).toBe(prompt);
    expect(document.activeElement).toBe(prompt);
    expect(subscribe).toHaveBeenCalledTimes(1);
  });
});

function stockWorkspace(controller: BufferController) {
  const stockApi = {
    list: vi.fn(async () => []),
    threads: vi.fn(async () => []),
    add: vi.fn(),
    edit: vi.fn(),
    cancel: vi.fn(),
    restore: vi.fn(),
    send: vi.fn(async () => ({ instructions: { count: 0, delivery: null }, questions: [] })),
    propose: vi.fn(async () => null),
    close: vi.fn(),
    finish: vi.fn(),
  } as unknown as StockApi;
  const workspace = createStockWorkspace({
    api: stockApi,
    controller,
    conversations: { upload: vi.fn() } as never,
    env: { clientId: "tab", id: () => "entry", now: () => 0, schedule: () => () => {} },
    completion: new ConversationCompletion(fakeConversationApi(), {
      now: () => 0,
      schedule: () => () => {},
    }),
    subscribe: () => () => {},
    subscribeThread: () => () => {},
    openFile: vi.fn(),
    queuedId: () => undefined,
    lookup: (id) => (id === "edit-chat" ? editConversationSnapshot.conversation : undefined),
  });
  stops.push(workspace.start());
  return workspace;
}

describe("編集の会話の埋め込み", () => {
  it("会話を読み込むと、この画面の開いている会話として controller に登録し、画面を離れると解除する", async () => {
    const { controller } = await mountEdit({ events: [editConversationMessage] });
    await waitFor(() => expect(controller.activeConversation()).toBe("edit-chat"));
    cleanup();
    expect(controller.activeConversation()).toBeNull();
  });

  it("引用の入力欄を開き直すときは、前の入力欄を閉じて書きかけを残す", async () => {
    const controller = newController();
    const stock = stockWorkspace(controller);
    const api = fakeConversationApi({
      get: async () => ({
        ...structuredClone(editConversationSnapshot),
        conversation: { ...editConversationSnapshot.conversation, lastSeq: 1 },
      }),
      events: async () => ({ events: [editConversationMessage], lastSeq: 1, hasMore: false }),
    });
    const session = createEditConversationSession("edit-chat", api, controller);
    const services = {
      load: async () => {
        await session.load();
        return session;
      },
      subscribe: () => () => {},
    };
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        {editTree(controller, services, "edit-chat", { stockSession: stock.session })}
      </SWRConfig>,
    );
    await screen.findByText("デプロイの確認 の編集", { exact: true });
    const body = document.querySelector<HTMLElement>("[data-schedule-conversation] .cm-content")!;
    await waitFor(() => expect(document.activeElement).toBe(body));
    await waitFor(() => expect(controller.activeConversation()).toBe("edit-chat"));
    const view = EditorView.findFromDOM(body)!;
    act(() => {
      fireEvent.keyDown(view.contentDOM, { key: "i" });
    });
    const prompt = await screen.findByRole("textbox", { name: "指示" });
    const promptView = EditorView.findFromDOM(prompt)!;
    act(() => {
      promptView.dispatch({
        changes: { from: 0, insert: "指示を短くして" },
        selection: { anchor: "指示を短くして".length },
      });
    });
    await waitFor(() =>
      expect(controller.promptText(scheduleConversationHost(controller.snapshot().splitId))).toBe(
        "指示を短くして",
      ),
    );
    act(() => {
      stock.session("edit-chat").compose("question", "デプロイの確認 の編集", {
        kind: "conversation",
        mode: "line",
        text: "確認しました。",
        start: { seq: 1, line: 0, col: 0 },
        end: { seq: 1, line: 0, col: 7 },
      });
    });
    const next = await screen.findByRole("textbox", { name: "質問" });
    expect(screen.queryByRole("textbox", { name: "指示" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(next));
    await waitFor(() =>
      expect(api.saveDraft).toHaveBeenCalledWith(
        "edit-chat",
        expect.objectContaining({ text: "指示を短くして" }),
      ),
    );
    expect(controller.snapshot().prompt?.label).toBe("質問");
  });
});

function statusLineText(): string {
  return Array.from(document.querySelectorAll('[role="status"]'))
    .map((element) => element.textContent ?? "")
    .join(" ");
}
