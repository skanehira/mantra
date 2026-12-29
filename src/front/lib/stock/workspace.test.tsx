import { act, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import type { StockItem } from "../../../shared/stock";
import { BufferController } from "../../buffer/controller";
import { Layout } from "../../buffer/Layout";
import { ConversationCompletion } from "../conversation/completion";
import { createStockApi } from "./api";
import { createStockWorkspace } from "./workspace";

const item = (conversationId: string, text: string): StockItem => ({
  id: `${conversationId}-item`,
  conversationId,
  images: [],
  kind: "instruction",
  text,
  state: "stocked",
  stale: false,
  sentAt: null,
  sentSeq: null,
  thread: null,
  quote: {
    kind: "conversation",
    mode: "line",
    text,
    start: { seq: 1, line: 0, col: 0 },
    end: { seq: 1, line: 0, col: 4 },
  },
});

test("右のウィンドウのストックの一覧は、操作中の画面に頼らず表示の対象の会話から読む", async () => {
  const controller = new BufferController({ url: "/conversations/c1" });
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    const address =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (address.endsWith("/threads")) return Response.json({ threads: [] });
    const id = address.split("/").at(-2)!;
    return Response.json({ items: [item(id, `${id} の件`)] });
  });
  const api = createStockApi(fetcher);
  const workspace = createStockWorkspace({
    api,
    controller,
    conversations: { upload: vi.fn() } as never,
    env: { clientId: "tab", id: () => "entry", now: () => 0, schedule: () => () => {} },
    completion: new ConversationCompletion({} as never, {
      now: () => 0,
      schedule: () => () => {},
    }),
    subscribe: () => () => {},
    subscribeThread: () => () => {},
    openFile: vi.fn(),
    queuedId: () => undefined,
    lookup: (id) => ({ id, title: `会話 ${id}` }),
  });
  controller.openRight({ view: "stock-list", target: "c2" }, { focus: false });
  const rendered = render(
    <Layout controller={controller} main={null} renderRight={(view) => workspace.right(view)} />,
  );
  try {
    expect(await screen.findByRole("region", { name: "ストック: 会話 c2" })).toBeVisible();
    await act(async () => {
      await workspace.session("c2").load();
    });
    await waitFor(() => expect(screen.getAllByText("c2 の件").length).toBeGreaterThan(0));
    expect(
      fetcher.mock.calls
        .map(([input]) =>
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
        )
        .filter((url) => url.endsWith("/stock")),
    ).toEqual(["/api/conversations/c2/stock"]);
  } finally {
    rendered.unmount();
  }
});

test("ストックの動作は会話を開いているときだけ使える印を持つ", () => {
  const controller = new BufferController({ url: "/conversations/c1" });
  const workspace = createStockWorkspace({
    api: createStockApi(vi.fn<typeof fetch>()),
    controller,
    conversations: { upload: vi.fn() } as never,
    env: { clientId: "tab", id: () => "entry", now: () => 0, schedule: () => () => {} },
    completion: new ConversationCompletion({} as never, {
      now: () => 0,
      schedule: () => () => {},
    }),
    subscribe: () => () => {},
    subscribeThread: () => () => {},
    openFile: vi.fn(),
    queuedId: () => undefined,
    lookup: (id) => ({ id, title: `会話 ${id}` }),
  });
  const stop = workspace.start();
  try {
    for (const name of [
      "stock.list",
      "thread.list",
      "stock.send.all",
      "stock.send.questions",
      "stock.send.instructions",
    ]) {
      expect(controller.actions.describe(name)?.requiresConversation).toBe(true);
    }
  } finally {
    stop();
  }
});
