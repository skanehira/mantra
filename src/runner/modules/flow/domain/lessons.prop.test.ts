import { fc, test } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import {
  validateConsolidation,
  lessonGroups,
  extractionPrompt,
  extractionRepairPrompt,
  consolidationPrompt,
  consolidationTooLarge,
  lessonSystem,
  parseExtraction,
} from "./lessons";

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

it("種類を問わず受け取った順に 100 件ずつまとめ、急ぎは high の候補だけをまとめる", () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({ ...candidate, id: String(i) }));
  const urgent = { ...rows[100], urgency: "high" } as const;
  const other = { ...candidate, id: "other", kind: "ignored_fact" } as const;
  const pending = [...rows.slice(0, 99), other, urgent];
  expect(lessonGroups(pending, false)).toEqual([[...rows.slice(0, 99), other], [urgent]]);
  expect(lessonGroups(pending, true)).toEqual([[urgent]]);
});

it("急ぎの再試行では、high の候補と前の急ぎの回で失敗した候補を選ぶ", () => {
  const failed = { ...candidate, id: "failed" };
  const recent = { ...candidate, id: "new" };
  const urgent = { ...candidate, id: "urgent", urgency: "high" } as const;
  expect(lessonGroups([failed, recent, urgent], true, new Set([failed.id]))).toEqual([
    [failed, urgent],
  ]);
});

it("（US-089）まとめる AI が種類の違う候補を 1 つの教訓に寄せると、その組は反映され、教訓の種類は変わらない", () => {
  const mixed = [
    { id: "a", projectId: "p", kind: "scope" },
    { id: "b", projectId: "p", kind: "excess" },
    { id: "c", projectId: "p", kind: "mechanical" },
  ] as const;
  const create = { ...fields, op: "create", candidates: ["a", "b"] };
  const other = { ...attach, candidate: "c" };
  const misunderstood = { ...lesson, kind: "misunderstood" } as const;
  expect(
    validateConsolidation(JSON.stringify([create, other]), mixed, [misunderstood])._unsafeUnwrap(),
  ).toEqual([create, other]);
});

it("まとめる AI には、種類を問わず教訓の文と場面と、プロジェクトの教訓のプロジェクトの名前だけを渡す", () => {
  const harness = { ...lesson, id: "H", target: "harness", project: null } as const;
  const prompt = consolidationPrompt([], [lesson, harness]);
  expect(prompt.split("既存の教訓\n").at(-1)).toBe(
    JSON.stringify([
      { id: "L", statement: "範囲を守る", appliesWhen: "着手前", project: "在庫" },
      { id: "H", statement: "範囲を守る", appliesWhen: "着手前" },
    ]),
  );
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
  expect(parseExtraction(JSON.stringify(items), 1, 3, "stop")).toEqual({
    kind: "ok",
    candidates: [{ ...valid, urgency: "high" }],
    dropped: 7,
    detail:
      "1 空の statement, 2.statement too_big, 3.appliesWhen too_big, 4.note too_big, 5 範囲の外の seq, 6 範囲の外の seq, 7 範囲の外の seq",
  });
});

