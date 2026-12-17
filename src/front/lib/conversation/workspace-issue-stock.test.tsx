import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { StockItem } from "../../../shared/stock";
import { BufferController } from "../../buffer/controller";
import { Layout } from "../../buffer/Layout";
import { lineView } from "../../items/item-window.test-support";
import { IssuePage } from "../../pages/issue/issue-page";
import { issueApi, issueView } from "../../pages/issue/issue.test-support";
import type { RealtimeSocket } from "../realtime";
import type { StockApi } from "../stock/api";
import { createConversationApi } from "./api";
import type { Event, Snapshot } from "./types";
import { createConversationWorkspace } from "./workspace";

const stops: (() => void)[] = [];
afterEach(() => {
  cleanup();
  stops.splice(0).forEach((stop) => stop());
});

const stages = { triage: "精査", impl: "実装" } as const;
type Stage = keyof typeof stages;

const snapshot = (stage: Stage): Snapshot => ({
  conversation: {
    id: stage,
    projectId: "p",
    projectName: "reservation-api",
    title: `#12 の${stages[stage]}`,
    kind: stage,
    issueId: "i",
    apiProvider: null,
    agent: "claude",
    parentConversationId: null,
    cwd: "/reservation-api",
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
});
const said = (stage: Stage): Event => ({
  seq: 1,
  createdAt: 1,
  type: "assistant_text",
  payload: { text: `${stages[stage]}で判断を求める文`, parent_tool_use_id: null },
});

function socket(): RealtimeSocket {
  return { onopen: null, onclose: null, onmessage: null, onerror: null, send() {}, close() {} };
}

async function openIssue(items: StockItem[] = []) {
  const navigate = vi.fn<(url: string) => void>();
  const controller = new BufferController({ url: "/issues/i", navigate });
  const api = createConversationApi(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const stage: Stage = url.includes("/conversations/triage") ? "triage" : "impl";
    return Response.json(
      url.includes("/events")
        ? { events: [said(stage)], lastSeq: 1, hasMore: false }
        : snapshot(stage),
    );
  });
  const add = vi.fn<StockApi["add"]>(async (id, input): Promise<StockItem> => ({
    ...input,
    images: input.images ?? [],
    id: `${id}-stock`,
    conversationId: id,
    stale: false,
    state: "stocked",
    sentAt: null,
    sentSeq: null,
    thread: null,
    githubCommentUrl: null,
  }));
  const send = vi.fn<StockApi["send"]>(async () => ({
    instructions: { count: 1, delivery: null },
    questions: [],
  }));
  const stockApi = {
    list: async () => items,
    threads: async () => [],
    add,
    edit: async () => {
      throw new Error("使いません");
    },
    cancel: async () => {
      throw new Error("使いません");
    },
    restore: async () => {
      throw new Error("使いません");
    },
    send,
    propose: async () => null,
    close: async () => {
      throw new Error("使いません");
    },
    finish: async () => {
      throw new Error("使いません");
    },
  } satisfies StockApi;
  const workspace = createConversationWorkspace(
    api,
    controller,
    { clientId: "tab", id: () => "request", now: () => 0, schedule: () => () => {} },
    () => socket(),
    { stock: stockApi },
  );
  stops.push(workspace.start());
  const issue = issueView({
    state: "implementing",
    conversations: [
      { id: "triage", kind: "triage", runState: "idle" },
      { id: "impl", kind: "impl", runState: "idle" },
    ],
  });
  const view = render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <Layout
        controller={controller}
        main={
          <IssuePage
            initial={issue}
            projectName="reservation-api"
            api={issueApi(issue)}
            controller={controller}
            subscribe={() => () => {}}
            subscribeConversation={workspace.subscribeIssueConversation}
            loadConversation={workspace.loadConversation}
            stopConversation={async () => {}}
            positionKey="/issues/i"
            openAtTail={false}
            refreshListings={() => {}}
          />
        }
        renderRight={workspace.renderRight}
      />
    </SWRConfig>,
  );
  const editor = () => lineView(view.container);
  const pressOn = async (text: string, ...keys: string[]) => {
    const lineOf = () =>
      controller.windowLines("main").findIndex((entry) => entry.text.trimEnd() === text);
    await waitFor(() => expect(lineOf()).not.toBe(-1));
    const line = lineOf();
    await act(async () => {
      controller.place("main", line, 0);
      editor().focus();
      for (const key of keys) fireEvent.keyDown(editor().contentDOM, { key });
    });
  };
  const stockOn = async (text: string, keys: [string, string], label: string, body: string) => {
    await pressOn(text, ...keys);
    await screen.findByRole("textbox", { name: label });
    await act(async () => {
      controller.setPromptDraft(body);
      await controller.submitPrompt(body);
    });
  };
  return { controller, add, send, pressOn, stockOn, navigate };
}

