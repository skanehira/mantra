import { expect, it } from "vite-plus/test";
import { parseExtraction, validateConsolidation } from "./lessons";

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
