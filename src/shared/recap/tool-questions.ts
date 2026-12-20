import { z } from "zod";

export const askDeveloperInput = {
  questions: z
    .array(z.object({ text: z.string().min(1).max(2000) }))
    .min(1)
    .max(20),
};

export type QuestionToolUse = {
  tool_use_id: string;
  name: string;
  input: unknown;
  parent_tool_use_id: string | null;
};
export type QuestionToolResult = { tool_use_id: string; is_error: boolean };

const askDeveloperSchema = z.object(askDeveloperInput);

export function toolQuestionTexts(use: Omit<QuestionToolUse, "tool_use_id">): string[] | null {
  if (use.parent_tool_use_id !== null) return null;
  if (use.name === "mcp__mantra__ask_developer") {
    const parsed = askDeveloperSchema.safeParse(use.input);
    return parsed.success ? parsed.data.questions.map(({ text }) => text) : null;
  }
  return null;
}

export function receivedQuestions(use: QuestionToolUse, result: QuestionToolResult): string[] {
  if (use.tool_use_id !== result.tool_use_id || result.is_error) return [];
  return toolQuestionTexts(use) ?? [];
}
