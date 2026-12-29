import { expect, it } from "vite-plus/test";
import { extractionPrompt, parseExtraction, validateConsolidation } from "./lessons";

const candidate = {
  kind: "scope",
  statement: "範囲を守る",
  appliesWhen: "着手前",
  direction: "short",
  ruleStatus: "not_followed",
  firstFailedStage: "requirements",
  target: "project",
  seqFrom: 1,
  seqTo: 3,
  flagged: false,
  urgency: "normal",
  note: "範囲がずれた",
} as const;

it("（US-089）拾う AI の出力に JSON 配列の前後の説明やコードの囲みがあるときは外して読み、壊れた候補だけを捨てて残りの候補を保存する", () => {
  const text = [
    "次の候補です。",
    "```json",
    JSON.stringify([
      candidate,
      { ...candidate, kind: "unknown" },
      { ...candidate, seqFrom: 0 },
      { ...candidate, statement: "  " },
    ]),
    "```",
    "以上です。",
  ].join("\n");
  expect(parseExtraction(text, 1, 3, "stop")).toEqual({
    kind: "ok",
    candidates: [candidate],
    dropped: 3,
    detail: "1.kind invalid_value, 2 範囲の外の seq, 3 空の statement",
  });
});

it("JSON を最後まで読めず本文が閉じていないときは truncated と判定する", () => {
  expect(parseExtraction('[{"kind":"scope"', 1, 3, "stop")).toEqual({
    kind: "failure",
    failureKind: "truncated",
    detail: "末尾で切れた",
  });
});

it("JSON 配列を取り出して読めないときは parse と判定し、AI が返した値は理由に含めない", () => {
  expect(parseExtraction('ここから [ {"kind": secret-value } ]', 1, 3, "stop")).toEqual({
    kind: "failure",
    failureKind: "parse",
    detail: "途中で壊れている",
  });
  expect(parseExtraction("候補はありません", 1, 3, "stop")).toEqual({
    kind: "failure",
    failureKind: "parse",
    detail: "JSON 配列がありません",
  });
});

it("候補が 1 件以上あり 1 件も残らないときは、長さの上限なら truncated、ほかは schema と判定する", () => {
  const bad = JSON.stringify([{ ...candidate, kind: "unknown" }]);
  expect(parseExtraction(bad, 1, 3, "length")).toEqual({
    kind: "failure",
    failureKind: "truncated",
    detail: "0.kind invalid_value",
  });
  expect(parseExtraction(bad, 1, 3, "stop")).toEqual({
    kind: "failure",
    failureKind: "schema",
    detail: "0.kind invalid_value",
  });
});

it("終了理由が長さの上限でも候補が 1 件以上残れば保存し、空の配列は成功として 0 件を返す", () => {
  expect(parseExtraction(JSON.stringify([candidate]), 1, 3, "length")).toEqual({
    kind: "ok",
    candidates: [candidate],
    dropped: 0,
    detail: null,
  });
  expect(parseExtraction("[]", 1, 3, "stop")).toEqual({
    kind: "ok",
    candidates: [],
    dropped: 0,
    detail: null,
  });
});

it("（US-089）教訓を拾う AI に渡すレビュー指摘の行は項目を切らず全文で入れ、改行を空白にし、空の項目を省いて 1 件ずつ並べる", () => {
  const long = {
    severity: "high",
    category: "c".repeat(101),
    file: "f".repeat(501),
    line: 3,
    summary: "s".repeat(501),
    impact: "i".repeat(501),
    evidence: "e".repeat(2001),
    fix_hint: { approach: "a".repeat(1001), sites: ["x"], risks: "r" },
    origin: "o".repeat(51),
    recurrence_of: "前回の指摘",
  };
  const plain = {
    severity: "decision",
    category: "code-quality",
    file: "src/a.ts",
    line: 7,
    summary: "二行\nの指摘",
    impact: "壊れる",
    origin: "scope",
  };
  const noLine = {
    severity: "medium",
    category: "test-quality",
    file: "docs/a.md",
    summary: "短い",
    impact: "影響",
    evidence: "根拠",
    fix_hint: { approach: "直す" },
  };
  const prompt = extractionPrompt({ projectName: "在庫", kind: "chat" }, null, [
    { seq: 1, type: "user_message", payload: { origin: "developer", text: "レビューして" } },
    {
      seq: 2,
      type: "tool_use",
      payload: {
        tool_use_id: "t1",
        name: "mcp__mantra__report_review_findings",
        input: { findings: [long, plain, noLine] },
        parent_tool_use_id: null,
      },
    },
    { seq: 3, type: "tool_result", payload: { tool_use_id: "t1", is_error: false } },
  ]);
  expect(prompt.split("会話の本文\n").at(-1)).toBe(
    [
      "1 user_message レビューして",
      `2 review_finding high ${"c".repeat(101)} ${"f".repeat(501)}:3 summary: ${"s".repeat(501)} — impact: ${"i".repeat(501)} — evidence: ${"e".repeat(2001)} — fix: ${"a".repeat(1001)} — origin: ${"o".repeat(51)}`,
      "2 review_finding decision code-quality src/a.ts:7 summary: 二行 の指摘 — impact: 壊れる — origin: scope",
      "2 review_finding medium test-quality docs/a.md summary: 短い — impact: 影響 — evidence: 根拠 — fix: 直す",
    ].join("\n"),
  );
});

