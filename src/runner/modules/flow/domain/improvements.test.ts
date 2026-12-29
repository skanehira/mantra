import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vite-plus/test";
import { diffPaths } from "../../../../shared/improvements/diff-hash";
import { improvementKindForLesson } from "../../../../shared/lessons/kind";
import {
  applyEdits,
  checkCommentReply,
  checkCriteriaOutcome,
  checkFailureReply,
  checkProposal,
  checkReapply,
  commentReplyPrompt,
  commentReplyResumePrompt,
  commitMessage,
  commitReasons,
  criteriaPrompt,
  editablePath,
  editableRange,
  editsPrompt,
  failureReplyPrompt,
  failureReplyResumePrompt,
  groupingPrompt,
  historyText,
  isCommitRuleMessage,
  latestDeveloperMessage,
  loosensByDiffText,
  loosensByFullChanges,
  missingJustification,
  readableRange,
  reapplyPrompt,
  strengthOf,
  validateGrouping,
  verificationFile,
  type GroupingExisting,
  type GroupingLesson,
  type ProposalContext,
} from "./improvements";

const lesson = (id: string, extra: Partial<GroupingLesson> = {}): GroupingLesson => ({
  id,
  statement: `教訓 ${id}`,
  appliesWhen: "場面",
  kind: "scope",
  ruleStatus: "absent",
  direction: "short",
  firstFailedStage: "design",
  strength: "none",
  target: "harness",
  projectId: null,
  flagged: false,
  evidence: [],
  ...extra,
});

const replyPromptContext = {
  criteria: "基準",
  target: "personal" as const,
  repositoryPath: "/repos/personal",
  branch: "mantra/improve-1",
  source: "lessons" as const,
  title: "題",
  body: "本文",
  why: "背景",
  diff: "差分",
  lessons: [],
  judgments: [],
  thread: [],
  comment: "コメント",
  quote: null,
  workspace: { path: "/work", editable: "リポジトリ全体", readable: "リポジトリ全体" },
};
const failurePromptContext = {
  criteria: "基準",
  failures: [],
  repositories: [],
  adopted: [],
  gitOutput: "",
  thread: [],
  comment: "コメント",
  workspace: { path: "/work", editable: "リポジトリ全体", readable: "リポジトリ全体" },
};

it("編集は、リポジトリの外のパスと対象のパスの外を断り、old が 1 回だけ現れるときだけ当てる", () => {
  const read = (path: string) => (path === "a.md" ? "一\n二\n" : null);
  expect(applyEdits([{ path: "../x", op: "create", content: "a" }], read, [])).toMatchObject({
    error: expect.stringContaining("リポジトリの中のパスではありません"),
  });
  expect(
    applyEdits([{ path: "a.md", op: "replace", old: "一", new: "1" }], read, ["docs"]),
  ).toMatchObject({ error: expect.stringContaining("対象のパスの外") });
  expect(
    applyEdits([{ path: "a.md", op: "replace", old: "なし", new: "x" }], read, []),
  ).toMatchObject({ error: expect.stringContaining("0 回現れます") });
  expect(
    applyEdits([{ path: "a.md", op: "replace", old: "一", new: "1" }], read, [])._unsafeUnwrap(),
  ).toEqual(new Map([["a.md", { before: "一\n二\n", after: "1\n二\n" }]]));
});

it("old が 2 回現れる編集は断り、同じファイルへの複数の編集は前の結果に当て、create と delete を当てる", () => {
  const read = (path: string) =>
    path === "README.md" ? "# 説明\n同じ\n同じ\n" : path === "agents/dev.md" ? "# 開発\n" : null;
  expect(
    applyEdits(
      [{ path: "README.md", op: "replace", old: "同じ", new: "別" }],
      read,
      [],
    )._unsafeUnwrapErr(),
  ).toBe("README.md の old は 2 回現れます。ちょうど 1 回だけ現れる文字列にしてください。");
  expect(
    applyEdits(
      [
        { path: "agents/dev.md", op: "replace", old: "# 開発\n", new: "# 開発\n- 足す\n" },
        { path: "agents/dev.md", op: "replace", old: "- 足す\n", new: "- 足した\n" },
        { path: "docs/new.md", op: "create", content: "新しい\n" },
      ],
      read,
      [],
    )._unsafeUnwrap(),
  ).toEqual(
    new Map([
      ["agents/dev.md", { before: "# 開発\n", after: "# 開発\n- 足した\n" }],
      ["docs/new.md", { before: null, after: "新しい\n" }],
    ]),
  );
  expect(
    applyEdits(
      [
        { path: "docs/once.md", op: "create", content: "一時\n" },
        { path: "docs/once.md", op: "delete" },
      ],
      read,
      [],
    )._unsafeUnwrap(),
  ).toEqual(new Map([["docs/once.md", { before: null, after: null }]]));
});

