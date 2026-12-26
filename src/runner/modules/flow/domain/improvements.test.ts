import { expect, it } from "vite-plus/test";
import { improvementKindForLesson } from "../../../../shared/lessons/kind";
import {
  applyEdits,
  checkCommentReply,
  checkCriteriaOutcome,
  checkProposal,
  checkReapply,
  commitMessage,
  editablePath,
  editsPrompt,
  groupingPrompt,
  historyText,
  missingJustification,
  parseFileSelection,
  selectContents,
  strengthOf,
  validateGrouping,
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
    read: (path: string) => (path === "agents/review-impl.md" ? "残す\n消す\n" : null),
  };
  const text = JSON.stringify({
    title: "題",
    body: "本文",
    loosensVerification: false,
    justification: null,
    edits: [{ path: "agents/review-impl.md", op: "replace", old: "消す\n", new: "" }],
  });
  expect(checkProposal(text, 0, context)).toMatchObject({
    error: expect.stringContaining("loosensVerification を真に"),
  });
  expect(checkProposal(text, 1, context)._unsafeUnwrap()).toMatchObject({
    proposal: { loosensVerification: true, justification: missingJustification },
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
    read: (path: string) => (path === "a.md" ? "一\n" : null),
  };
  expect(
    checkCommentReply(
      JSON.stringify({
        reply: "直しました",
        edits: [{ path: "a.md", op: "replace", old: "一", new: "1" }],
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
        edits: [{ path: "docs/improvement-criteria.md", op: "replace", old: "基準", new: "基準2" }],
      }),
      (path) => (path === "docs/improvement-criteria.md" ? "基準\n" : null),
    )._unsafeUnwrap(),
  ).toMatchObject({ change: true, changes: expect.any(Map) });
  expect(checkCriteriaOutcome('{"change":false}', () => null)._unsafeUnwrap()).toMatchObject({
    change: false,
  });
});

it("ファイルの選択は 20 件までに切り、中身は合計 15 万文字までに切り、履歴は件数と長さを超える古いものを省く", () => {
  const paths = Array.from({ length: 25 }, (_, index) => `f${index}.md`);
  expect(parseFileSelection(JSON.stringify(paths), new Set(paths))._unsafeUnwrap()).toHaveLength(
    20,
  );
  expect(parseFileSelection("[]", new Set(paths))._unsafeUnwrap()).toEqual([]);
  expect(
    selectContents([
      { path: "a", content: "x".repeat(100_000) },
      { path: "b", content: "y".repeat(50_000) },
      { path: "c", content: "z" },
    ]).map((item) => item.path),
  ).toEqual(["a", "b"]);
  const many = Array.from({ length: 105 }, (_, index) => ({
    author: "developer",
    body: `発言 ${index}`,
    changedDiff: false,
    failed: false,
  }));
  const text = historyText(many);
  expect(text).toContain("古いメッセージ 5 件を省きました");
  expect(text).toContain("発言 104");
  expect(text).not.toContain("発言 4\n");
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

it("教訓の改善の種類とコミットメッセージ", () => {
  expect(improvementKindForLesson({ kind: "praised", ruleStatus: "none", appliedAt: 1 })).toBe(
    "praise",
  );
  expect(improvementKindForLesson({ kind: "scope", ruleStatus: "absent", appliedAt: 1 })).toBe(
    "strengthen",
  );
  expect(
    improvementKindForLesson({ kind: "scope", ruleStatus: "not_followed", appliedAt: null }),
  ).toBe("enforce");
  expect(commitMessage("題", "本文", ["L1", "L2"])).toBe("題\n\n本文\n\nLesson: L1\nLesson: L2\n");
  expect(commitMessage("題", "本文", [])).toBe("題\n\n本文\n");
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
  expect(editsPrompt(context, [], [], true)).toContain(
    '{"skip":"rule_exists","path":"<読んだファイルのパス>","reason":"<1 文。300 文字まで>"}',
  );
  expect(editsPrompt(context, [], [], true)).not.toContain('"skip":"duplicate"');
  expect(editsPrompt(context, [], [], false)).toContain("次の形の JSON を 1 つだけ返す");
  expect(editsPrompt(context, [], [], false)).not.toContain('{"skip":"rule_exists"');
});
