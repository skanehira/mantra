export function harnessInstructions(harness: { name: string } | null): string {
  if (!harness) return "";
  const { name } = harness;
  return `このセッションには、ハーネスのプラグイン ${name} を読み込んでいます。
- 指示や手順が、スキルやサブエージェントを接頭辞の無い名前 (dev-triage、dev-impl、review-impl など) で指していても、${name}: の付いた同じ名前のもの (${name}:dev-triage など) を使ってください。
- ${name}: の付いたものが無いときだけ、接頭辞の無い名前のものを使ってください。`;
}