it("組分けの出力は、対象の教訓をちょうど 1 回ずつ attach・create・skip に入れているときだけ通す", () => {
  const lessons = [lesson("a"), lesson("b")];
  const existing: GroupingExisting[] = [];
  expect(validateGrouping('[{"op":"create","lessons":["a"]}]', lessons, existing)).toMatchObject({
    error: expect.stringContaining("すべての教訓"),
  });
  expect(
    validateGrouping(
      '[{"op":"create","lessons":["a","a"]},{"op":"create","lessons":["b"]}]',
      lessons,
      existing,
    ),
  ).toMatchObject({ error: expect.stringContaining("重複") });
  expect(
    validateGrouping(
      '[{"op":"create","lessons":["a"]},{"op":"create","lessons":["b"]}]',
      lessons,
      existing,
    )._unsafeUnwrap(),
  ).toHaveLength(2);
});

it("足せる既存の案への attach は直す先が同じときだけ通し、足せない案の教訓は duplicate で指せる", () => {
  const lessons = [lesson("a"), lesson("b"), lesson("c"), lesson("p", { flagged: true })];
  const existing: GroupingExisting[] = [
    {
      id: "imp1",
      title: "案",
      body: "",
      target: "harness",
      projectId: null,
      lessons: [{ id: "old", statement: "既存" }],
      files: ["a.md"],
      attachable: true,
    },
    {
      id: "imp2",
      title: "返信中の案",
      body: "",
      target: "harness",
      projectId: null,
      lessons: [{ id: "busy", statement: "返信中" }],
      files: ["b.md"],
      attachable: false,
    },
  ];
  expect(
    validateGrouping(
      '[{"op":"attach","lessons":["a"],"improvement":"imp2"},{"op":"create","lessons":["b"]},{"op":"create","lessons":["c"]},{"op":"skip","lesson":"p","skip":"duplicate","duplicateOf":"busy","path":null,"reason":"同じ"}]',
      lessons,
      existing,
    ),
  ).toMatchObject({ error: expect.stringContaining("足せる既存") });
  expect(
    validateGrouping(
      '[{"op":"attach","lessons":["a"],"improvement":"imp1"},{"op":"create","lessons":["b"]},{"op":"create","lessons":["c"]},{"op":"skip","lesson":"p","skip":"duplicate","duplicateOf":"busy","path":null,"reason":"同じ"}]',
      lessons,
      existing,
    )._unsafeUnwrap(),
  ).toHaveLength(4);
  expect(
    validateGrouping(
      '[{"op":"create","lessons":["a"]},{"op":"create","lessons":["b"]},{"op":"skip","lesson":"c","skip":"project_specific","duplicateOf":null,"path":null,"reason":"事情"},{"op":"skip","lesson":"p","skip":"duplicate","duplicateOf":"busy","path":null,"reason":"同じ"}]',
      lessons,
      existing,
    )._unsafeUnwrap(),
  ).toHaveLength(4);
  expect(
    validateGrouping(
      '[{"op":"create","lessons":["a"]},{"op":"create","lessons":["b"]},{"op":"skip","lesson":"c","skip":"duplicate","duplicateOf":"old","path":null,"reason":"同じ"},{"op":"skip","lesson":"p","skip":"duplicate","duplicateOf":"busy","path":null,"reason":"同じ"}]',
      lessons,
      existing,
    ),
  ).toMatchObject({ error: expect.stringContaining("足せない既存") });
  expect(
    validateGrouping(
      '[{"op":"skip","lesson":"p","skip":"project_specific","duplicateOf":null,"path":null,"reason":"事情"}]',
      [lesson("p", { flagged: true })],
      existing,
    ),
  ).toMatchObject({ error: expect.stringContaining("project_specific") });
});

it("組分けの skip に rule_exists を返すと、duplicate か project_specific だけですと断る", () => {
  expect(
    validateGrouping(
      '[{"op":"skip","lesson":"a","skip":"rule_exists","duplicateOf":null,"path":null,"reason":"既にある"}]',
      [lesson("a")],
      [],
    )._unsafeUnwrapErr(),
  ).toBe("組分けの skip は duplicate か project_specific だけです。");
});

it("改善案を作る差分の検査は、検証を緩める変更を見つけると根拠を求め、2 回目は印だけ付けて根拠を補う", () => {
  const context = {
    target: "harness" as const,
    paths: [],
    read: (path: string) => (path === "harness/agents/review-impl.md" ? "残す\n消す\n" : null),
  };
  const text = JSON.stringify({
    title: "題",
    body: "本文",
    commitType: "docs",
    changeType: "behavioral",
    loosensVerification: false,
    justification: null,
    edits: [{ path: "harness/agents/review-impl.md", op: "replace", old: "消す\n", new: "" }],
  });
  expect(checkProposal(text, 0, context)).toMatchObject({
    error: expect.stringContaining("loosensVerification を真に"),
  });
  expect(checkProposal(text, 1, context)._unsafeUnwrap()).toMatchObject({
    proposal: { loosensVerification: true, justification: missingJustification },
  });
});

