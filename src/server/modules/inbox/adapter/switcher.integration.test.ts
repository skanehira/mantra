import { describe, expect, it } from "vite-plus/test";
import {
  conversationPullRequests,
  projects,
  questions,
  scheduledTaskInvolvements,
  scheduledTasks,
  workspaces,
  worktrees,
} from "../../../../shared/db/schema";
import { switcherResponseSchema, type SwitcherResponse } from "../../../../shared/inbox/schema";
import { inboxFixture } from "../test-support";

const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);

describe("切り替えの窓の候補の HTTP API と SQLite", () => {
  const f = inboxFixture();
  const read = async () =>
    switcherResponseSchema.parse(await (await f.request("/api/switcher")).json());

  it("（US-090）終了した会話は候補に出ず、マージ承認の工程で承認を待つ会話は候補に出る", async () => {
    f.conversation("done", { stage: "done", stageChangedAt: 30, runState: "idle" });
    f.conversation("design-done", {
      stage: "design_completed",
      stageChangedAt: 30,
      runState: "idle",
    });
    f.conversation("merge", { stage: "merge_approval", stageChangedAt: 30, runState: "idle" });
    f.conversation("pr-wait", { stage: "implement", stageChangedAt: 30, runState: "idle" });
    f.db
      .insert(conversationPullRequests)
      .values({
        conversationId: "pr-wait",
        url: "https://github.com/o/r/pull/12",
        source: "reported",
        number: 12,
        state: "open",
        checks: "running",
        createdAt: 200,
      })
      .run();
    f.conversation("done-working", { stage: "done", stageChangedAt: 30, runState: "working" });
    f.conversation("working", { stage: "implement", stageChangedAt: 30, runState: "working" });
    const body = await read();
    expect(ids(body.conversations).sort()).toEqual(["merge", "pr-wait", "working"]);
    expect(body.conversations.find(({ id }) => id === "merge")).toEqual({
      id: "merge",
      projectId: "p",
      title: "merge",
      sign: "merge_approval",
      unread: false,
      status: "",
      lastActivityAt: 100,
      worktreeName: null,
      agent: "claude",
      scheduleTaskCount: 0,
    });
    expect(body.conversations.find(({ id }) => id === "pr-wait")).toEqual({
      id: "pr-wait",
      projectId: "p",
      title: "pr-wait",
      sign: "waiting",
      unread: false,
      status: "PR #12 · CI の実行中",
      lastActivityAt: 100,
      worktreeName: null,
      agent: "claude",
      scheduleTaskCount: 0,
    });
    expect(body.projects.find(({ id }) => id === "p")?.conversationCount).toBe(3);
  });

  it("（US-090）終了した会話と解除したプロジェクトの会話は候補に出ず、スレッドも候補にしない", async () => {
    f.db.insert(workspaces).values({ id: "w3", name: "空", createdAt: 2 }).run();
    f.db
      .insert(projects)
      .values({
        id: "gone",
        name: "gone",
        path: "/gone",
        defaultBranch: "main",
        workspaceId: "w",
        removedAt: 5,
      })
      .run();
    f.conversation("open");
    f.conversation("closed", { stage: "done", stageChangedAt: 30, stageManual: true });
    f.conversation("thread", { kind: "thread", parentConversationId: "open" });
    f.conversation("gone-chat", { projectId: "gone", cwd: "/gone" });
    const body = await read();
    expect({
      workspaces: ids(body.workspaces),
      projects: ids(body.projects),
      conversations: ids(body.conversations),
    }).toEqual({
      workspaces: ["w", "w2", "w3"],
      projects: ["p", "q"],
      conversations: ["open"],
    });
  });

  it("候補に元の題名、作業場所の名前、AI、件数とその合計を付け、記号は左のツリーの会話の行と同じで、未読・状況・経過は一覧のカードと同じに返す", async () => {
    f.db
      .insert(projects)
      .values({
        id: "p2",
        name: "project-p2",
        path: "/p2",
        defaultBranch: "main",
        workspaceId: "w",
      })
      .run();
    f.db
      .insert(worktrees)
      .values({
        id: "wt",
        projectId: "p",
        path: "/p/.worktrees/try-cache",
        branch: "try-cache",
        origin: "user",
      })
      .run();
    f.conversation("ask", {
      title: "予約 API の壁打ち",
      agent: "codex",
      cwd: "/p/.worktrees/try-cache",
      worktreeId: "wt",
      lastSeq: 3,
    });
    f.event("ask", 1, "user_message", { text: "依頼", origin: "developer" }, 10);
    f.event("ask", 2, "assistant_text", { text: "方針は?" }, 20);
    f.event("ask", 3, "turn_end", {}, 100);
    f.db
      .insert(questions)
      .values({ id: "question", conversationId: "ask", seq: 2, kind: "text", text: "方針は?" })
      .run();
    f.conversation("untitled", { projectId: "p2", cwd: "/p2", title: null, runState: "working" });

    const body = await read();

    expect(body).toEqual({
      workspaces: [
        {
          id: "w",
          name: "仕事",
          projectIds: ["p", "p2"],
          counts: { decision: 1, instruction: 0, working: 1 },
        },
        {
          id: "w2",
          name: "個人開発",
          projectIds: ["q"],
          counts: { decision: 0, instruction: 0, working: 0 },
        },
      ],
      projects: [
        {
          id: "p",
          name: "project-p",
          workspaceId: "w",
          colorIndex: 0,
          counts: { decision: 1, instruction: 0, working: 0 },
          conversationCount: 1,
        },
        {
          id: "q",
          name: "project-q",
          workspaceId: "w2",
          colorIndex: 1,
          counts: { decision: 0, instruction: 0, working: 0 },
          conversationCount: 0,
        },
        {
          id: "p2",
          name: "project-p2",
          workspaceId: "w",
          colorIndex: 2,
          counts: { decision: 0, instruction: 0, working: 1 },
          conversationCount: 1,
        },
      ],
      conversations: [
        {
          id: "ask",
          projectId: "p",
          title: "予約 API の壁打ち",
          sign: "decision",
          unread: true,
          status: "質問 1 件: 方針は?",
          lastActivityAt: 100,
          worktreeName: "try-cache",
          agent: "codex",
          scheduleTaskCount: 0,
        },
        {
          id: "untitled",
          projectId: "p2",
          title: "",
          sign: "working",
          unread: false,
          status: "",
          lastActivityAt: 100,
          worktreeName: null,
          agent: "claude",
          scheduleTaskCount: 0,
        },
      ],
    } satisfies SwitcherResponse);
  });

  it("（US-103）候補の会話に結び付いた有効な定期タスクの scheduleTaskCount を付け、一時停止と終了のタスクと結び付きの無い会話は 0 にする", async () => {
    f.conversation("target");
    f.conversation("delivered");
    f.conversation("involved");
    f.conversation("edited");
    f.conversation("none");
    f.conversation("closed", { closedAt: 30 });
    f.conversation("thread", { kind: "thread", parentConversationId: "target" });
    const seed = (id: string, values: Partial<typeof scheduledTasks.$inferInsert> = {}) =>
      f.db
        .insert(scheduledTasks)
        .values({
          id,
          title: id,
          prompt: "確認してください。",
          timing: { kind: "daily", time: "09:00" },
          targetKind: "new_once",
          status: "active",
          revision: 1,
          createdAt: 100,
          updatedAt: 100,
          ...values,
        })
        .run();
    seed("t-target", { targetConversationId: "target", nextRunAt: 1000 });
    seed("t-delivered", {
      targetKind: "new",
      targetConversationId: null,
      lastDeliveryConversationId: "delivered",
      nextRunAt: 2000,
    });
    seed("t-involved", {
      targetKind: "new",
      targetConversationId: null,
      nextRunAt: 3000,
    });
    f.db
      .insert(scheduledTaskInvolvements)
      .values({ taskId: "t-involved", conversationId: "involved" })
      .run();
    seed("t-edited", {
      targetKind: "new",
      targetConversationId: null,
      editConversationId: "edited",
      nextRunAt: 4000,
    });
    seed("t-paused", { targetConversationId: "target", status: "paused", nextRunAt: null });
    seed("t-ended", { targetConversationId: "target", status: "ended", nextRunAt: null });
    seed("t-closed", { targetConversationId: "closed", nextRunAt: 100 });
    seed("t-thread", { targetConversationId: "thread", nextRunAt: 100 });

    const body = await read();

    expect(
      Object.fromEntries(
        body.conversations.map(({ id, scheduleTaskCount }) => [id, scheduleTaskCount]),
      ),
    ).toEqual({
      delivered: 1,
      edited: 1,
      involved: 1,
      none: 0,
      target: 1,
    });
  });
});
