export const improvementToolNames = [
  "improvement_list",
  "improvement_view",
  "improvement_adopt",
  "improvement_reject",
  "improvement_round",
] as const;

export function isImprovementToolName(name: string): boolean {
  return (improvementToolNames as readonly string[]).includes(name);
}

export const improvementThreadRefusal =
  "この会話では改善案を扱えません。開発者が始めた会話で使ってください。";

export const improvementSubagentRefusal =
  "サブエージェントからは改善案を扱えません。この会話の主の AI から呼んでください。";