it("改善案の出力の commitType か changeType が決められた値でなければ、形の合わない出力として断る", () => {
  const context = {
    target: "harness" as const,
    paths: [],
    read: () => null,
  };
  const valid = {
    title: "題",
    body: "本文",
    commitType: "docs",
    changeType: "behavioral",
    loosensVerification: false,
    justification: null,
    edits: [{ path: "harness/a.md", op: "create", content: "x" }],
  };
  expect(checkProposal(JSON.stringify({ ...valid, commitType: "wip" }), 0, context)).toMatchObject({
    error: expect.stringContaining("commitType"),
  });
  expect(
    checkProposal(JSON.stringify({ ...valid, changeType: "mixed" }), 0, context),
  ).toMatchObject({ error: expect.stringContaining("changeType") });
  expect(checkProposal(JSON.stringify(valid), 0, context)._unsafeUnwrap()).toMatchObject({
    proposal: { commitType: "docs", changeType: "behavioral" },
  });
});

it("組分けと差分の問いは、基準・教訓・既存の案を渡す", () => {
  const prompt = groupingPrompt(
    "基準",
    [lesson("a")],
    [
      {
        id: "imp1",
        title: "案",
        body: "本文",
        target: "harness",
        projectId: null,
        lessons: [],
        files: [],
        attachable: true,
      },
    ],
    { path: "/work", editable: "harness/ の下", readable: "リポジトリ全体" },
  );
  expect(prompt).toContain("基準");
  expect(prompt).toContain("教訓 a");
  expect(prompt).toContain("imp1");
  expect(prompt).toContain('"op":"attach"');
});

it("コメントの返信と当て直しと基準の見直しは、形と対象のパスを確かめ、検証を緩める変更に根拠を求める", () => {
  const context = {
    target: "harness" as const,
    source: "lessons" as const,
    paths: [] as string[],
    read: (path: string) => (path === "harness/a.md" ? "一\n" : null),
  };
  expect(
    checkCommentReply(
      JSON.stringify({
        reply: "直しました",
        edits: [{ path: "harness/a.md", op: "replace", old: "一", new: "1" }],
        title: null,
        body: null,
        loosensVerification: false,
        justification: null,
      }),
      0,
      context,
    )._unsafeUnwrap(),
  ).toMatchObject({ reply: "直しました", changes: expect.any(Map) });
  expect(
    checkReapply(
      JSON.stringify({
        comment: "当て直した",
        loosensVerification: false,
        justification: null,
        edits: [{ path: "../x", op: "create", content: "" }],
      }),
      0,
      context,
    ),
  ).toMatchObject({ error: expect.stringContaining("リポジトリの中のパスではありません") });
  expect(
    checkCriteriaOutcome(
      JSON.stringify({
        change: true,
        title: "題",
        body: "本文",
        commitType: "docs",
        changeType: "structural",
        edits: [{ path: "docs/improvement-criteria.md", op: "replace", old: "基準", new: "基準2" }],
      }),
      (path) => (path === "docs/improvement-criteria.md" ? "基準\n" : null),
    )._unsafeUnwrap(),
  ).toMatchObject({ change: true, changes: expect.any(Map) });
  expect(
    checkCriteriaOutcome(
      JSON.stringify({
        change: true,
        title: "題",
        body: "本文",
        commitType: "unknown",
        changeType: "structural",
        edits: [{ path: "docs/improvement-criteria.md", op: "replace", old: "基準", new: "基準2" }],
      }),
      (path) => (path === "docs/improvement-criteria.md" ? "基準\n" : null),
    ),
  ).toMatchObject({ error: expect.stringContaining("基準の見直しの形が合いません") });
  expect(checkCriteriaOutcome('{"change":false}', () => null)._unsafeUnwrap()).toMatchObject({
    change: false,
  });
});

it("強さは、検査・フック・スクリプトのファイルなら check、レビューの観点なら review、ほかは text とする", () => {
  expect(strengthOf(["hooks/a.ts"])).toBe("check");
  expect(strengthOf(["agents/review-impl.md"])).toBe("review");
  expect(strengthOf(["guidelines/core/a.md"])).toBe("text");
  expect(strengthOf(["harness/scripts/a.ts"])).toBe("check");
  expect(strengthOf(["harness/skills/dev-impl/scripts/a.sh"])).toBe("check");
  expect(strengthOf(["harness/agents/review-impl.md"])).toBe("review");
  expect(strengthOf(["harness/guidelines/core/a.md"])).toBe("text");
});