it("（US-089）会話の本文が 200,000 文字を超えても、レビュー指摘の行は古いものも含めて全文で残し、記録の番号の順に並べる", () => {
  const oldEvidence = "a".repeat(2001);
  const newEvidence = "b".repeat(2001);
  const oldFinding = {
    severity: "high",
    category: "code-quality",
    file: "src/old.ts",
    line: 2,
    summary: "古い指摘",
    impact: "古い影響",
    evidence: oldEvidence,
  };
  const newFinding = {
    severity: "medium",
    category: "test-quality",
    file: "src/new.ts",
    line: 5,
    summary: "新しい指摘",
    impact: "新しい影響",
    evidence: newEvidence,
  };
  const prompt = extractionPrompt({ projectName: "在庫", kind: "chat" }, null, [
    { seq: 1, type: "user_message", payload: { origin: "developer", text: "最初の発言" } },
    {
      seq: 2,
      type: "tool_use",
      payload: {
        tool_use_id: "t1",
        name: "mcp__mantra__report_review_findings",
        input: { findings: [oldFinding] },
        parent_tool_use_id: null,
      },
    },
    { seq: 3, type: "tool_result", payload: { tool_use_id: "t1", is_error: false } },
    { seq: 4, type: "assistant_text", payload: { text: "中".repeat(200000) } },
    {
      seq: 5,
      type: "tool_use",
      payload: {
        tool_use_id: "t2",
        name: "mcp__mantra__report_review_findings",
        input: { findings: [newFinding] },
        parent_tool_use_id: null,
      },
    },
    { seq: 6, type: "tool_result", payload: { tool_use_id: "t2", is_error: false } },
    { seq: 7, type: "assistant_text", payload: { text: "終わり" } },
  ]);
  const head = "1 user_message 最初の発言";
  const marker = "（中略）";
  const prefix = "4 assistant_text ";
  const last = "7 assistant_text 終わり";
  const fill = 200000 - head.length - marker.length - prefix.length - last.length - 3;
  expect(prompt.split("会話の本文\n").at(-1)).toBe(
    [
      head,
      `2 review_finding high code-quality src/old.ts:2 summary: 古い指摘 — impact: 古い影響 — evidence: ${oldEvidence}`,
      marker,
      prefix + "中".repeat(fill),
      `5 review_finding medium test-quality src/new.ts:5 summary: 新しい指摘 — impact: 新しい影響 — evidence: ${newEvidence}`,
      last,
    ].join("\n"),
  );
});

it("（US-089）失敗したツール呼び出し・結果が無い呼び出し・サブエージェントの呼び出し・形に合わない指摘は教訓を拾う AI に渡さない", () => {
  const valid = {
    severity: "medium",
    category: "test-quality",
    file: "src/a.ts",
    line: 1,
    summary: "有効",
    impact: "壊れる",
  };
  const prompt = extractionPrompt({ projectName: "在庫", kind: "chat" }, null, [
    { seq: 1, type: "user_message", payload: { origin: "developer", text: "レビューして" } },
    {
      seq: 2,
      type: "tool_use",
      payload: {
        tool_use_id: "t1",
        name: "mcp__mantra__report_review_findings",
        input: { findings: [valid] },
        parent_tool_use_id: null,
      },
    },
    {
      seq: 3,
      type: "tool_result",
      payload: { tool_use_id: "t1", is_error: true, content: "入力が合いません。" },
    },
    {
      seq: 4,
      type: "tool_use",
      payload: {
        tool_use_id: "t2",
        name: "mcp__mantra__report_review_findings",
        input: { findings: [valid] },
        parent_tool_use_id: null,
      },
    },
    {
      seq: 5,
      type: "tool_use",
      payload: {
        tool_use_id: "t3",
        name: "mcp__mantra__report_review_findings",
        input: { findings: [valid] },
        parent_tool_use_id: "sub-1",
      },
    },
    { seq: 6, type: "tool_result", payload: { tool_use_id: "t3", is_error: false } },
    {
      seq: 7,
      type: "tool_use",
      payload: {
        tool_use_id: "t4",
        name: "mcp__mantra__report_review_findings",
        input: {
          findings: [
            valid,
            { ...valid, severity: "low" },
            { severity: "high", category: "c", file: "f", impact: "i" },
          ],
        },
        parent_tool_use_id: null,
      },
    },
    { seq: 8, type: "tool_result", payload: { tool_use_id: "t4", is_error: false } },
  ]);
  expect(prompt.split("会話の本文\n").at(-1)).toBe(
    [
      "1 user_message レビューして",
      "3 tool_error mcp__mantra__report_review_findings: 入力が合いません。",
      "7 review_finding medium test-quality src/a.ts:1 summary: 有効 — impact: 壊れる",
    ].join("\n"),
  );
});

it("（US-089）まとめる AI の出力に JSON 配列の前後の説明やコードの囲みがあるときは外して読む", () => {
  const group = [{ id: "a", projectId: "p", kind: "scope" }] as const;
  const {
    seqFrom: _from,
    seqTo: _to,
    flagged: _flagged,
    urgency: _urgency,
    note: _note,
    ...fields
  } = candidate;
  const action = { op: "create", candidates: ["a"], ...fields } as const;
  const text = "まとめました。\n```json\n" + JSON.stringify([action]) + "\n```\n";
  expect(validateConsolidation(text, group, [])._unsafeUnwrap()).toEqual([action]);
});
