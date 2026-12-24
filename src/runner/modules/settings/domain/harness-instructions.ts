const harnessName = "harness";

export function harnessInstructions(harness: { path: string } | null): string {
  if (!harness) return "";
  return `このセッションには、ハーネスのプラグイン ${harnessName} を読み込んでいます。
- 指示や手順が、スキルやサブエージェントを接頭辞の無い名前 (dev-triage、dev-impl、review-impl など) で指していても、${harnessName}: の付いた同じ名前のもの (${harnessName}:dev-triage など) を使ってください。
- ${harnessName}: の付いたものが無いときだけ、接頭辞の無い名前のものを使ってください。`;
}