it("ハーネスの案は harness/ の下の原本だけを変えられ、codex-agents の生成物は変えられない", () => {
  expect(editablePath("harness", "harness/skills/dev-spec/SKILL.md", ["harness"])).toBe(true);
  expect(editablePath("harness", "harness/codex-agents/review-impl.toml", ["harness"])).toBe(false);
  expect(editablePath("harness", "docs/rule.md", ["harness"])).toBe(false);
  expect(editablePath("app", "docs/rule.md", [])).toBe(true);
  expect(editablePath("app", "harness/agents/a.md", [])).toBe(false);
  expect(
    applyEdits(
      [{ path: "docs/rule.md", op: "create", content: "x" }],
      () => null,
      [],
      "app",
    ).isOk(),
  ).toBe(true);
  expect(
    applyEdits(
      [{ path: "harness/agents/a.md", op: "create", content: "x" }],
      () => null,
      [],
      "app",
    ).isErr(),
  ).toBe(true);
  const read = (path: string) => (path === "harness/agents/a.md" ? "元\n" : null);
  expect(
    applyEdits(
      [{ path: "harness/agents/a.md", op: "replace", old: "元", new: "新" }],
      read,
      ["harness"],
      "harness",
    ).isOk(),
  ).toBe(true);
  expect(
    applyEdits(
      [{ path: "harness/codex-agents/a.toml", op: "create", content: "x" }],
      read,
      ["harness"],
      "harness",
    ).isErr(),
  ).toBe(true);
  expect(
    applyEdits(
      [{ path: "docs/a.md", op: "create", content: "x" }],
      read,
      ["harness"],
      "harness",
    ).isErr(),
  ).toBe(true);
});

it("教訓の改善の種類", () => {
  expect(improvementKindForLesson({ kind: "praised", ruleStatus: "none", appliedAt: 1 })).toBe(
    "praise",
  );
  expect(improvementKindForLesson({ kind: "scope", ruleStatus: "absent", appliedAt: 1 })).toBe(
    "strengthen",
  );
  expect(
    improvementKindForLesson({ kind: "scope", ruleStatus: "not_followed", appliedAt: null }),
  ).toBe("enforce");
});

const commitAttribution = [
  "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
  "",
  "Co-Authored-By: Claude <noreply@anthropic.com>",
].join("\n");

it.each([
  ["feat", "✨"],
  ["fix", "🐛"],
  ["docs", "📝"],
  ["style", "🎨"],
  ["refactor", "♻️"],
  ["test", "✅"],
  ["chore", "🔧"],
  ["perf", "⚡"],
] as const)(
  "コミットの subject は commitType %s に絵文字 %s と変更タイプ [BEHAVIORAL] を付ける",
  (commitType, emoji) => {
    expect(
      commitMessage({
        title: "題",
        body: "本文",
        commitType,
        changeType: "behavioral",
        background: null,
        reasons: [],
      }).split("\n")[0],
    ).toBe(`${emoji} ${commitType}: [BEHAVIORAL] 題`);
  },
);

it("コミットのメッセージは、本文に背景と直した理由と帰属・共著者を付け、教訓の ID の行を付けない", () => {
  expect(
    commitMessage({
      title: "題",
      body: "本文",
      commitType: "docs",
      changeType: "structural",
      background: "- 教訓の文\n  当てはまる場面: 場面",
      reasons: ["注意 1", "注意 2"],
    }),
  ).toBe(
    [
      "📝 docs: [STRUCTURAL] 題",
      "",
      "本文",
      "",
      "背景:",
      "- 教訓の文",
      "  当てはまる場面: 場面",
      "",
      "直した理由: 注意 1",
      "注意 2",
      "",
      commitAttribution,
    ].join("\n"),
  );
});

it("直した理由は、変更の単位のファイルの順に並べ、同じ文を 1 回だけにして、AI の返信を足す", () => {
  expect(
    commitReasons(
      [
        { path: "docs/b.md", error: "後の注意" },
        { path: "docs/a.md", error: "先の注意" },
        { path: "docs/c.md", error: "先の注意" },
        { path: "docs/d.md", error: null },
        { path: "docs/e.md", error: "  " },
      ],
      ["先の注意", "返信"],
    ),
  ).toEqual(["先の注意", "後の注意", "返信"]);
});

it("コミットの形の判定は、新しい subject と末尾の 2 行があり、Lesson: の行が無いときだけ新しい形とみなす", () => {
  const valid = commitMessage({
    title: "題",
    body: "本文",
    commitType: "docs",
    changeType: "behavioral",
    background: null,
    reasons: [],
  });
  expect(isCommitRuleMessage(valid)).toBe(true);
  expect(isCommitRuleMessage("題\n\n本文\n")).toBe(false);
  expect(isCommitRuleMessage(`📝 docs: [BEHAVIORAL] 題\n\n本文`)).toBe(false);
  expect(isCommitRuleMessage(`${valid}\nLesson: L`)).toBe(false);
});

