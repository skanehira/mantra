import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, expect, it } from "vite-plus/test";
import type { Quote, StockItem, Thread } from "../../../shared/stock";
import { App } from "../../App";
import { BufferController } from "../../buffer/controller";
import { PositionStore } from "../../buffer/position-store";
import { cursorText, itemTexts, itemWindow } from "../../items/item-window.test-support";
import { createNavigation } from "../../shell/navigation";
import type { RealtimeSocket } from "../realtime";
import { createRecapApi } from "../recap/api";
import type { StockApi } from "../stock/api";
import { createConversationApi } from "./api";
import type { Event, Snapshot } from "./types";
import { createConversationWorkspace } from "./workspace";

function tabStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

const stops: (() => void)[] = [];
afterEach(() => {
  cleanup();
  stops.splice(0).forEach((stop) => stop());
});

const said = (seq: number, text: string): Event => ({
  seq,
  createdAt: seq,
  type: "assistant_text",
  payload: { text, parent_tool_use_id: null },
});
const records: Record<string, Event[]> = {
  c: [said(1, "調べました")],
  t1: [said(1, "前提の答え")],
};
const conversation = (id: string, title: string, parent: string | null): Snapshot => ({
  conversation: {
    id,
    projectId: "p",
    projectName: "p",
    title,
    kind: parent ? "thread" : "chat",
    apiProvider: null,
    agent: "claude",
    parentConversationId: parent,
    cwd: "/p",
    worktree: null,
    runState: "idle",
    stopReason: null,
    resetsAt: null,
    lastSeq: records[id].length,
    lastReadSeq: records[id].length,
    lastPosition: null,
    closedAt: null,
  },
  draft: null,
  queue: [],
  pendingAnswers: null,
  pendingPermission: null,
  backgroundWait: null,
});
const snapshots: Record<string, Snapshot> = {
  c: conversation("c", "決済", null),
  t1: conversation("t1", "前提のスレッド", "c"),
};
const api = createConversationApi(async (input) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const [, id, events] = /\/conversations\/([^/?]+)(\/events)?/.exec(url) ?? [];
  if (!id || !snapshots[id])
    return Response.json({ error: { code: "not_found", message: "ありません" } }, { status: 404 });
  return Response.json(
    events
      ? { events: records[id], hasMore: false, lastSeq: records[id].length }
      : structuredClone(snapshots[id]),
  );
});
const quote = (text: string): Quote => ({ kind: "terminal", mode: "line", text });
const item = (id: string, kind: StockItem["kind"], text: string): StockItem => ({
  id,
  conversationId: "c",
  images: [],
  kind,
  text,
  quote: quote(`${text}の箇所`),
  state: "stocked",
  stale: false,
  sentAt: null,
  sentSeq: null,
  thread: null,
});
const thread = (id: string, title: string, closedAt: number | null): Thread => ({
  id,
  title,
  stockId: `stock-${id}`,
  quote: quote(`${title}の箇所`),
  runState: "working",
  closedAt,
  lastActivityAt: null,
  latestAnswer: null,
  unread: false,
});
const stockApi = {
  list: async () => [item("s1", "question", "期限は?"), item("s2", "instruction", "直して")],
  threads: async () => [thread("t1", "前提のスレッド", null), thread("t2", "別の問い", 1)],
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
async function openConversation(path: string, body: string) {
  const navigation = createNavigation({ kind: "home" }, () => {});
  const controller = new BufferController({ navigate: navigation.navigate });
  const realtime = socket();
  const workspace = createConversationWorkspace(
    api,
    controller,
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    () => realtime,
    {
      stock: stockApi,
      recap: {
        api: {
          ...createRecapApi(async () => new Response(null, { status: 404 })),
          read: async () => {},
        },
        storage: tabStorage(),
      },
    },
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
  await act(async () => controller.navigate(path));
  await waitFor(() =>
    expect(controller.windowLines("main").map((line) => line.text)).toContain(body),
  );
  return controller;
}
async function pressOnActive(key: string) {
  await act(async () => {
    fireEvent.keyDown(document.activeElement!, { key });
  });
}

it("thread.list で右にスレッドの一覧が開き、続けて j で一覧の行を移れる", async () => {
  const controller = await openConversation("/conversations/c", "調べました");

  await act(() => controller.run("thread.list", controller.context()));
  const window = await waitFor(() => {
    const found = itemWindow("スレッド: 決済");
    expect(itemTexts(found)).toEqual([
      "進行中 1",
      "作業中 前提のスレッド 前提のスレッドの箇所 回答はまだありません",
      "終了 1",
      "✓ 別の問い 0秒前",
    ]);
    return found;
  });
  const before = cursorText(window);
  await pressOnActive("j");

  expect({ right: controller.right.current, before, after: cursorText(window) }).toEqual({
    right: { view: "stock-thread-list", target: "c" },
    before: "作業中 前提のスレッド 前提のスレッドの箇所 回答はまだありません",
    after: "✓ 別の問い 0秒前",
  });
});

it("スレッドの会話を主のウィンドウに開いてストックを開こうとすると、会話を開くよう知らせ、右はタイムラインのまま残る", async () => {
  const controller = await openConversation("/conversations/t1", "前提の答え");
  act(() => controller.openRight({ view: "timeline", target: "t1" }, { focus: false }));

  await act(() => controller.run("stock.list", controller.context("main")));

  expect({
    notice: controller.snapshot().notice?.message,
    right: controller.right.current,
  }).toEqual({ notice: "会話を開いてから使えます", right: { view: "timeline", target: "t1" } });
});

it("背景の分割ウィンドウの画面を読み込んでも、操作中の分割ウィンドウのストックの送り先とリカップの記憶を変えない", async () => {
  const positions = new PositionStore();
  positions.setWindowLayout({
    layout: {
      kind: "split",
      direction: "horizontal",
      children: [
        { kind: "leaf", id: "w1" },
        { kind: "leaf", id: "w2" },
      ],
    },
    focused: "w1",
    splits: [
      { id: "w1", url: "/conversations/c", active: "main" },
      { id: "w2", url: "/", active: "main" },
    ],
  });
  const controller = new BufferController({ url: "/conversations/c", positions });
  const realtime = socket();
  const storage = tabStorage();
  const workspace = createConversationWorkspace(
    api,
    controller,
    { clientId: "tab", id: () => "id", now: () => 0, schedule: () => () => {} },
    () => realtime,
    {
      stock: stockApi,
      recap: {
        api: {
          ...createRecapApi(async () => new Response(null, { status: 404 })),
          read: async () => {},
        },
        storage,
      },
    },
  );
  stops.push(workspace.start());
  realtime.onopen?.();
  await workspace.loadScreen({ kind: "conversation", id: "c" }, "w1");
  const remembered = storage.getItem("mantra:recap:c");
  const background = await workspace.loadScreen({ kind: "home" }, "w2");
  await act(async () => controller.run("stock.list", controller.context("main")));
  expect({
    background: background.kind,
    recap: storage.getItem("mantra:recap:c"),
    stock: controller.right.current,
  }).toEqual({
    background: "ready",
    recap: remembered,
    stock: { view: "stock-list", target: "c" },
  });
});
