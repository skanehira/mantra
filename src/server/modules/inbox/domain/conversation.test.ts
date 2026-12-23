import { expect, it } from "vite-plus/test";
import type { InboxConversation } from "./ports";
import { unreadConversation } from "./conversation";

function conversation(events: InboxConversation["events"]): InboxConversation {
  return {
    id: "c",
    projectId: "p",
    kind: "chat",
    parentConversationId: null,
    title: null,
    cwd: "/p",
    runState: "idle",
    stopReason: null,
    resetsAt: null,
    lastSeq: 10,
    lastReadSeq: 1,
    lastActivityAt: null,
    closedAt: null,
    stage: null,
    stageChangedAt: null,
    stageManual: false,
    pullRequests: [],
    stageEvents: [],
    backgroundWait: null,
    backgroundTasks: 0,
    events,
    questions: [],
  };
}

it("バックグラウンドのコマンドの終わりの記録は未読に数えない", () => {
  expect(
    unreadConversation(
      conversation([
        {
          seq: 2,
          createdAt: 2,
          type: "background_command_ended",
          payload: { task_id: "c1", status: "stopped" },
        },
      ]),
    ),
  ).toBe(false);
  expect(
    unreadConversation(
      conversation([
        {
          seq: 2,
          createdAt: 2,
          type: "assistant_text",
          payload: { text: "続き", parent_tool_use_id: null },
        },
      ]),
    ),
  ).toBe(true);
});
