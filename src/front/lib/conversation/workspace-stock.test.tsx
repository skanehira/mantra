import { staleAgentMessage } from "../../../shared/conversation/agent-switch";
import type { StockItem } from "../../../shared/stock";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { App } from "../../App";
import { BufferController } from "../../buffer/controller";
import { createNavigation } from "../../shell/navigation";
import { createBrowserController } from "../browser";
import type { RealtimeSocket } from "../realtime";
import { parseRoute } from "../routes";
import type { StockApi } from "../stock/api";
import { ConversationApiError, createConversationApi } from "./api";
import type { Snapshot } from "./types";
import { createConversationWorkspace } from "./workspace";

const stops: (() => void)[] = [];
afterEach(() => {
  cleanup();
  stops.splice(0).forEach((stop) => stop());
});

const snapshot: Snapshot = {
  conversation: {
    id: "c",
    projectId: "p",
    projectName: "p",
    title: "決済",
    kind: "chat",
    apiProvider: null,
    agent: "claude",
    parentConversationId: null,
    cwd: "/p",
    worktree: null,
    runState: "idle",
    stopReason: null,
    resetsAt: null,
    lastSeq: 1,
    lastReadSeq: 1,
    lastPosition: null,
    closedAt: null,
  },
  draft: null,
  queue: [],
  pendingAnswers: null,
  pendingPermission: null,
  backgroundWait: null,
};
const stockApi = {
  list: async () => [],
  threads: async () => [],
  add: async () => {
    throw new Error("使いません");
  },
  edit: async () => {
    throw new Error("使いません");
  },
  cancel: async () => {
    throw new Error("使いません");
  },
  restore: async () => {
    throw new Error("使いません");
  },
  send: async () => ({ instructions: { count: 0, delivery: null }, questions: [] }),
  propose: async () => null,
  close: async () => ({ id: "t1", closedAt: 0 }),
  finish: async () => {
    throw new Error("使いません");
  },
} satisfies StockApi;

function socket(): RealtimeSocket {
  return { onopen: null, onclose: null, onmessage: null, onerror: null, send() {}, close() {} };
}

async function reopenAfterLeaving(failure: { status: number; code: string; message: string }) {
  let failing = false;
  const api = createConversationApi(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (failing)
      return Response.json(
        { error: { code: failure.code, message: failure.message } },
        { status: failure.status },
      );
    return Response.json(
      url.includes("/events")
        ? {
            events: [
              {
                seq: 1,
                createdAt: 1,
                type: "assistant_text",
                payload: { text: "調べました", parent_tool_use_id: null },
              },
            ],
            hasMore: false,
            lastSeq: 1,
          }
        : structuredClone(snapshot),
    );
  });
  const navigation = createNavigation({ kind: "home" }, () => {});
  const controller = new BufferController({ navigate: navigation.navigate });
  const realtime = socket();
  const workspace = createConversationWorkspace(
    api,
    controller,
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    () => realtime,
    { stock: stockApi },
  );
  stops.push(workspace.start());
  realtime.onopen?.();
  render(
    <SWRConfig value={{ provider: () => new Map(), revalidateOnFocus: false }}>
      <App
        controller={controller}
        navigation={navigation}
        loadScreen={workspace.loadScreen}
        renderRight={workspace.renderRight}
        connection={workspace.connection}
      />
    </SWRConfig>,
  );
  await act(async () => controller.navigate("/conversations/c"));
  await waitFor(() =>
    expect(controller.windowLines("main").map((line) => line.text)).toContain("調べました"),
  );
  await act(async () => controller.navigate("/terminals/t"));
  failing = true;

  await act(async () => {
    controller.changeScreen("/conversations/c", "e2");
    navigation.open({ ...parseRoute("/conversations/c"), entry: "e2" });
    controller.update({});
  });
  await screen.findByText(failure.message, { exact: true });
  await act(async () => controller.actions.get("stock.list")!.run(controller.context()));
  return controller;
}

it("外の画面にいるあいだに削除された会話を新しく開き直すと、読み込みが失敗した画面でストックの一覧を開かず、会話を開くよう知らせる", async () => {
  const controller = await reopenAfterLeaving({
    status: 404,
    code: "not_found",
    message: "ありません",
  });

  expect(controller.snapshot().notice?.message).toBe("会話を開いてから使えます");
  expect(controller.right.current).toBeNull();
});

it("外の画面から会話を新しく開き直してサーバーにつながらなかったときは、ストックの一覧を開ける", async () => {
  await reopenAfterLeaving({ status: 503, code: "network_error", message: "つながりません" });

  expect(await screen.findByRole("region", { name: "ストック: 決済" })).toBeVisible();
});

