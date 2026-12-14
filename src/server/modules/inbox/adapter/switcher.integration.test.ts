import { eq } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";
import { projects, questions, settings, workspaces, worktrees } from "../../../../shared/db/schema";
import { switcherResponseSchema, type SwitcherResponse } from "../../../../shared/inbox/schema";
import { inboxFixture } from "../test-support";

const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);

describe("切り替えの窓の候補の HTTP API と SQLite", () => {
  const f = inboxFixture();
  const read = async () =>
    switcherResponseSchema.parse(await (await f.request("/api/switcher")).json());

  it("（US-090）閉じた会話と、完了・取り下げの issue は候補に出ない。登録を解除したプロジェクトのものも出ない", async () => {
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
    f.conversation("closed", { closedAt: 30 });
    f.conversation("thread", { kind: "thread", parentConversationId: "open" });
    f.issue("todo", 1);
    f.issue("draft", 2, { state: "draft" });
    f.issue("done", 3, { state: "done", closedAt: 40 });
    f.issue("withdrawn", 4, { state: "withdrawn", closedAt: 40 });
    f.conversation("impl", { kind: "impl", issueId: "todo" });
    f.conversation("gone-chat", { projectId: "gone", cwd: "/gone" });
    f.issue("gone-issue", 1, { projectId: "gone" });

    const body = await read();

    expect({
      workspaces: ids(body.workspaces),
      projects: ids(body.projects),
      conversations: ids(body.conversations),
      issues: ids(body.issues),
    }).toEqual({
      workspaces: ["w", "w2", "w3"],
      projects: ["p", "q"],
      conversations: ["open"],
      issues: ["todo", "draft"],
    });
  });

  it("全体の自動フローを一時停止すると、すべてのプロジェクトを停止中として返し、開始を待つ issue の状況を一時停止にする", async () => {
    f.db.insert(settings).values({ key: "flow_paused", value: true }).run();
    f.issue("next", 1, { state: "ready" });

    const body = await read();

    expect({
      projects: body.projects.map(({ id, flowPaused }) => ({ id, flowPaused })),
      issues: body.issues,
    }).toEqual({
      projects: [
        { id: "p", flowPaused: true },
        { id: "q", flowPaused: true },
      ],
      issues: [
        {
          id: "next",
          projectId: "p",
          number: 1,
          title: "next",
          state: "ready",
          sign: "waiting",
          unread: false,
          status: "自動フローを一時停止しています",
          priority: null,
          lastActivityAt: 10,
        },
      ],
    });
  });

  it("プロジェクトの自動フローだけを一時停止すると、そのプロジェクトだけを停止中として返す", async () => {
    f.db.update(projects).set({ flowPaused: true }).where(eq(projects.id, "q")).run();

    const body = await read();

    expect(body.projects.map(({ id, flowPaused }) => ({ id, flowPaused }))).toEqual([
      { id: "p", flowPaused: false },
      { id: "q", flowPaused: true },
    ]);
  });

  it("候補に元の題名、作業場所の名前、AI、件数とその合計を付け、記号・未読・状況・経過を一覧のカードと同じに返す", async () => {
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
      provider: "codex",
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
    f.issue("review", 7, { projectId: "q", state: "design_review", priority: "high" });
    f.conversation("design", { projectId: "q", kind: "design", issueId: "review" });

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
          counts: { decision: 1, instruction: 0, working: 0 },
        },
      ],
      projects: [
        {
          id: "p",
          name: "project-p",
          workspaceId: "w",
          flowPaused: false,
          counts: { decision: 1, instruction: 0, working: 0 },
          conversationCount: 1,
          issueCount: 0,
        },
        {
          id: "q",
          name: "project-q",
          workspaceId: "w2",
          flowPaused: false,
          counts: { decision: 1, instruction: 0, working: 0 },
          conversationCount: 0,
          issueCount: 1,
        },
        {
          id: "p2",
          name: "project-p2",
          workspaceId: "w",
          flowPaused: false,
          counts: { decision: 0, instruction: 0, working: 1 },
          conversationCount: 1,
          issueCount: 0,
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
          provider: "codex",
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
          provider: "claude",
        },
      ],
      issues: [
        {
          id: "review",
          projectId: "q",
          number: 7,
          title: "review",
          state: "design_review",
          sign: "decision",
          unread: false,
          status: "設計の承認",
          priority: "high",
          lastActivityAt: 100,
        },
      ],
    } satisfies SwitcherResponse);
  });
});
