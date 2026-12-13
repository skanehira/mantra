import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import { validateConsolidation, lessonGroups, extractionPrompt, parseCandidates } from "./lessons";

const fields = {
  kind: "scope",
  statement: "範囲を守る",
  appliesWhen: "着手前",
  direction: "short",
  firstFailedStage: "requirements",
  ruleStatus: "not_followed",
  target: "project",
} as const;
const lesson = { ...fields, id: "L", project: { id: "p", name: "在庫" } };
const candidate = {
  ...fields,
  seqFrom: 1,
  seqTo: 3,
  flagged: false,
  note: "範囲がずれた",
  urgency: "normal",
} as const;
const group = [
  { id: "a", projectId: "p", kind: "scope" },
  { id: "b", projectId: "q", kind: "scope" },
] as const;
const attach = { op: "attach", lesson: "L", candidate: "a" };
const discard = { op: "discard", candidate: "b", reason: "重複" };

test.prop([
  fc.array(fc.constantFrom("create", "attach", "discard"), { minLength: 1, maxLength: 100 }),
])("全候補を 1 回ずつ使う操作を反映すると未処理の候補は残らない", (ops) => {
  const rows = ops.map((_, i) => ({ ...group[0], id: String(i) }));
  const actions = ops.map((op, i) =>
    op === "create"
      ? { ...fields, op, candidates: [String(i)] }
      : { ...(op === "attach" ? attach : discard), candidate: String(i) },
  );
  const accepted = validateConsolidation(JSON.stringify(actions), rows, [lesson])._unsafeUnwrap();
  const remaining = new Set(rows.map((row) => row.id));
  for (const action of accepted) {
    if (action.op === "revise") continue;
    for (const id of action.op === "create" ? action.candidates : [action.candidate])
      expect(remaining.delete(id)).toBe(true);
  }
  expect(remaining.size).toBe(0);
});

it.each([
  ["候補が足りない", [attach]],
  ["候補が重なる", [attach, discard, discard]],
  ["知らない候補", [attach, discard, { ...discard, candidate: "c" }]],
  ["寄せ先が無い", [{ ...attach, lesson: "missing" }, discard]],
  ["直す先が無い", [attach, discard, { op: "revise", lesson: "other", statement: "別の文" }]],
  ["種類が違う", [{ ...fields, op: "create", candidates: ["a"], kind: "misunderstood" }, discard]],
  ["空の教訓", [attach, discard, { op: "create", candidates: [], ...fields }]],
] as const)("まとめる操作で %s ときは組を丸ごと拒む", (_, actions) => {
  expect(validateConsolidation(JSON.stringify(actions), group, [lesson]).isErr()).toBe(true);
});

it.each([
  [[{ op: "create", ...fields, candidates: ["a", "b"] }], "create a,b"],
  [[attach, { ...attach, candidate: "b" }], "attach b"],
] as const)("プロジェクトをまたぐ操作 %s と候補の ID を指摘する", (actions, reason) => {
  expect(validateConsolidation(JSON.stringify(actions), group, [lesson])._unsafeUnwrapErr()).toBe(
    "プロジェクトをまたぐ候補を 1 つの教訓にしている " + reason,
  );
});

it("急ぎは high がある種類の全候補を受け取った順に 100 件ずつまとめる", () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({ ...candidate, id: String(i) }));
  const urgent = { ...rows[100], urgency: "high" } as const;
  const other = { ...candidate, id: "other", kind: "ignored_fact" } as const;
  const pending = [...rows.slice(0, 100), other, urgent];
  expect(lessonGroups(pending, true)).toEqual([rows.slice(0, 100), [urgent]]);
  expect(lessonGroups(pending, false)).toEqual([rows.slice(0, 100), [urgent], [other]]);
});

it("急ぎの再試行では high が残っていない種類から失敗した候補だけを選ぶ", () => {
  const failed = { ...candidate, id: "failed" };
  const recent = { ...candidate, id: "new" };
  const retry = new Set([failed.id]);
  expect(lessonGroups([failed, recent], true, retry)).toEqual([[failed]]);
});

it("空文、文字数超過、読み取り範囲外の候補だけを捨て、記録の依頼は急ぎにする", () => {
  const valid = {
    ...candidate,
    statement: "🐈".repeat(200),
    appliesWhen: "a".repeat(200),
    note: "b".repeat(300),
    flagged: true,
  };
  const items = [
    valid,
    { ...candidate, statement: "  " },
    { ...candidate, statement: "a".repeat(201) },
    { ...candidate, appliesWhen: "a".repeat(201) },
    { ...candidate, note: "b".repeat(301) },
    { ...candidate, seqFrom: 0 },
    { ...candidate, seqTo: 4 },
    { ...candidate, seqFrom: 3, seqTo: 2 },
  ];
  expect(parseCandidates(JSON.stringify(items), 1, 3)._unsafeUnwrap()).toEqual({
    candidates: [{ ...valid, urgency: "high" }],
    dropped: 7,
  });
});

