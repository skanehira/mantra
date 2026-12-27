import { z } from "zod";

export const answerMessagePrefix = "開発者の回答:";

const imageLocationSchema = z
  .string({ error: "画像の場所は文字列で指定してください。" })
  .min(1, "画像の場所は空にできません。")
  .max(2000, "画像の場所は 1 行 2,000 字までにしてください。")
  .refine((value) => !/[\r\n]/.test(value), "画像の場所は改行を含まない 1 行にしてください。");

const optionSchema = z.object(
  {
    label: z
      .string()
      .min(1, "選択肢の label は 1〜100 字にしてください。")
      .max(100, "選択肢の label は 1〜100 字にしてください。")
      .refine(
        (value) => !/[\r\n]/.test(value),
        "選択肢の label は改行を含まない 1 行にしてください。",
      ),
    description: z
      .string()
      .max(500, "選択肢の description は 500 字までにしてください。")
      .refine(
        (value) => !/[\r\n]/.test(value),
        "選択肢の description は改行を含まない 1 行にしてください。",
      )
      .optional(),
    recommended: z
      .boolean({ error: "recommended は true か false で指定してください。" })
      .optional(),
    images: z
      .array(imageLocationSchema, { error: "選択肢の images は画像の場所の配列にしてください。" })
      .optional(),
  },
  {
    error: "選択肢は label と省略できる description・recommended・images を持つ形にしてください。",
  },
);

const askDeveloperQuestionSchema = z
  .object(
    {
      text: z
        .string()
        .min(1, "質問の text は 1〜2,000 字にしてください。")
        .max(2000, "質問の text は 1〜2,000 字にしてください。"),
      images: z
        .array(imageLocationSchema, { error: "質問の images は画像の場所の配列にしてください。" })
        .optional(),
      options: z
        .array(optionSchema, { error: "options は 1〜20 件の配列にしてください。" })
        .min(1, "options は 1〜20 件にしてください。")
        .max(20, "options は 1〜20 件にしてください。")
        .optional(),
      multi_select: z
        .boolean({ error: "multi_select は true か false で指定してください。" })
        .optional(),
    },
    {
      error: "各質問は text と省略できる images・options・multi_select を持つ形にしてください。",
    },
  )
  .superRefine((value, context) => {
    const recommended = value.options?.filter((option) => option.recommended === true).length ?? 0;
    if (recommended > 1)
      context.addIssue({
        code: "custom",
        path: ["options"],
        message: "recommended は 1 問に 1 つまでにしてください。",
      });
    if (value.multi_select === true && (value.options === undefined || value.options.length === 0))
      context.addIssue({
        code: "custom",
        path: ["multi_select"],
        message: "multi_select は options があるときだけ true にしてください。",
      });
    const imageCount =
      (value.images?.length ?? 0) +
      (value.options ?? []).reduce((count, option) => count + (option.images?.length ?? 0), 0);
    if (imageCount > 20)
      context.addIssue({
        code: "custom",
        path: ["images"],
        message: "質問と選択肢の画像は 1 問に 20 枚までにしてください。",
      });
  });

export const askDeveloperInput = {
  questions: z
    .array(askDeveloperQuestionSchema, {
      error: "questions には 1〜20 件の質問を入れてください。",
    })
    .min(1, "questions には 1〜20 件の質問を入れてください。")
    .max(20, "questions には 1〜20 件の質問を入れてください。"),
};

export const askDeveloperInputSchema = z.strictObject(askDeveloperInput);
export type AskDeveloperInput = z.infer<typeof askDeveloperInputSchema>;
export type AskDeveloperQuestionInput = AskDeveloperInput["questions"][number];

export type QuestionRecordQuestion = {
  question: string;
  header: string;
  options: {
    label: string;
    description: string;
    recommended?: boolean;
    images?: string[];
  }[];
  multi_select: boolean;
  images?: string[];
};

export function askDeveloperQuestions(input: AskDeveloperInput): QuestionRecordQuestion[] {
  return input.questions.map((question) => ({
    question: question.text,
    header: "",
    options: (question.options ?? []).map((option) => ({
      label: option.label,
      description: option.description ?? "",
      ...(option.recommended ? { recommended: true } : {}),
      ...(option.images?.length ? { images: option.images } : {}),
    })),
    multi_select: question.options ? (question.multi_select ?? false) : false,
    ...(question.images?.length ? { images: question.images } : {}),
  }));
}

