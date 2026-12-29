import { z } from "zod";
import type { AppToolRegistry } from "../../conversation/usecase/app-tool-registry";
import { reviewFindingSchema } from "../../../../shared/api/lessons";

const input = { findings: z.array(reviewFindingSchema) };
const recorded = { text: "記録しました", isError: false };
const threadRefusal =
  "この会話ではレビュー指摘を記録できません。開発者が始めた会話で使ってください。";
const fieldRules: Record<string, string> = {
  severity: "high・medium・decision・preexisting のどれかにしてください",
  category: "空でない文字列で指定してください",
  file: "空でない文字列で指定してください",
  line: "0 以上の整数で指定してください",
  summary: "空でない文字列で指定してください",
  impact: "空でない文字列で指定してください",
  evidence: "文字列で指定してください",
  fix_hint: "approach を持つオブジェクトで指定してください",
  origin: "文字列で指定してください",
  recurrence_of: "文字列で指定してください",
};
type Issue = { path: readonly PropertyKey[]; code: string };

function issueText(index: number, issue: Issue): string {
  const path = issue.path.join(".");
  if (path === "fix_hint.approach")
    return `findings[${index}].fix_hint.approach は空でない文字列で指定してください。直して渡し直してください。`;
  const field = typeof issue.path[0] === "string" ? issue.path[0] : "";
  const rule = fieldRules[field];
  if (rule)
    return `findings[${index}].${field} は${/^[A-Za-z0-9]/.test(rule) ? " " : ""}${rule}。直して渡し直してください。`;
  return `findings[${index}] の形が合いません (${path} ${issue.code})。直して渡し直してください。`;
}

function invalidInputText(value: unknown): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return "findings 配列だけを持つオブジェクトで渡してください。";
  const record = value as Record<string, unknown>;
  const extra = Object.keys(record).filter((key) => key !== "findings");
  if (extra.length > 0)
    return `findings 以外の項目 (${extra.join(", ")}) は指定できません。findings 配列だけを渡してください。`;
  if (!Array.isArray(record.findings)) return "findings は指摘の配列で指定してください。";
  if (record.findings.length === 0)
    return "findings が 0 件です。指摘があるときだけ呼んでください。";
  if (record.findings.length > 100)
    return "findings は 1 回に 100 件までです。分けて呼んでください。";
  for (const [index, finding] of record.findings.entries()) {
    const parsed = reviewFindingSchema.safeParse(finding);
    if (parsed.success) continue;
    return issueText(index, parsed.error.issues[0]!);
  }
  return null;
}

export function registerReviewFindingsTool(
  registry: Pick<AppToolRegistry, "register">,
  deps: { conversation: (id: string) => { kind: string } | null },
): void {
  registry.register(
    {
      name: "report_review_findings",
      description:
        "コードレビュー役の AI が返した指摘を会話の記録に残します。findings に 1〜100 件の指摘の配列を渡してください。周回ごとに 1 回、severity を問わずすべての指摘を渡し、指摘が 0 件なら呼ばないでください。サブエージェントからは呼ばず、この会話の主の AI が呼んでください。",
      input,
      alwaysLoad: true,
      autoAllow: true,
      async handler(value, context) {
        const conversation = deps.conversation(context.conversationId);
        if (!conversation || conversation.kind !== "chat")
          return { text: threadRefusal, isError: true };
        const error = invalidInputText(value);
        if (error !== null) return { text: error, isError: true };
        return recorded;
      },
    },
    ["chat"],
  );
}