it("長い会話は最初の発言と末尾を残し、省略を示して 20 万文字に収める", () => {
  const prompt = extractionPrompt({ projectName: "在庫", kind: "chat", issueTitle: null }, null, [
    { seq: 0, type: "user_message", payload: { origin: "flow", text: "自動指示" } },
    { seq: 1, type: "user_message", payload: { origin: "developer", text: "最初の発言" } },
    { seq: 2, type: "assistant_text", payload: { text: "中".repeat(200000) } },
    { seq: 3, type: "stopped", payload: { reason: "user" } },
  ]);
  const body = prompt.split("会話の本文\n").at(-1)!;
  const tail = '\n3 stopped {"reason":"user"}';
  const start = "1 user_message 最初の発言\n（中略）\n2 assistant_text ";
  expect(body).toBe(start + "中".repeat(200000 - start.length - tail.length) + tail);
});

it("長い実装会話の終盤で初めて指摘したときは、その前の報告も時系列に沿って一度ずつ残す", () => {
  const prompt = extractionPrompt({ projectName: "在庫", kind: "impl", issueTitle: "実装" }, null, [
    { seq: 1, type: "user_message", payload: { origin: "flow", text: "自動指示" } },
    { seq: 2, type: "assistant_text", payload: { text: "🐈".repeat(200000) } },
    { seq: 3, type: "assistant_text", payload: { text: "直しました" } },
    { seq: 4, type: "user_message", payload: { origin: "developer", text: "再現します" } },
    { seq: 5, type: "assistant_text", payload: { text: "確認します" } },
  ]);
  const start = "（中略）\n2 assistant_text ";
  const tail =
    "\n3 assistant_text 直しました\n4 user_message 再現します\n5 assistant_text 確認します";
  expect(prompt.split("会話の本文\n").at(-1)).toBe(
    start + "🐈".repeat(200000 - start.length - tail.length) + tail,
  );
});

it("開発者の発言がない長い会話で、切り口が行番号の途中なら末尾の行に番号を一度だけ付ける", () => {
  const start = "（中略）\n12 assistant_text ";
  const last = "末".repeat(200000 - start.length - 3);
  const prompt = extractionPrompt({ projectName: "在庫", kind: "impl", issueTitle: "実装" }, null, [
    { seq: 12, type: "assistant_text", payload: { text: "省く行\n" + last } },
  ]);
  expect(prompt.split("会話の本文\n").at(-1)).toBe(start + last);
});

it("秘密やメールアドレスを AI が本文から写しても候補や教訓に残さない", () => {
  const unsafe = {
    ...candidate,
    statement: "password=example-word",
    note: "記録先は help@example.com で鍵は sk-" + "a".repeat(24),
  };
  expect(parseCandidates(JSON.stringify([unsafe]), 1, 3)._unsafeUnwrap()).toEqual({
    dropped: 0,
    candidates: [
      { ...candidate, statement: "password=[非公開]", note: "記録先は [非公開] で鍵は [非公開]" },
    ],
  });
  const revise = { op: "revise", lesson: "L", appliesWhen: "パスワード：example-word" };
  expect(
    validateConsolidation(JSON.stringify([attach, discard, revise]), group, [
      lesson,
    ])._unsafeUnwrap(),
  ).toEqual([attach, discard, { ...revise, appliesWhen: "パスワード：[非公開]" }]);
});

it("会話の本文に開発者の指示だけを送信時の番号で残す", () => {
  const inputs = [
    "developer",
    "queued",
    "interrupt",
    "stock",
    "answer_text",
    "flow",
    "resume",
    "finish_proposal",
    "question_rewrite",
  ];
  const prompt = extractionPrompt(
    { projectName: "在庫", kind: "impl", issueTitle: "実装" },
    null,
    inputs.map((origin, i) => ({
      seq: i + 1,
      type: "user_message",
      payload: { text: origin, origin },
    })),
  );
  expect(prompt.split("会話の本文\n").at(-1)).toBe(
    "1 user_message developer\n2 user_message queued\n3 user_message interrupt\n4 user_message stock\n5 user_message answer_text",
  );
});

