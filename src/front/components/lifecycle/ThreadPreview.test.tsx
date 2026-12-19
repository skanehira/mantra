import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { BufferControllerContext, type BufferController } from "../../buffer/controller";
import { DiagramRenderer } from "../MarkdownBody";
import type { ConversationApi } from "../../lib/conversation/types";
import { ThreadPreview } from "./ThreadPreview";

afterEach(() => cleanup());

it("スレッドのプレビューで Mermaid の図を開くと、画像ではなく図のモーダルとして開く", async () => {
  const openImageModal = vi.fn();
  const api = {
    get: vi.fn(async () => ({
      conversation: {
        id: "t1",
        kind: "thread",
        parentConversationId: "c1",
        title: "質問",
        cwd: "/workspace",
      },
    })),
    events: vi.fn(async () => ({
      events: [
        {
          seq: 1,
          createdAt: 1,
          type: "assistant_text",
          payload: { text: "```mermaid\ngraph TD\nA-->B\n```", parent_tool_use_id: null },
        },
      ],
      lastSeq: 1,
      hasMore: false,
    })),
  } as unknown as ConversationApi;
  const snapshot = { active: null };
  const controller = {
    openImageModal,
    busy: () => false,
    subscribe: () => () => {},
    snapshot: () => snapshot,
    update: vi.fn(),
    windowChanged: vi.fn(),
    onInputReset: () => () => {},
    options: { url: "/conversations/c1" },
    positions: { setPosition: vi.fn(), setActive: vi.fn() },
    registerWindow: () => () => {},
  } as unknown as BufferController;
  const draw = async () => '<svg viewBox="0 0 100 50"><text>A</text></svg>';
  const { container } = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <BufferControllerContext.Provider value={controller}>
        <DiagramRenderer value={draw}>
          <ThreadPreview
            api={api}
            id="t1"
            parentId="c1"
            subscribe={() => () => {}}
            showConversation={() => () => {}}
          />
        </DiagramRenderer>
      </BufferControllerContext.Provider>
    </SWRConfig>,
  );
  await waitFor(() => expect(container.querySelector(".md-mermaid-button")).not.toBeNull());
  await act(async () => {
    fireEvent.doubleClick(container.querySelector(".md-mermaid-button")!);
  });
  expect(openImageModal).toHaveBeenCalledTimes(1);
  expect(openImageModal.mock.calls[0]?.[2]).toBe("diagram");
});