const quoteOf = (stage: Stage) => ({
  kind: "conversation",
  mode: "line",
  text: `${stages[stage]}で判断を求める文`,
  start: { seq: 1, line: 0, col: 0 },
  end: { seq: 1, line: 0, col: `${stages[stage]}で判断を求める文`.length },
});

it("issue の画面で実装の会話の本文に Space c で書いた指示は、実装の会話のストックに入り、送ると実装の会話に宛てて送る", async () => {
  const f = await openIssue();

  await f.stockOn("実装で判断を求める文", [" ", "c"], "指示", "在庫の確保を先にしてください");
  await act(async () => f.controller.run("stock.send.instructions"));

  expect({
    notice: f.controller.snapshot().notice,
    added: f.add.mock.calls,
    sent: f.send.mock.calls,
  }).toEqual({
    notice: null,
    added: [
      [
        "impl",
        { kind: "instruction", text: "在庫の確保を先にしてください", quote: quoteOf("impl") },
      ],
    ],
    sent: [["impl", { kinds: "instructions", clientRequestId: "request" }]],
  });
});

it("issue の画面で会話のメニューの行から精査の会話へ切り替えて Space q で書いた質問は、精査の会話のストックに入る", async () => {
  const f = await openIssue();
  await screen.findByText("実装で判断を求める文", { exact: true });

  await f.pressOn("1  精査の会話", "Enter");
  await f.stockOn("精査で判断を求める文", [" ", "q"], "質問", "なぜ精査で止めたのですか");

  expect({ notice: f.controller.snapshot().notice, added: f.add.mock.calls }).toEqual({
    notice: null,
    added: [
      ["triage", { kind: "question", text: "なぜ精査で止めたのですか", quote: quoteOf("triage") }],
    ],
  });
});

it("issue の画面でストックの一覧の設計の差分の引用で Enter を押すと、開いた行に色を付ける印を付けて設計の表示を開く", async () => {
  const item: StockItem = {
    id: "design-stock",
    conversationId: "impl",
    images: [],
    kind: "instruction",
    text: "確保の時点を直して",
    quote: {
      kind: "design_diff",
      mode: "line",
      text: "予約時に確保する",
      path: "docs/stock.md",
      start: { line: 8, col: 0 },
      end: { line: 8, col: 8 },
    },
    state: "stocked",
    stale: false,
    sentAt: null,
    sentSeq: null,
    thread: null,
    githubCommentUrl: null,
  };
  const f = await openIssue([item]);
  await screen.findByText("実装で判断を求める文", { exact: true });
  await act(async () => f.controller.run("stock.list"));
  await waitFor(() =>
    expect(f.controller.windowLines("right").some((line) => line.id === "design-stock")).toBe(true),
  );

  await act(async () => {
    f.controller.focus("right");
    f.controller.place(
      "right",
      f.controller.windowLines("right").findIndex((line) => line.id === "design-stock"),
      0,
    );
    f.controller.open();
  });

  expect(f.navigate.mock.calls.map(([url]) => url)).toEqual([
    "/issues/i/design?path=docs%2Fstock.md&line=8&col=0&quote=%E4%BA%88%E7%B4%84%E6%99%82%E3%81%AB%E7%A2%BA%E4%BF%9D%E3%81%99%E3%82%8B&flash=1",
  ]);
});