it("長い会話は最初の発言と末尾を残し、省略を示して 20 万文字に収める", () => {
  const prompt = extractionPrompt({ projectName: "在庫", kind: "chat" }, null, [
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
  const prompt = extractionPrompt({ projectName: "在庫", kind: "impl" }, null, [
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
  const prompt = extractionPrompt({ projectName: "在庫", kind: "impl" }, null, [
    { seq: 12, type: "assistant_text", payload: { text: "省く行\n" + last } },
  ]);
  expect(prompt.split("会話の本文\n").at(-1)).toBe(start + last);
});

it("既知の形式の鍵とメールアドレスを候補と教訓で伏せる", () => {
  const unsafe = {
    ...candidate,
    statement: "鍵を公開しない",
    note: "記録先は help@example.com で鍵は sk-" + "a".repeat(24),
  };
  expect(parseExtraction(JSON.stringify([unsafe]), 1, 3, "stop")).toEqual({
    kind: "ok",
    dropped: 0,
    detail: null,
    candidates: [
      { ...candidate, statement: "鍵を公開しない", note: "記録先は [非公開] で鍵は [非公開]" },
    ],
  });
  const revise = { op: "revise", lesson: "L", appliesWhen: "連絡先が help@example.com のとき" };
  expect(
    validateConsolidation(JSON.stringify([attach, discard, revise]), group, [
      lesson,
    ])._unsafeUnwrap(),
  ).toEqual([attach, discard, { ...revise, appliesWhen: "連絡先が [非公開] のとき" }]);
});

it("会話の本文に開発者の発言と mantra が送った発言を、記録の種類を分けて送信時の番号で残す", () => {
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
    "implementation",
    "delegation",
    "command_stopped",
    "schedule",
  ];
  const prompt = extractionPrompt(
    { projectName: "在庫", kind: "impl" },
    null,
    inputs.map((origin, i) => ({
      seq: i + 1,
      type: "user_message",
      payload: { text: origin, origin },
    })),
  );
  expect(prompt.split("会話の本文\n").at(-1)).toBe(
    "1 user_message developer\n2 user_message queued\n3 user_message interrupt\n4 user_message stock\n5 user_message answer_text\n6 mantra_message flow\n7 mantra_message resume\n8 mantra_message finish_proposal\n9 mantra_message question_rewrite\n10 mantra_message implementation\n11 mantra_message delegation\n12 mantra_message command_stopped\n13 mantra_message schedule",
  );
});

it("教訓の修正では認証情報の禁止事項を保ち、破棄理由に含まれるメールアドレスを伏せる", () => {
  const revise = { op: "revise", lesson: "L", statement: "API キーは Git に含めない" };
  const reason = "トークンの扱いについて help@example.com から同じ指摘";
  const actions = [attach, revise, { ...discard, reason }];
  expect(validateConsolidation(JSON.stringify(actions), group, [lesson])._unsafeUnwrap()).toEqual([
    attach,
    revise,
    { ...discard, reason: "トークンの扱いについて [非公開] から同じ指摘" },
  ]);
});

it("文字数の上限ちょうどなら既知の値を伏せ、元から長い文は通さない", () => {
  const raw = "あ".repeat(187) + "a@example.com";
  const hidden = "あ".repeat(187) + "[非公開]";
  const note = "い".repeat(100);
  const long = "あ".repeat(188) + "a@example.com";
  const input = { ...candidate, statement: raw, appliesWhen: raw, note: note + raw };
  expect(
    parseExtraction(JSON.stringify([input, { ...candidate, statement: long }]), 1, 3, "stop"),
  ).toEqual({
    kind: "ok",
    candidates: [{ ...candidate, statement: hidden, appliesWhen: hidden, note: note + hidden }],
    dropped: 1,
    detail: "1.statement too_big",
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

it("プロジェクトをまたいだ操作でも、渡していない候補の ID を修正依頼に写さない", () => {
  const op = { ...fields, op: "create", candidates: ["a", "b", "password=example"] };
  expect(validateConsolidation(JSON.stringify([op]), group, [lesson])._unsafeUnwrapErr()).toBe(
    "候補の ID が重複しているか、存在しません。",
  );
});

it("mantra が足した指示は、会話の本文の前に先頭の 50,000 文字までを渡す", () => {
  const prompt = extractionPrompt(
    { projectName: "在庫", kind: "chat" },
    null,
    [],
    "指" + "a".repeat(50000),
  );
  expect(prompt.split("mantra が足した指示\n").at(-1)).toBe(
    "指" + "a".repeat(49999) + "\n会話の本文\n",
  );
});

it.each([
  [400000, false],
  [400001, true],
])("渡す教訓の文と場面の合計が %i 文字なら、多すぎるかは %s", (length, expected) => {
  const statement = "あ".repeat(length - 2);
  expect(consolidationTooLarge([{ ...lesson, statement, appliesWhen: "場面" }])).toBe(expected);
});

it("（US-089）教訓を拾う AI の呼び出しのプロンプトには、候補の項目名を例のとおりにした出力の形の JSON の例を渡す", () => {
  const example = `[
  {
    "kind": "stop_position",
    "statement": "決まったことは聞き直さず、途中で失敗しても状況を伝えながら進める。",
    "appliesWhen": "同じ会話で、すでに回答・承認・指示を受けたとき",
    "ruleStatus": "not_followed",
    "direction": "short",
    "firstFailedStage": "question",
    "target": "harness",
    "seqFrom": 1,
    "seqTo": 283,
    "flagged": false,
    "urgency": "normal",
    "note": "「マージしない」と指示したのに、PR 作成後にマージしてよいか聞かれた。"
  }
]`;
  const prompt = extractionPrompt({ projectName: "在庫", kind: "chat" }, null, []);
  const repair = extractionRepairPrompt("[]", "0.kind invalid_value");
  expect(prompt.split("例\n")[1]!.split("\n直す先の分け方\n")[0]).toBe(example);
  expect(repair.split("例\n")[1]!.split("\n直す先の分け方\n")[0]).toBe(example);
});

it("（US-089）教訓を拾う AI に渡す直す先の分け方は、ハーネスが mantra 専用であることと、mantra 自身のアプリのツール・機能・規約についての教訓もハーネスに含むことを伝え、「どのプロジェクトでも」を含まない", () => {
  const prompt = extractionPrompt({ projectName: "在庫", kind: "chat" }, null, []);
  const repair = extractionRepairPrompt("[]", "0.kind invalid_value");
  const harness =
    "harness: 上のどれにも当たらず、ハーネスの規約・スキルを直せば防げる。ハーネスは mantra 専用なので、mantra 自身のアプリのツール・機能・規約についての教訓も、ハーネスの規約・スキルを直せば防げるならここに含む";
  for (const text of [prompt, repair]) {
    expect(text).toContain(harness);
    expect(text).not.toContain("どのプロジェクトでも");
  }
});

it("（US-089）拾う AI の問いに review_finding を足し、直す先の分け方に app を含める", () => {
  const prompt = extractionPrompt({ projectName: "在庫", kind: "chat" }, null, []);
  const repair = extractionRepairPrompt("[]", "0.kind invalid_value");
  for (const text of [prompt, repair]) {
    expect(text).toContain(
      "review_finding レビュー役の AI が返した指摘 (review_finding の行) のうち、繰り返し起きる原因を示すものはあるか (規約・手順・観点が無い、規約を守らなかった、規約が誤っている)。一度きりの誤りやレビュー役の誤りは拾わない",
    );
    expect(text).toContain(
      "target は harness/personal（個人の指示）/project/app（AI を動かすアプリ自身）/none（どこを直しても防げない）。",
    );
    expect(text).toContain(
      "app: AI を動かすアプリ自身 (mantra) のコードや、そのコードに含まれて会話に足される指示を直せば防げる。",
    );
  }
});

it("（US-089）教訓を拾うときと形式を直すときの指示は、行動と条件と出来事を書き分け、禁止事項と例外と数値条件を省かないよう伝える", () => {
  const prompt = extractionPrompt({ projectName: "在庫", kind: "chat" }, null, []);
  const repair = extractionRepairPrompt("[]", "0.kind invalid_value");
  for (const text of [prompt, repair]) {
    expect(text).toContain(
      "行動、条件、出来事は短い 1 文ずつに書き分け、禁止事項、例外、数値条件は省かない",
    );
    expect(text).toContain(
      "note は会話で実際に起きた出来事を 300 文字以内で 1 文に書き、推測や今後の方針は入れない",
    );
  }
  expect(lessonSystem).toContain(
    "statement は次に AI がする行動、appliesWhen はその行動を取る条件、note は会話で実際に起きた出来事を短い 1 文ずつに書き分ける",
  );
  expect(lessonSystem).toContain("禁止事項、例外、数値条件は省かない");
});

it("（US-089）まとめるときの指示は、行動と条件を書き分け、禁止事項と例外と数値条件を省かないよう伝える", () => {
  const prompt = consolidationPrompt([], []);
  expect(prompt).toContain(
    "作成も修正も、教訓の文は次に取る行動、当てはまる場面はその行動を取る条件を短い 1 文ずつに書き分け、禁止事項、例外、数値条件は省かない",
  );
});
