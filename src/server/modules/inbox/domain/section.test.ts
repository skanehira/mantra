import { describe, expect, it } from "vite-plus/test";
import {
  conversationSection,
  issueSection,
  refineSectionWithPullRequest,
  threadNeedsDecision,
  type ConversationFacts,
} from "./section";

const idle: ConversationFacts = {
  runState: "idle",
  stopReason: null,
  closedAt: null,
  unansweredQuestions: 0,
  developerTurn: false,
  backgroundAlive: false,
  backgroundWaiting: false,
  backgroundTasks: 0,
};
const row = (section: string, reason: string) => ({ section, reason });
describe("PR の工程で待つ行", () => {
  const instruction = row("instruction", "turn_ended") as {
    section: "instruction";
    reason: "turn_ended";
  };
  it.each(["checks_running", "review_requested", "confirming"] as const)(
    "PR の工程でいちばん遠い PR の段階が %s なら、指示待ちの行を作業中 (pr_waiting) に決め直す",
    (farthest) => {
      expect(refineSectionWithPullRequest(instruction, { stage: "pr", farthest })).toEqual({
        section: "working",
        reason: "pr_waiting",
      });
    },
  );
  it.each([
    "unreadable",
    "draft",
    "checks_failed",
    "changes_requested",
    "review_required",
    "merge_wait",
  ] as const)("PR の工程でも段階が %s なら指示待ちのまま", (farthest) => {
    expect(refineSectionWithPullRequest(instruction, { stage: "pr", farthest })).toEqual(
      instruction,
    );
  });
  it("PR の工程で merge 済みなら、行のセクションを外す", () => {
    expect(
      refineSectionWithPullRequest(instruction, { stage: "merged", farthest: "merged" }),
    ).toBeNull();
  });
  it("工程が PR でなければ指示待ちのまま", () => {
    expect(
      refineSectionWithPullRequest(instruction, { stage: "implement", farthest: null }),
    ).toEqual(instruction);
  });
  it("判断待ちの行は決め直さない", () => {
    const decision = row("decision", "question") as { section: "decision"; reason: "question" };
    expect(
      refineSectionWithPullRequest(decision, { stage: "pr", farthest: "checks_running" }),
    ).toEqual(decision);
  });
  it("理由が turn_ended か stopped_by_user でなければ決め直さない", () => {
    const working = row("working", "working") as { section: "working"; reason: "working" };
    expect(refineSectionWithPullRequest(working, { stage: "merged", farthest: null })).toEqual(
      working,
    );
  });
  it("指示待ちの理由が stopped_by_user でも、PR の工程で待つ段階なら pr_waiting に決め直す", () => {
    const stopped = row("instruction", "stopped_by_user") as {
      section: "instruction";
      reason: "stopped_by_user";
    };
    expect(
      refineSectionWithPullRequest(stopped, { stage: "pr", farthest: "checks_running" }),
    ).toEqual({ section: "working", reason: "pr_waiting" });
  });
});

