import { describe, expect, it } from "vite-plus/test";
import {
  conversationSection,
  refineSectionWithPullRequest,
  threadNeedsDecision,
  type ConversationFacts,
} from "./section";

const idle: ConversationFacts = {
  runState: "idle",
  stopReason: null,
  ended: false,
  unansweredQuestions: 0,
  backgroundAlive: false,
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
      expect(
        refineSectionWithPullRequest(instruction, { stage: "pr", farthest, manual: false }),
      ).toEqual({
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
    expect(
      refineSectionWithPullRequest(instruction, { stage: "pr", farthest, manual: false }),
    ).toEqual(instruction);
  });
  it("PR の工程で merge 済みなら、指示待ちのまま", () => {
    expect(
      refineSectionWithPullRequest(instruction, {
        stage: "merged",
        farthest: "merged",
        manual: false,
      }),
    ).toEqual(instruction);
  });
  it("工程が PR でなければ指示待ちのまま", () => {
    expect(
      refineSectionWithPullRequest(instruction, {
        stage: "implement",
        farthest: null,
        manual: false,
      }),
    ).toEqual(instruction);
  });
  it("判断待ちの行は決め直さない", () => {
    const decision = row("decision", "question") as { section: "decision"; reason: "question" };
    expect(
      refineSectionWithPullRequest(decision, {
        stage: "pr",
        farthest: "checks_running",
        manual: false,
      }),
    ).toEqual(decision);
  });
  it("理由が turn_ended か stopped_by_user でなければ決め直さない", () => {
    const working = row("working", "working") as { section: "working"; reason: "working" };
    expect(
      refineSectionWithPullRequest(working, { stage: "merged", farthest: null, manual: false }),
    ).toEqual(working);
  });
  it("指示待ちの理由が stopped_by_user でも、PR の工程で待つ段階なら pr_waiting に決め直す", () => {
    const stopped = row("instruction", "stopped_by_user") as {
      section: "instruction";
      reason: "stopped_by_user";
    };
    expect(
      refineSectionWithPullRequest(stopped, {
        stage: "pr",
        farthest: "checks_running",
        manual: false,
      }),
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
      facts: { backgroundAlive: true, backgroundTasks: 1 },
      expected: row("working", "background_waiting"),
    },
    {
      state: "終わった裏のタスクが残る",
      facts: { backgroundTasks: 1 },
      expected: row("working", "background_finished"),
    },
    {
      state: "反応しない裏のタスクだけが残る",
      facts: {},
      expected: row("instruction", "turn_ended"),
    },
    {
      state: "判断待ちの質問と生きている裏のタスクがある",
      facts: {
        unansweredQuestions: 1,
        backgroundAlive: true,
        backgroundTasks: 1,
      },
      expected: row("decision", "question"),
    },
  ])("（US-078）番を終えた開発者の会話で、$state ときの行", ({ facts, expected }) => {
    expect(conversationSection({ ...idle, ...facts }, false)).toEqual(expected);
  });
  it("終了した会話はスレッドが判断待ちでも載せず、終了していない会話はスレッドを優先する", () => {
    expect([
      conversationSection({ ...idle, ended: true }, true),
      conversationSection({ ...idle, runState: "working" }, true),
    ]).toEqual([null, row("decision", "thread")]);
  });
  it("終了したスレッドと idle の文章の質問はスレッドの判断待ちに含めない", () => {
    expect([
      threadNeedsDecision({ ...idle, runState: "waiting_answer", ended: true }),
      threadNeedsDecision({ ...idle, unansweredQuestions: 1 }),
      threadNeedsDecision({ ...idle, runState: "stopped", stopReason: "user" }),
      ...(["waiting_answer", "waiting_permission", "failed", "usage_limited"] as const).map(
        (runState) => threadNeedsDecision({ ...idle, runState }),
      ),
      threadNeedsDecision({ ...idle, runState: "stopped", stopReason: "restarted" }),
    ]).toEqual([false, false, false, true, true, true, true, true]);
  });
});
