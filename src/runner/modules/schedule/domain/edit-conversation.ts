export const editConversationTitleMaxLength = 100;
export const editConversationTitleSuffix = " の編集";

export function editConversationTitle(title: string): string {
  const chars = Array.from(title);
  const suffixLength = Array.from(editConversationTitleSuffix).length;
  const prefix =
    chars.length + suffixLength <= editConversationTitleMaxLength
      ? title
      : chars.slice(0, editConversationTitleMaxLength - suffixLength).join("");
  return `${prefix}${editConversationTitleSuffix}`;
}

export function editConversationInstruction(task: { id: string; title: string }): string {
  return `この会話は定期タスク「${task.title}」(id: ${task.id}) の編集のための会話です。タスクの内容は mcp__mantra__schedule_view、変更は mcp__mantra__schedule_edit で保存できます。`;
}

export function editConversationInstructions(
  tasks: readonly { id: string; title: string }[],
): string {
  return tasks.map(editConversationInstruction).join("\n");
}