export function askDeveloperInputErrorMessage(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "questions には 1〜20 件の質問を入れてください。";
  if (issue.code === "unrecognized_keys")
    return "questions のほかに余分な項目があります。questions だけを渡してください。";
  return issue.message;
}

export type QuestionToolUse = {
  tool_use_id: string;
  name: string;
  input: unknown;
  parent_tool_use_id: string | null;
};
export type QuestionToolResult = {
  tool_use_id: string;
  is_error: boolean;
  content?: string;
  question_answer?: true;
};

const legacyAskDeveloperSchema = z.object({
  questions: z.array(z.object({ text: z.string() })).min(1),
});
const legacyReportNeedsHumanSchema = z.object({
  questions: z
    .array(
      z.object({
        text: z.string(),
        options: z.array(z.string()).optional(),
      }),
    )
    .min(1),
});

function isQuestionToolName(name: string): boolean {
  return name === "mcp__mantra__ask_developer" || name === "mcp__mantra__report_needs_human";
}

export function isQuestionToolUse(use: Omit<QuestionToolUse, "tool_use_id">): boolean {
  return use.parent_tool_use_id === null && isQuestionToolName(use.name);
}

export function legacyQuestionTexts(use: Omit<QuestionToolUse, "tool_use_id">): string[] | null {
  if (!isQuestionToolUse(use)) return null;
  if (use.name === "mcp__mantra__ask_developer") {
    const parsed = legacyAskDeveloperSchema.safeParse(use.input);
    return parsed.success ? parsed.data.questions.map(({ text }) => text) : null;
  }
  const parsed = legacyReportNeedsHumanSchema.safeParse(use.input);
  if (!parsed.success) return null;
  return parsed.data.questions.map(({ text, options }) =>
    options?.length ? [text, "", ...options.map((option) => `- ${option}`)].join("\n") : text,
  );
}

export function isNewFormatQuestionResult(
  result: Pick<QuestionToolResult, "is_error" | "content" | "question_answer">,
): boolean {
  if (result.is_error) return false;
  if (result.question_answer === true) return true;
  return typeof result.content === "string" && result.content.startsWith(answerMessagePrefix);
}

export type QuestionCallDisplay = { format: "new" } | { format: "old"; texts: string[] };

export function questionCallDisplay(
  use: QuestionToolUse,
  result: Pick<
    QuestionToolResult,
    "tool_use_id" | "is_error" | "content" | "question_answer"
  > | null,
): QuestionCallDisplay | null {
  if (!isQuestionToolUse(use) || result === null || result.is_error) return null;
  if (result.tool_use_id !== use.tool_use_id) return null;
  if (isNewFormatQuestionResult(result)) return { format: "new" };
  const texts = legacyQuestionTexts(use);
  return texts ? { format: "old", texts } : null;
}

function containsRecommended(text: string | undefined): boolean {
  if (!text) return false;
  return /推奨|recommended/i.test(text.replaceAll("非推奨", ""));
}

export function optionRecommended(option: {
  label: string;
  description?: string;
  recommended?: boolean;
}): boolean {
  return (
    option.recommended === true ||
    containsRecommended(option.label) ||
    containsRecommended(option.description)
  );
}

export function optionShowsRecommendedMark(option: {
  label: string;
  description?: string;
  recommended?: boolean;
}): boolean {
  return optionRecommended(option) && !containsRecommended(option.label);
}

function stripLeadingSymbol(label: string): string {
  return label.replace(/^\s*[A-Z]\s*(?:[（(][^）)]*[）)])?\s*[.:：．)）]\s*/, "").trimStart();
}

export function optionSymbol(index: number): string {
  return String.fromCharCode(65 + index);
}

export function optionDisplayName(
  option: { label: string; description?: string; recommended?: boolean },
  index: number,
): string {
  const name = stripLeadingSymbol(option.label);
  const mark = optionShowsRecommendedMark(option) ? " 推奨" : "";
  return `${optionSymbol(index)}. ${name}${mark}`;
}