describe("一覧のセクション", () => {
  it.each([
    ["working", null, 0, row("working", "working")],
    ["waiting_answer", null, 0, row("decision", "question")],
    ["waiting_permission", null, 0, row("decision", "permission")],
    ["failed", "error", 0, row("decision", "failed")],
    ["usage_limited", "usage_limit", 0, row("decision", "usage_limited")],
    ["idle", null, 1, row("decision", "question")],
    ["idle", null, 0, row("instruction", "turn_ended")],
    ["stopped", "user", 0, row("instruction", "stopped_by_user")],
    ["stopped", "restarted", 0, row("decision", "restarted")],
  ] as const)(
    "会話 %s/%s は契約のセクションと理由になる",
    (runState, stopReason, unansweredQuestions, expected) => {
      expect(
        conversationSection({ ...idle, runState, stopReason, unansweredQuestions }, false),
      ).toEqual(expected);
    },
  );
  it.each([
    {
      state: "生きている裏のタスクがある",
      facts: { backgroundAlive: true, backgroundWaiting: true, backgroundTasks: 1 },
      expected: row("working", "background_waiting"),
    },
    {
      state: "終わった裏のタスクが残る",
      facts: { backgroundTasks: 1 },
      expected: row("working", "background_finished"),
    },
    {
      state: "反応しない裏のタスクだけが残る",
      facts: { backgroundWaiting: true },
      expected: row("instruction", "turn_ended"),
    },
    {
      state: "判断待ちの質問と生きている裏のタスクがある",
      facts: {
        unansweredQuestions: 1,
        backgroundAlive: true,
        backgroundWaiting: true,
        backgroundTasks: 1,
      },
      expected: row("decision", "question"),
    },
  ])("（US-078）番を終えた開発者の会話で、$state ときの行", ({ facts, expected }) => {
    expect(conversationSection({ ...idle, ...facts }, false)).toEqual(expected);
  });
  it("（US-078）issue の行で終わった裏のタスクが残ると、最後の番が開発者の発言で始まっていても作業中に置く", () => {
    expect(
      issueSection(
        "implementing",
        null,
        { ...idle, backgroundTasks: 1, developerTurn: true },
        false,
      ),
    ).toEqual(row("working", "background_finished"));
  });
  it("閉じた会話はスレッドが判断待ちでも載せず、開いた会話はスレッドを優先する", () => {
    expect([
      conversationSection({ ...idle, closedAt: 1 }, true),
      conversationSection({ ...idle, runState: "working" }, true),
    ]).toEqual([null, row("decision", "thread")]);
  });
  it.each([
    "question",
    "failed",
    "usage_limit",
    "ci_failed",
    "merge_confirm",
    "dependency_withdrawn",
  ] as const)("停止中の理由 %s をそのまま返す", (stopReason) => {
    expect(issueSection("stopped", stopReason, idle, true)).toEqual(row("decision", stopReason));
  });
  it("設計レビューの理由はスレッドより優先する", () => {
    expect(issueSection("design_review", null, idle, true)).toEqual(
      row("decision", "design_review"),
    );
  });
  it.each(["triage", "design"] as const)("%s の担当会話も実装中と同じ判定で載る", (state) => {
    expect(issueSection(state, null, idle, false)).toEqual(row("working", "flow_waiting"));
  });
  it.each(["implementing"] as const)("%s の担当会話を判定する", (state) => {
    expect([
      issueSection(state, null, { ...idle, runState: "waiting_permission" }, false),
      ...(["waiting_answer", "failed", "usage_limited", "working"] as const).map((runState) =>
        issueSection(state, null, { ...idle, runState }, false),
      ),
      issueSection(state, null, { ...idle, runState: "stopped", stopReason: "user" }, false),
      issueSection(state, null, { ...idle, developerTurn: true, unansweredQuestions: 1 }, false),
      issueSection(state, null, idle, false),
      issueSection(state, null, { ...idle, backgroundWaiting: true }, false),
      issueSection(state, null, { ...idle, backgroundWaiting: true, developerTurn: true }, false),
      issueSection(
        state,
        null,
        { ...idle, backgroundAlive: true, backgroundWaiting: true, developerTurn: true },
        false,
      ),
      issueSection(state, null, { ...idle, runState: "stopped", stopReason: "restarted" }, false),
      issueSection(state, null, null, false),
      issueSection(state, null, idle, true),
    ]).toEqual([
      row("decision", "permission"),
      row("decision", "question"),
      row("decision", "failed"),
      row("decision", "usage_limited"),
      row("working", "working"),
      row("instruction", "stopped_by_user"),
      row("instruction", "turn_ended"),
      row("working", "flow_waiting"),
      row("working", "background_waiting"),
      row("instruction", "turn_ended"),
      row("working", "background_waiting"),
      row("working", "flow_waiting"),
      row("working", "flow_waiting"),
      row("decision", "thread"),
    ]);
  });
  it.each(["draft", "ready", "done", "withdrawn"] as const)(
    "%s は判断待ちのスレッドがある場合だけ載る",
    (state) => {
      expect([
        issueSection(state, null, idle, false),
        issueSection(state, null, idle, true),
      ]).toEqual([null, row("decision", "thread")]);
    },
  );
  it("閉じたスレッドと idle の文章の質問はスレッドの判断待ちに含めない", () => {
    expect([
      threadNeedsDecision({ ...idle, runState: "waiting_answer", closedAt: 1 }),
      threadNeedsDecision({ ...idle, unansweredQuestions: 1 }),
      threadNeedsDecision({ ...idle, runState: "stopped", stopReason: "user" }),
      ...(["waiting_answer", "waiting_permission", "failed", "usage_limited"] as const).map(
        (runState) => threadNeedsDecision({ ...idle, runState }),
      ),
      threadNeedsDecision({ ...idle, runState: "stopped", stopReason: "restarted" }),
    ]).toEqual([false, false, false, true, true, true, true, true]);
  });
});
