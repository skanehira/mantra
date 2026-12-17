import type { Agent } from "../../../../shared/agent";

export function harnessInstructions(
  harness: { name: string; path?: string } | null,
  agent: Agent = "claude",
): string {
  if (!harness)
    return "指示や手順が指すスキル (dev-triage、dev-impl など) が接頭辞の無い名前で見つからないときは、名前の前にプラグインの名前の付いた同じ名前のスキル (harness:dev-triage など) を使ってください。";
  const { name, path } = harness;
  if (agent === "dsh")
    return `このセッションには、ハーネス ${name} のスキルを読み込んでいます。
- スキルは接頭辞の無い名前 (dev-triage、dev-impl など) で使ってください。${name}: の付いた名前はありません。
- スキルの置き場所は ${path}/skills です。
- 指示が「Skill ツール」と書いていたら、skill ツールを使ってください。`;
  return `このセッションには、ハーネスのプラグイン ${name} を読み込んでいます。
- 指示や手順が、スキルやサブエージェントを接頭辞の無い名前 (dev-triage、dev-impl、review-impl など) で指していても、${name}: の付いた同じ名前のもの (${name}:dev-triage など) を使ってください。
- ${name}: の付いたものが無いときだけ、接頭辞の無い名前のものを使ってください。`;
}