it("履歴は新しい方から 100 件だけ入れ、超えた古いメッセージは省く", () => {
  const many = Array.from({ length: 105 }, (_, index) => ({
    author: "developer",
    body: `発言 ${index}`,
    changedDiff: false,
    failed: false,
  }));
  expect(historyText(many)).toBe(
    [
      "（古いメッセージ 5 件を省きました）",
      ...Array.from({ length: 100 }, (_, index) => `開発者: 発言 ${index + 5}`),
    ].join("\n"),
  );
});

it("履歴は合計 30,000 文字ちょうどまで入り、1 文字でも超える古いメッセージは省く", () => {
  const exact = historyText([
    { author: "developer", body: "b".repeat(100), changedDiff: false, failed: false },
    { author: "developer", body: "a".repeat(29900), changedDiff: false, failed: false },
  ]);
  expect(exact).toBe(`開発者: ${"b".repeat(100)}\n開発者: ${"a".repeat(29900)}`);
  const over = historyText([
    { author: "developer", body: "x", changedDiff: false, failed: false },
    { author: "developer", body: "a".repeat(30000), changedDiff: false, failed: false },
  ]);
  expect(over).toBe(`（古いメッセージ 1 件を省きました）\n開発者: ${"a".repeat(30000)}`);
});

it("最新の開発者のメッセージを取り、履歴からはその 1 件だけを除く", () => {
  const messages = [
    { author: "developer", body: "最初の質問" },
    { author: "developer", body: "次の質問" },
    { author: "ai", body: "最初の返信" },
  ];
  expect(latestDeveloperMessage(messages)).toEqual({
    comment: "次の質問",
    thread: [messages[0], messages[2]],
  });
  expect(latestDeveloperMessage(messages.slice(0, 2))).toEqual({
    comment: "次の質問",
    thread: [messages[0]],
  });
  expect(latestDeveloperMessage([messages[2]!])).toEqual({
    comment: "",
    thread: [messages[2]],
  });
});

it("差分を作る問いは、rule_exists を許すときも duplicate の skip を案内しない", () => {
  const context: ProposalContext = {
    criteria: "基準",
    lessons: [],
    target: "project",
    projectName: null,
    personalPaths: [],
    source: "lessons",
    existingFiles: [],
  };
  const workspace = { path: "/work", editable: "リポジトリ全体", readable: "リポジトリ全体" };
  expect(editsPrompt(context, workspace, true)).toContain(
    '{"skip":"rule_exists","path":"<作業場所にあるファイルのパス>","reason":"<1 文。300 文字まで>"}',
  );
  expect(editsPrompt(context, workspace, true)).not.toContain('"skip":"duplicate"');
  expect(editsPrompt(context, workspace, false)).toContain("次の形の JSON を 1 つだけ返す");
  expect(editsPrompt(context, workspace, false)).not.toContain('{"skip":"rule_exists"');
  expect(editsPrompt(context, workspace, false)).toContain(
    "渡した作業場所 (作業ディレクトリと追加のディレクトリ) の中だけを読む。",
  );
  expect(editsPrompt(context, workspace, false)).toContain(
    "ファイルは読み取りと検索のツールで調べられる。",
  );
  expect(editsPrompt(context, workspace, false)).toContain(
    '"commitType":"docs","changeType":"behavioral"',
  );
  expect(editsPrompt(context, workspace, false)).toContain(
    "`commitType` は feat・fix・docs・style・refactor・test・chore・perf のどれかとする。`changeType` は動作を変えるなら `behavioral`、変えないなら `structural` とする。",
  );
  expect(criteriaPrompt("基準", [], workspace)).toContain(
    '"commitType":"docs","changeType":"behavioral"',
  );
  expect(criteriaPrompt("基準", [], workspace)).toContain(
    "`commitType` と `changeType` は、改善案を作る AI と同じ決め方",
  );
});

