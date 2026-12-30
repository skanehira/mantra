import { err } from "neverthrow";
import { expect, it } from "vite-plus/test";
import type { BackgroundWait } from "../../../../shared/activity/background-wait";
import type { InboxConversation, InboxDependencies, InboxProject } from "../domain/ports";
import { projectRelations } from "../domain/project-relations";
import { expectedRow } from "../test-support";
import { refreshRow } from "./refresh-row";

const deps: InboxDependencies = {
  repository: {
    load: () => err({ code: "internal", message: "使わない" }),
    loadSwitcher: () => err({ code: "internal", message: "使わない" }),
    loadDoneWork: () => err({ code: "internal", message: "使わない" }),
  },
  resetTime: () => "",
};

function implementing(backgroundWait: BackgroundWait | null): InboxProject {
  const conversation: InboxConversation = {
    id: "c",
    projectId: "p",
    kind: "chat",
    parentConversationId: null,
    title: null,
    cwd: "/work",
    runState: "idle",
    stopReason: null,
    resetsAt: null,
    lastSeq: 6,
    lastReadSeq: 3,
    lastActivityAt: 100,
    closedAt: null,
    stage: "implement",
    stageChangedAt: 10,
    stageManual: false,
    pullRequests: [],
    workTime: null,
    backgroundWait,
    backgroundTasks: 0,
    events: [
      {
        seq: 1,
        type: "user_message",
        payload: { origin: "flow", text: "実装して" },
        createdAt: 10,
      },
      { seq: 3, type: "turn_end", payload: { subtype: "success" }, createdAt: 30 },
      { seq: 5, type: "subagent_started", payload: { task_id: "a1" }, createdAt: 40 },
      { seq: 6, type: "background_tasks", payload: { tasks: [] }, createdAt: 50 },
    ],
    questions: [],
  };
  return { id: "p", name: "project-p", closedChatCount: 0, conversations: [conversation] };
}

const task = (alive: boolean) => ({
  kind: "subagent" as const,
  alive,
  started_at: 10,
  last_activity_at: 20,
});

it("（US-078）生きている裏の作業を待つ会話は、作業中に内訳と工程を添えて出る", () => {
  const tasks = [task(true), task(true), task(false)];
  const status = "裏の作業を待っています: サブエージェント 2 体";
  {
    const project = implementing({ tasks });
    const row = refreshRow(projectRelations(project), project.conversations[0]!, deps);
    expect(row).toEqual(
      expectedRow({
        key: "conversation:c",
        id: "c",
        project: { id: "p", name: "project-p" },
        title: "(題名なし)",
        section: "working",
        reason: "background_waiting",
        status,
        lastActivityAt: 100,
        activity: {
          stage: "implement",
          stageLabel: "実装",
          lastAction: "応答を作成中",
          lastActionAt: null,
        },
      }),
    );
  }
});

it("番の終わりのあとに足されたタスクの集合の記録は、会話の行を未読にしない", () => {
  const project = implementing(null);
  const chat = project.conversations[0]!;
  const row = refreshRow(projectRelations(project), chat, deps);
  expect(row).toEqual(expectedRow({ title: "(題名なし)" }));
});