it.each([
  {
    raw: {
      statement: '{"api_key":"first example"} の設定',
      appliesWhen: "token='first example' を貼ったとき",
      note: "パスワードは「first example」と伝えた",
    },
    masked: {
      statement: '{"api_key":"[非公開]"} の設定',
      appliesWhen: "token='[非公開]' を貼ったとき",
      note: "パスワードは「[非公開]」と伝えた",
    },
    reviseWhen: '"API キー": "a\\"b example" の設定',
    discardReason: "パスワードは『値を含む例』である",
    maskedWhen: '"API キー": "[非公開]" の設定',
    maskedReason: "パスワードは『[非公開]』である",
  },
  {
    raw: {
      statement: 'token=a,password="first example" を示した',
      appliesWhen: "`api-key`＝`first example` を設定するとき",
      note: "パスワードは“first example”です",
    },
    masked: {
      statement: 'token=＊,password="[非公開]" を示した',
      appliesWhen: "`api-key`＝`[非公開]` を設定するとき",
      note: "パスワードは“[非公開]”です",
    },
    reviseWhen: "token: Bearer example",
    discardReason: "‘api key’は‘first example’だった",
    maskedWhen: "token: Bearer [非公開]",
    maskedReason: "‘api key’は‘[非公開]’だった",
  },
])(
  "引用した設定の秘密を伏せ、引用後の説明は候補・教訓・破棄理由に残す ($raw.statement)",
  ({ raw, masked, reviseWhen, discardReason, maskedWhen, maskedReason }) => {
    expect(
      parseCandidates(JSON.stringify([{ ...candidate, ...raw }]), 1, 3)._unsafeUnwrap(),
    ).toEqual({
      candidates: [{ ...candidate, ...masked }],
      dropped: 0,
    });
    const create = { ...fields, op: "create", candidates: ["a"] };
    const revise = { op: "revise", lesson: "L" };
    const operations = [
      { ...create, statement: raw.statement, appliesWhen: raw.appliesWhen },
      { ...revise, statement: raw.note, appliesWhen: reviseWhen },
      { ...discard, reason: discardReason },
    ];
    expect(
      validateConsolidation(JSON.stringify(operations), group, [lesson])._unsafeUnwrap(),
    ).toEqual([
      { ...create, statement: masked.statement, appliesWhen: masked.appliesWhen },
      { ...revise, statement: masked.note, appliesWhen: maskedWhen },
      { ...discard, reason: maskedReason },
    ]);
  },
);

it("上限ちょうどの文で短い秘密を伏せても 200 文字、根拠は 300 文字に収め、元から長い文は通さない", () => {
  const raw = "あ".repeat(193) + "token=x";
  const hidden = "あ".repeat(193) + "token=＊";
  const note = "い".repeat(100);
  const long = "あ".repeat(188) + "token=example";
  const input = { ...candidate, statement: raw, appliesWhen: raw, note: note + raw };
  expect(
    parseCandidates(
      JSON.stringify([input, { ...candidate, statement: long }]),
      1,
      3,
    )._unsafeUnwrap(),
  ).toEqual({
    candidates: [{ ...candidate, statement: hidden, appliesWhen: hidden, note: note + hidden }],
    dropped: 1,
  });
  const create = { ...fields, op: "create", candidates: ["a"], statement: raw, appliesWhen: raw };
  const revise = { op: "revise", lesson: "L", statement: raw, appliesWhen: raw };
  expect(
    validateConsolidation(JSON.stringify([create, revise, discard]), group, [
      lesson,
    ])._unsafeUnwrap(),
  ).toEqual([
    { ...create, statement: hidden, appliesWhen: hidden },
    { ...revise, statement: hidden, appliesWhen: hidden },
    discard,
  ]);
  expect(
    validateConsolidation(
      JSON.stringify([attach, discard, { ...revise, statement: long }]),
      group,
      [lesson],
    ).isErr(),
  ).toBe(true);
});

it.each([
  ["statement", "パスワードは first example"],
  ["appliesWhen", "API キーは !example"],
] as const)("抽出した候補の %s に値か説明か曖昧な表現があれば候補全体を拒む", (field, text) => {
  const item = { ...candidate, [field]: text };
  expect(parseCandidates(JSON.stringify([candidate, item]), 1, 3)._unsafeUnwrapErr()).toBe(
    "秘密の値を含めず、行動と適用条件が分かるように言い直してください。",
  );
});

it.each([
  { ...fields, op: "create", candidates: ["a"], statement: "token is an example" },
  { op: "revise", lesson: "L", appliesWhen: "パスワードは仮の値" },
])("教訓の $op で不明確な値は修正の依頼に載せず、組全体を拒む", (op) => {
  const actions = op.op === "create" ? [op, discard] : [attach, op, discard];
  expect(validateConsolidation(JSON.stringify(actions), group, [lesson])._unsafeUnwrapErr()).toBe(
    "秘密の値を含めず、行動と適用条件が分かるように言い直してください。",
  );
});

it("プロジェクトをまたいだ操作でも、渡していない候補の ID を修正依頼に写さない", () => {
  const op = { ...fields, op: "create", candidates: ["a", "b", "password=example"] };
  expect(validateConsolidation(JSON.stringify([op]), group, [lesson])._unsafeUnwrapErr()).toBe(
    "候補の ID が重複しているか、存在しません。",
  );
});