it("すべての問いは作業場所と読める範囲を伝え、ファイルはツールで調べ、作業場所の中だけを読むよう伝える", () => {
  const workspace = {
    path: "/work",
    additionalPaths: ["/other"],
    editable: "agents/ の下",
    readable: "agents/ の下だけ",
  };
  const proposalContext: ProposalContext = {
    criteria: "基準",
    lessons: [],
    target: "personal",
    projectName: null,
    personalPaths: ["agents"],
    source: "lessons",
    existingFiles: [],
  };
  const replyContext = {
    criteria: "基準",
    target: "personal" as const,
    repositoryPath: "/repo",
    branch: "mantra/improve-1",
    source: "lessons" as const,
    title: "題",
    body: "本文",
    why: "背景",
    diff: "差分",
    lessons: [],
    judgments: [],
    thread: [],
    comment: "コメント",
    quote: null,
    workspace,
  };
  const failureContext = {
    criteria: "基準",
    failures: [],
    repositories: [],
    adopted: [],
    gitOutput: "",
    thread: [],
    comment: "コメント",
    workspace,
  };
  const prompts = [
    groupingPrompt("基準", [lesson("a")], [], workspace),
    editsPrompt(proposalContext, workspace, false),
    commentReplyPrompt(replyContext),
    commentReplyResumePrompt(replyContext, { headChanged: true, criteriaChanged: true }),
    failureReplyPrompt(failureContext),
    failureReplyResumePrompt(failureContext, { headChanged: true, criteriaChanged: true }),
    reapplyPrompt({ ...proposalContext, background: "変更背景" }, workspace),
    criteriaPrompt("基準", [], workspace),
  ];
  for (const prompt of prompts) {
    expect(prompt).toContain("作業場所\n/work\n追加のディレクトリ\n/other");
    expect(prompt).toContain("読めるファイルの範囲\nagents/ の下だけ");
    expect(prompt).toContain("ファイルは読み取りと検索のツールで調べられる。");
    expect(prompt).toContain(
      "渡した作業場所 (作業ディレクトリと追加のディレクトリ) の中だけを読む。",
    );
  }
  expect(editsPrompt(proposalContext, workspace, false)).toContain(
    "変えてよいファイルの範囲\nagents/ の下",
  );
});

it("コメントの返信の問いは直す先のリポジトリとブランチを伝え、当て直しの問いは変更背景を伝える", () => {
  const workspace = { path: "/work", editable: "リポジトリ全体", readable: "リポジトリ全体" };
  const reply = commentReplyPrompt({
    criteria: "基準",
    target: "personal",
    repositoryPath: "/repos/personal",
    branch: "mantra/improve-1",
    source: "lessons",
    title: "題",
    body: "本文",
    why: "背景",
    diff: "差分",
    lessons: [],
    judgments: [],
    thread: [],
    comment: "コメント",
    quote: null,
    workspace,
  });
  expect(reply).toContain(
    '直す先のリポジトリとブランチ\n{"target":"personal","repositoryPath":"/repos/personal","branch":"mantra/improve-1"}\n変更の単位の現在の差分\n',
  );
  expect(reply).not.toContain("開発者のコメントの引用");
  const quoted = commentReplyPrompt({
    criteria: "基準",
    target: "personal",
    repositoryPath: "/repos/personal",
    branch: "mantra/improve-1",
    source: "lessons",
    title: "題",
    body: "本文",
    why: "背景",
    diff: "差分",
    lessons: [],
    judgments: [],
    thread: [],
    comment: "コメント",
    quote: { source: "file", path: "a.md", start: 4, end: 5, lines: ["一行目", "二行目"] },
    workspace,
  });
  expect(quoted).toContain(
    "開発者のコメント\nコメント\n開発者のコメントの引用\nファイル全体 a.md 行 4〜5\n一行目\n二行目",
  );
  const background = commentReplyResumePrompt(
    {
      criteria: "基準",
      target: "personal",
      repositoryPath: "/repos/personal",
      branch: "mantra/improve-1",
      source: "lessons",
      title: "題",
      body: "本文",
      why: "背景",
      diff: "差分",
      lessons: [],
      judgments: [],
      thread: [],
      comment: "コメント",
      quote: { source: "background", lines: ["背景の行"] },
      workspace,
    },
    { headChanged: false, criteriaChanged: false },
  );
  expect(background).toContain("開発者のコメントの引用\n変更の背景\n背景の行");
  const reapply = reapplyPrompt(
    {
      criteria: "基準",
      lessons: [],
      target: "personal",
      projectName: null,
      personalPaths: ["agents"],
      source: "lessons",
      existingFiles: [],
      revision: { title: "題", body: "本文", diff: "差分", note: "" },
      background: "変更背景の文",
    },
    workspace,
  );
  expect(reapply).toContain(
    '改善案の題と本文\n{"title":"題","body":"本文"}\n変更背景\n変更背景の文\n関係する教訓か判断の記録\n',
  );
});