it("会話の表示で受け取ったスキルの一覧は、同じ会話のストックの入力欄でも、問い合わせ直しの応答を待たずに候補に並ぶ", async () => {
  let asked = 0;
  const api = createConversationApi(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("/commands")) {
      asked += 1;
      return asked === 1
        ? Response.json({
            commands: [{ name: "dev-spec", description: "設計を進める" }],
            loading: false,
          })
        : new Promise<Response>(() => {});
    }
    return Response.json(
      url.includes("/events")
        ? {
            events: [
              {
                seq: 1,
                createdAt: 1,
                type: "assistant_text",
                payload: { text: "調べました", parent_tool_use_id: null },
              },
            ],
            hasMore: false,
            lastSeq: 1,
          }
        : structuredClone(snapshot),
    );
  });
  const navigation = createNavigation({ kind: "home" }, () => {});
  const controller = new BufferController({ navigate: navigation.navigate });
  const realtime = socket();
  const workspace = createConversationWorkspace(
    api,
    controller,
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    () => realtime,
    { stock: stockApi },
  );
  stops.push(workspace.start());
  realtime.onopen?.();
  render(
    <SWRConfig value={{ provider: () => new Map(), revalidateOnFocus: false }}>
      <App
        controller={controller}
        navigation={navigation}
        loadScreen={workspace.loadScreen}
        renderRight={workspace.renderRight}
        connection={workspace.connection}
      />
    </SWRConfig>,
  );
  await act(async () => controller.navigate("/conversations/c"));
  await waitFor(() =>
    expect(controller.windowLines("main").map((line) => line.text)).toContain("調べました"),
  );
  const line = controller.windowLines("main").findIndex((entry) => entry.text === "調べました");
  await act(async () => controller.run("stock.instruct", { ...controller.context("main"), line }));
  const prompt = EditorView.findFromDOM(await screen.findByRole("textbox", { name: "指示" }))!;
  act(() => prompt.dispatch({ changes: { from: 0, insert: "/" }, selection: { anchor: 1 } }));

  expect({
    asked,
    rows: within(screen.getByLabelText("補完の候補"))
      .getAllByRole("option")
      .map((option) => option.textContent),
  }).toEqual({ asked: 2, rows: ["/dev-spec設計を進める"] });
});

async function openStockDestination(label: string) {
  const data = structuredClone(snapshot);
  data.conversation.agentRevision = 0;
  const original = structuredClone(data);
  let readLatest = false;
  const api = createConversationApi(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    return Response.json(
      url.includes("/events")
        ? {
            events: [
              {
                seq: 1,
                createdAt: 1,
                type: "assistant_text",
                payload: { text: "調べました", parent_tool_use_id: null },
              },
            ],
            hasMore: false,
            lastSeq: data.conversation.lastSeq,
          }
        : readLatest
          ? data
          : original,
    );
  });
  const item: StockItem = {
    id: "s",
    conversationId: "c",
    images: [],
    kind: "instruction",
    quote: {
      kind: "conversation",
      mode: "line",
      text: "調べました",
      start: { seq: 1, line: 0, col: 0 },
      end: { seq: 1, line: 0, col: 6 },
    },
    text: "確認して",
    state: "stocked",
    stale: false,
    sentAt: null,
    sentSeq: null,
    thread: null,
  };
  const send = vi.fn<StockApi["send"]>(async (_id, body) => {
    if (body.expectedAgentRevision !== data.conversation.agentRevision)
      throw new ConversationApiError(409, "conflict", staleAgentMessage);
    return { instructions: { count: 0, delivery: null }, questions: [] };
  });
  const navigation = createNavigation({ kind: "home" }, () => {});
  const controller = new BufferController({ navigate: navigation.navigate });
  const realtime = socket();
  let ids = 0;
  const workspace = createConversationWorkspace(
    api,
    controller,
    { clientId: "tab", id: () => `id-${++ids}`, now: () => 0, schedule: () => () => {} },
    () => realtime,
    { stock: { ...stockApi, list: async () => [item], send } },
  );
  stops.push(workspace.start());
  realtime.onopen?.();
  render(
    <SWRConfig value={{ provider: () => new Map(), revalidateOnFocus: false }}>
      <App
        controller={controller}
        navigation={navigation}
        loadScreen={workspace.loadScreen}
        renderRight={workspace.renderRight}
        connection={workspace.connection}
      />
    </SWRConfig>,
  );
  await act(async () => controller.navigate("/conversations/c"));
  await waitFor(() =>
    expect(controller.windowLines("main").map((line) => line.text)).toContain("調べました"),
  );
  await act(async () => controller.run("stock.list"));
  expect(await screen.findByText("送る (送り先: 決済 / Claude Code (デフォルト))")).toBeVisible();
  const menu = () =>
    controller
      .windowLines("right")
      .find((line) => line.kind === "menu" && line.text.includes(label))!;
  return {
    controller,
    workspace,
    menu,
    send,
    realtime,
    data,
    readCurrent: () => {
      readLatest = true;
    },
  };
}

