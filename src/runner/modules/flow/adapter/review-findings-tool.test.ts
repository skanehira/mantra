import { expect, it } from "vite-plus/test";
import { AppToolRegistry } from "../../conversation/usecase/app-tool-registry";
import { registerReviewFindingsTool } from "./review-findings-tool";

const finding = {
  severity: "high",
  category: "code-quality",
  file: "src/a.ts",
  line: 12,
  summary: "同じ形の箇所の走査が漏れている",
  impact: "同じ不具合が別の箇所に残る",
  evidence: "別の箇所に同じ条件が残っていた",
  fix_hint: { approach: "同じ形の箇所を全部確かめる", sites: ["src/b.ts:3"], risks: "ない" },
  origin: "scope",
  recurrence_of: "前回の指摘",
} as const;
const { category: _category, ...withoutCategory } = finding;

function fixture(kind: "chat" | "thread" | null = "chat") {
  const registry = new AppToolRegistry();
  registerReviewFindingsTool(registry, {
    conversation: () => (kind === null ? null : { kind }),
  });
  const tool = registry.all("chat").find((entry) => entry.name === "report_review_findings")!;
  const invoke = (input: unknown) => tool.handler(input, { conversationId: "c1", projectId: "p" });
  return { registry, tool, invoke };
}

it("（US-089）正しい指摘の配列を渡すと記録しましたと返し、開発者が始めた会話にだけ許可の確認なしで渡す", async () => {
  const f = fixture();
  const severities = ["high", "medium", "decision", "preexisting"] as const;
  expect(
    await f.invoke({
      findings: [
        ...severities.map((severity) => ({ ...finding, severity })),
        { ...finding, line: 0, extra: "無視する項目" },
      ],
    }),
  ).toEqual({
    text: "記録しました",
    isError: false,
  });
  expect(
    f.registry.all("chat").map((entry) => [entry.name, entry.alwaysLoad, entry.autoAllow]),
  ).toEqual([["report_review_findings", true, true]]);
  expect(f.registry.all("thread")).toEqual([]);
});

it("（US-089）指摘の件数は 100 件ちょうどを受け付け、101 件は分けて呼ぶよう断る", async () => {
  const f = fixture();
  const hundred = Array.from({ length: 100 }, () => finding);
  expect(await f.invoke({ findings: hundred })).toEqual({ text: "記録しました", isError: false });
  expect(await f.invoke({ findings: [...hundred, finding] })).toEqual({
    text: "findings は 1 回に 100 件までです。分けて呼んでください。",
    isError: true,
  });
});

it.each([
  ["0 件", { findings: [] }, "findings が 0 件です。指摘があるときだけ呼んでください。"],
  ["findings が配列でない", { findings: finding }, "findings は指摘の配列で指定してください。"],
  ["findings が無い", {}, "findings は指摘の配列で指定してください。"],
  [
    "findings 以外の項目がある",
    { findings: [finding], extra: 1 },
    "findings 以外の項目 (extra) は指定できません。findings 配列だけを渡してください。",
  ],
  ["オブジェクトでない", [], "findings 配列だけを持つオブジェクトで渡してください。"],
  ["null", null, "findings 配列だけを持つオブジェクトで渡してください。"],
] as const)(
  "（US-089）findings の入力が %s のときは断り、何が合わないかを返す",
  async (_, input, text) => {
    expect(await fixture().invoke(input)).toEqual({ text, isError: true });
  },
);

it.each([
  [
    "severity が値の外",
    { ...finding, severity: "low" },
    "findings[0].severity は high・medium・decision・preexisting のどれかにしてください。直して渡し直してください。",
  ],
  [
    "summary が空",
    { ...finding, summary: "" },
    "findings[0].summary は空でない文字列で指定してください。直して渡し直してください。",
  ],
  [
    "category が無い",
    withoutCategory,
    "findings[0].category は空でない文字列で指定してください。直して渡し直してください。",
  ],
  [
    "line が負の数",
    { ...finding, line: -1 },
    "findings[0].line は 0 以上の整数で指定してください。直して渡し直してください。",
  ],
  [
    "line が整数でない",
    { ...finding, line: 1.5 },
    "findings[0].line は 0 以上の整数で指定してください。直して渡し直してください。",
  ],
  [
    "fix_hint が approach を持たない",
    { ...finding, fix_hint: {} },
    "findings[0].fix_hint.approach は空でない文字列で指定してください。直して渡し直してください。",
  ],
  [
    "fix_hint がオブジェクトでない",
    { ...finding, fix_hint: "直す" },
    "findings[0].fix_hint は approach を持つオブジェクトで指定してください。直して渡し直してください。",
  ],
  [
    "evidence が文字列でない",
    { ...finding, evidence: 1 },
    "findings[0].evidence は文字列で指定してください。直して渡し直してください。",
  ],
] as const)(
  "（US-089）指摘の項目が合わないとき (%s) は、どの項目が合わないかを返す",
  async (_, bad, text) => {
    expect(await fixture().invoke({ findings: [bad] })).toEqual({ text, isError: true });
  },
);

it.each(["thread", null] as const)("（US-089）スレッド (%s) からの呼び出しは断る", async (kind) => {
  expect(await fixture(kind).invoke({ findings: [finding] })).toEqual({
    text: "この会話ではレビュー指摘を記録できません。開発者が始めた会話で使ってください。",
    isError: true,
  });
});