it("（US-089）改善案のコメントへの返信と反映に失敗したときの会話の問いは、開発者が差分を直す指示を書いたときだけ edits を入れ、差分を直す指示がないときは edits を null にして返信だけを返すよう伝える", () => {
  const commentPrompts = [
    commentReplyPrompt(replyPromptContext),
    commentReplyResumePrompt(replyPromptContext, { headChanged: false, criteriaChanged: false }),
  ];
  const failurePrompts = [
    failureReplyPrompt(failurePromptContext),
    failureReplyResumePrompt(failurePromptContext, { headChanged: false, criteriaChanged: false }),
  ];
  for (const prompt of commentPrompts)
    expect(prompt).toContain(
      "開発者が差分を直す指示を書いたときだけ edits に編集の配列を入れ、差分を直す指示がないときは edits を null にして返信だけを返す。",
    );
  for (const prompt of failurePrompts)
    expect(prompt).toContain(
      "開発者が差分を直す指示を書いたときだけ、採用した変更のファイルに対する edits に編集の配列を入れ、差分を直す指示がないときは edits を null にして返信だけを返す。",
    );
});

it("（US-089）改善案のコメントへの返信と反映に失敗したときの会話の問いは、edits の要素の形 (path・op・old・new。作るときは content) を伝える", () => {
  const prompts = [
    commentReplyPrompt(replyPromptContext),
    commentReplyResumePrompt(replyPromptContext, { headChanged: false, criteriaChanged: false }),
    failureReplyPrompt(failurePromptContext),
    failureReplyResumePrompt(failurePromptContext, { headChanged: false, criteriaChanged: false }),
  ];
  for (const prompt of prompts)
    expect(prompt).toContain(
      'edits の要素は {"path":"...","op":"replace","old":"ファイルにちょうど 1 回だけ現れる文字列","new":"..."} の形にする (作るときは op を "create" にして content を入れ、消すときは op を "delete" にする)。',
    );
});

it("返信の問いは「開発者のコメントに返信し」「反映に失敗した理由を調べ」を残し、「必要なら差分を直す」を含まない", () => {
  const commentPrompts = [
    commentReplyPrompt(replyPromptContext),
    commentReplyResumePrompt(replyPromptContext, { headChanged: false, criteriaChanged: false }),
  ];
  const failurePrompts = [
    failureReplyPrompt(failurePromptContext),
    failureReplyResumePrompt(failurePromptContext, { headChanged: false, criteriaChanged: false }),
  ];
  for (const prompt of commentPrompts) {
    expect(prompt).toContain("開発者のコメントに返信し");
    expect(prompt).not.toContain("必要なら差分を直す");
  }
  for (const prompt of failurePrompts) {
    expect(prompt).toContain("反映に失敗した理由を調べ");
    expect(prompt).not.toContain("必要なら差分を直す");
  }
});

it("（US-089）改善案のコメントへの返信と反映に失敗したときの会話で、AI が返した edits の形が合わないときは、やり直しの理由に edits の要素の形を添える", () => {
  const context = {
    target: "harness" as const,
    source: "lessons" as const,
    paths: [] as string[],
    read: (path: string) => (path === "harness/a.md" ? "一\n" : null),
  };
  const shape =
    'edits の要素は {"path":"...","op":"replace","old":"ファイルにちょうど 1 回だけ現れる文字列","new":"..."} の形にしてください (作るときは op を "create" にして content を入れ、消すときは op を "delete" にする)。';
  const invalidEdits = JSON.stringify({
    reply: "直しました",
    edits: [{ path: "harness/a.md", op: "replace", old: "一", new: "1", extra: true }],
    title: null,
    body: null,
    loosensVerification: false,
    justification: null,
  });
  for (const result of [
    checkCommentReply(invalidEdits, 0, context),
    checkFailureReply(invalidEdits, 0, context),
  ])
    expect(result).toMatchObject({ error: expect.stringContaining(shape) });
  const badReply = JSON.stringify({
    reply: "",
    edits: null,
    title: null,
    body: null,
    loosensVerification: false,
    justification: null,
  });
  for (const result of [
    checkCommentReply(badReply, 0, context),
    checkFailureReply(badReply, 0, context),
  ]) {
    expect(result).toMatchObject({ error: expect.stringContaining("返信の形が合いません:") });
    expect(result).toMatchObject({ error: expect.not.stringContaining("edits の要素は") });
  }
});

it("（US-089）改善案を作る基準の文は、ハーネスが mantra 専用なので、mantra 自身のアプリのツール・機能・規約の事情は 1 つのプロジェクトの事情に含めないと伝える", () => {
  const criteria = readFileSync(
    resolve(import.meta.dirname, "../../../../../docs/improvement-criteria.md"),
    "utf8",
  );
  expect(criteria).toContain(
    "ハーネスは mantra 専用なので、mantra 自身のアプリのツール・機能・規約の事情は 1 つのプロジェクトの事情に含めない",
  );
});