it.each([
  ["all", "全部送る"],
  ["questions", "質問だけ送る"],
  ["instructions", "指示だけ送る"],
] as const)("PC のストック一覧とキーの %s は、描画済みの送り先を使う", async (kind, label) => {
  const { controller, menu, send, realtime, data, readCurrent } = await openStockDestination(label);
  const oldMenu = menu().open!;
  data.conversation = {
    ...data.conversation,
    agent: "codex",
    agentRevision: 2,
    lastSeq: 2,
  };
  await act(async () => controller.run(`stock.send.${kind}`, controller.context("right")));
  expect(screen.getByText("送る (送り先: 決済 / Claude Code (デフォルト))")).toBeVisible();

  readCurrent();
  await act(async () => {
    realtime.onmessage?.({
      data: JSON.stringify({
        topic: "conversation:c",
        seq: 2,
        type: "event",
        payload: {
          conversation_id: "c",
          seq: 2,
          created_at: 2,
          sdk_uuid: null,
          type: "agent_changed",
          payload: { from: "claude", to: "codex" },
        },
      }),
    });
    realtime.onmessage?.({
      data: JSON.stringify({
        topic: "conversation:c",
        seq: 2,
        type: "changed",
        payload: { parts: ["status_line", "answers"] },
      }),
    });
  });
  expect(await screen.findByText("送る (送り先: 決済 / Codex)")).toBeVisible();
  await act(async () => {
    await expect(oldMenu()).rejects.toThrow(staleAgentMessage);
  });
  await act(async () => menu().open!());
  await act(async () => controller.run(`stock.send.${kind}`, controller.context("right")));
  expect(send.mock.calls.map(([, body]) => [body.kinds, body.expectedAgentRevision])).toEqual([
    [kind, 0],
    [kind, 0],
    [kind, 2],
    [kind, 2],
  ]);
});

it("ストック送信で 409 を受けたら配信を待たずにストックの見出しと会話の状態に新しい接続先を出す", async () => {
  const { data, workspace, menu, readCurrent, send } = await openStockDestination("全部送る");
  data.conversation = {
    ...data.conversation,
    agent: "claude",
    apiProvider: "ollama-cloud",
    agentRevision: 2,
  };
  readCurrent();
  await act(async () => {
    await expect(menu().open!()).rejects.toEqual(
      new Error(staleAgentMessage + " 現在の送り先は Claude Code (Ollama Cloud) です。"),
    );
  });
  expect(screen.getByText("送る (送り先: 決済 / Claude Code (Ollama Cloud))")).toBeVisible();
  expect(workspace.statusLine.snapshot()?.conversation).toEqual(data.conversation);
  expect(send).toHaveBeenCalledTimes(1);
});

it("?thread= の URL でスレッドを右に開くと、スレッドの記録の問い合わせは 1 回だけになる", async () => {
  const threadSnapshot: Snapshot = {
    ...structuredClone(snapshot),
    conversation: {
      ...snapshot.conversation,
      id: "t",
      title: "質問",
      kind: "thread",
      parentConversationId: "c",
      lastSeq: 1,
    },
  };
  const event = (text: string) => ({
    seq: 1,
    createdAt: 1,
    type: "assistant_text",
    payload: { text, parent_tool_use_id: null },
  });
  const threadEvents: string[] = [];
  let mainRequested = false;
  let releaseMain = () => {};
  const mainReady = new Promise<void>((resolve) => {
    releaseMain = resolve;
  });
  const api = createConversationApi(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "/api/conversations/t/events?before=2&limit=2000") {
      threadEvents.push(url);
      return Response.json({ events: [event("スレッドの回答")], lastSeq: 1, hasMore: false });
    }
    if (url.includes("/api/conversations/t/events")) {
      threadEvents.push(url);
      return Response.json({ events: [event("スレッドの回答")], lastSeq: 1, hasMore: false });
    }
    if (url.includes("/api/conversations/c/events")) {
      return Response.json({ events: [event("本体の回答")], lastSeq: 1, hasMore: false });
    }
    if (url.endsWith("/api/conversations/t")) return Response.json(threadSnapshot);
    if (url.endsWith("/api/conversations/c/stock")) return Response.json({ items: [] });
    if (url.endsWith("/api/conversations/c/threads")) return Response.json({ threads: [] });
    if (url.endsWith("/api/conversations/c")) {
      mainRequested = true;
      await mainReady;
      return Response.json(snapshot);
    }
    throw new Error("Unexpected " + url);
  });
  window.history.replaceState({}, "", "/conversations/c?thread=t");
  const navigation = createNavigation(parseRoute("/conversations/c?thread=t"), () => {});
  const browser = createBrowserController(window, navigation.open);
  const controller = browser.controller;
  const realtime = socket();
  const workspace = createConversationWorkspace(
    api,
    controller,
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    () => realtime,
    { stock: stockApi },
  );
  stops.push(workspace.start());
  realtime.onopen?.();
  render(
    <SWRConfig value={{ provider: () => new Map(), revalidateOnFocus: false }}>
      <App
        controller={controller}
        navigation={navigation}
        loadScreen={workspace.loadScreen}
        renderRight={workspace.renderRight}
        connection={workspace.connection}
      />
    </SWRConfig>,
  );
  try {
    await waitFor(() => expect(mainRequested).toBe(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(threadEvents).toEqual([]);
    releaseMain();
    await waitFor(() =>
      expect(controller.windowLines("right").map((line) => line.text)).toContain("スレッドの回答"),
    );
    expect(threadEvents).toEqual(["/api/conversations/t/events?before=2&limit=2000"]);
  } finally {
    cleanup();
    browser.dispose();
  }
});