it("個人の指示の変えてよい範囲と読める範囲は対象のパスの下だけにし、ほかの直す先はリポジトリ全体を読めるようにする", () => {
  expect(editableRange("personal", "lessons", ["agents", "single.md"])).toBe(
    "agents, single.md の下",
  );
  expect(readableRange("personal", ["agents", "single.md"])).toBe("agents, single.md の下だけ");
  expect(editableRange("personal", "lessons", [])).toBe("リポジトリ全体");
  expect(readableRange("personal", [])).toBe("リポジトリ全体");
  expect(editableRange("harness", "lessons", ["agents"], ["harness"])).toBe(
    "harness/ の下 (harness/codex-agents/ を除く)",
  );
  expect(editableRange("project", "lessons", ["agents"], ["docs"])).toBe("docs");
  expect(editableRange("project", "lessons", ["agents"], [])).toBe("リポジトリ全体");
  expect(editableRange("harness", "criteria", ["agents"], ["harness"])).toBe(
    "docs/improvement-criteria.md",
  );
  expect(editableRange("app", "lessons", ["agents"], ["harness"])).toBe(
    "harness/ の下を除くリポジトリ全体",
  );
  expect(editableRange("app", "criteria", ["agents"], ["harness"])).toBe(
    "docs/improvement-criteria.md",
  );
  for (const target of ["harness", "project", "app"] as const)
    expect(readableRange(target, ["agents"])).toBe("リポジトリ全体");
});

it("検証を緩める判定は、内容が -- で始まる削除行も差分の削除として数える", () => {
  const diff = [
    "diff --git a/harness/agents/review-impl.md b/harness/agents/review-impl.md",
    "--- a/harness/agents/review-impl.md",
    "+++ b/harness/agents/review-impl.md",
    "@@ -1,1 +1,0 @@",
    "--- 消す行",
    "",
  ].join("\n");
  expect(loosensByDiffText("harness", diff)).toBe(true);
  expect(
    loosensByDiffText(
      "harness",
      "diff --git a/harness/guidelines/core/a.md b/harness/guidelines/core/a.md\n--- a/harness/guidelines/core/a.md\n+++ b/harness/guidelines/core/a.md\n@@ -1,1 +1,0 @@\n--- 消す行\n",
    ),
  ).toBe(false);
});

it("当て直しの検証を緩める判定は、衝突マーカーの内容ではなく直す前の内容を基準にする", () => {
  const context = {
    target: "harness" as const,
    source: "lessons" as const,
    paths: ["harness"] as string[],
    read: (path: string) =>
      path === "harness/agents/review-impl.md"
        ? "<<<<<<< ours\n- 別\n=======\n- 残す\n>>>>>>> theirs\n"
        : null,
    readBefore: (path: string) => (path === "harness/agents/review-impl.md" ? "- 残す\n" : null),
  };
  const outcome = checkReapply(
    JSON.stringify({
      comment: "直した",
      loosensVerification: false,
      justification: null,
      edits: [
        {
          path: "harness/agents/review-impl.md",
          op: "replace",
          old: "<<<<<<< ours\n- 別\n=======\n- 残す\n>>>>>>> theirs\n",
          new: "- 残す\n- 足した\n",
        },
      ],
    }),
    0,
    context,
  );
  expect(outcome.isOk()).toBe(true);
  expect(outcome._unsafeUnwrap()).toMatchObject({ loosensVerification: false });
});

it("検証を緩める全体差分の判定は、rename の元の検証ファイルの削除を拾い、新規作成の検証ファイルを削除と取り違えない", () => {
  const renamed = [
    "diff --git a/harness/agents/review-impl.md b/harness/scripts/check.mjs",
    "similarity index 100%",
    "rename from harness/agents/review-impl.md",
    "rename to harness/scripts/check.mjs",
    "",
  ].join("\n");
  const paths = diffPaths(renamed).filter(verificationFile);
  expect(paths.sort()).toEqual(["harness/agents/review-impl.md", "harness/scripts/check.mjs"]);
  const base = new Map(
    paths.map((path) => [
      path,
      path === "harness/agents/review-impl.md" ? "# 観点\n- 残す\n" : null,
    ]),
  );
  const current = new Map(
    paths.map((path) => [path, path === "harness/scripts/check.mjs" ? "# 観点\n- 残す\n" : null]),
  );
  expect(loosensByFullChanges("harness", base, current, null)).toBe(true);
  const created = [
    "diff --git a/harness/scripts/new.mjs b/harness/scripts/new.mjs",
    "new file mode 100755",
    "--- /dev/null",
    "+++ b/harness/scripts/new.mjs",
    "@@ -0,0 +1,1 @@",
    "+#!/usr/bin/env node",
    "",
  ].join("\n");
  expect(diffPaths(created).filter(verificationFile)).toEqual(["harness/scripts/new.mjs"]);
  expect(
    loosensByFullChanges(
      "harness",
      new Map([["harness/scripts/new.mjs", null]]),
      new Map([["harness/scripts/new.mjs", "#!/usr/bin/env node\n"]]),
      null,
    ),
  ).toBe(false);
});