it("右のスレッドを開いた直後は、表示の先頭が 0 のスクロールで古い記録を読まず、上へスクロールすると読む", async () => {
  const lineHeight = 24;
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
  const threadSnapshot: Snapshot = {
    ...structuredClone(snapshot),
    conversation: {
      ...snapshot.conversation,
      id: "t",
      title: "質問",
      kind: "thread",
      parentConversationId: "c",
      lastSeq: 6,
      lastReadSeq: 6,
    },
  };
  const allEvents = Array.from({ length: 6 }, (_, index) => ({
    seq: index + 1,
    createdAt: index + 1,
    type: "assistant_text",
    payload: { text: `発言${index + 1}`, parent_tool_use_id: null },
  }));
  const threadEvents: string[] = [];
  const api = createConversationApi(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/conversations/t/events")) {
      threadEvents.push(url);
      const match = /[?&]before=(\d+)/.exec(url);
      const before = match ? Number(match[1]) : 7;
      const older = allEvents.filter((entry) => entry.seq < before);
      const page = older.slice(-2);
      return Response.json({ events: page, lastSeq: 6, hasMore: older.length > page.length });
    }
    if (url.includes("/api/conversations/c/events")) {
      return Response.json({ events: [allEvents[0]], lastSeq: 1, hasMore: false });
    }
    if (url.endsWith("/api/conversations/t")) return Response.json(threadSnapshot);
    if (url.endsWith("/api/conversations/c/stock")) return Response.json({ items: [] });
    if (url.endsWith("/api/conversations/c/threads")) return Response.json({ threads: [] });
    if (url.endsWith("/api/conversations/c")) return Response.json(snapshot);
    throw new Error("Unexpected " + url);
  });
  window.history.replaceState({}, "", "/conversations/c?thread=t");
  const navigation = createNavigation(parseRoute("/conversations/c?thread=t"), () => {});
  const browser = createBrowserController(window, navigation.open);
  const controller = browser.controller;
  const realtime = socket();
  const workspace = createConversationWorkspace(
    api,
    controller,
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    () => realtime,
    { stock: stockApi },
  );
  stops.push(workspace.start());
  realtime.onopen?.();
  render(
    <SWRConfig value={{ provider: () => new Map(), revalidateOnFocus: false }}>
      <App
        controller={controller}
        navigation={navigation}
        loadScreen={workspace.loadScreen}
        renderRight={workspace.renderRight}
        connection={workspace.connection}
      />
    </SWRConfig>,
  );
  try {
    await waitFor(() =>
      expect(controller.windowLines("right").map((line) => line.text)).toContain("発言6"),
    );
    const region = await screen.findByRole("region", { name: "スレッド: 質問" });
    const view = EditorView.findFromDOM(region.querySelector<HTMLElement>(".cm-editor")!)!;
    const scroll = (value: number, user = true) => {
      view.scrollDOM.scrollTop = value;
      if (user) fireEvent.wheel(view.scrollDOM, { deltaY: -1 });
      act(() => {
        view.scrollDOM.dispatchEvent(new Event("scroll"));
      });
    };

    scroll(0, false);
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    });
    expect(threadEvents).toEqual(["/api/conversations/t/events?before=7&limit=2000"]);

    scroll(lineHeight);
    scroll(0);
    await waitFor(() =>
      expect(threadEvents).toEqual([
        "/api/conversations/t/events?before=7&limit=2000",
        "/api/conversations/t/events?before=5&limit=2000",
      ]),
    );
  } finally {
    at.mockRestore();
    height.mockRestore();
    cleanup();
    browser.dispose();
  }
});
