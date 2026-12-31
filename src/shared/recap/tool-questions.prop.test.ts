import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { questionsSchema } from "../events";
import {
  askDeveloperQuestions,
  questionCallDisplay,
  type QuestionToolResult,
  type QuestionToolUse,
} from "./tool-questions";

const text = fc.string({ minLength: 1, maxLength: 40 });
const toolUseId = fc.string({ minLength: 1, maxLength: 8 });

const legacyAskDeveloper = fc
  .tuple(fc.array(text, { minLength: 1, maxLength: 20 }), toolUseId)
  .map(([texts, id]) => ({
    use: {
      tool_use_id: id,
      name: "mcp__mantra__ask_developer",
      input: {
        questions: texts.map((value, index) =>
          index === 0 ? { q: "Q1", text: value } : { text: value },
        ),
        extra: true,
      },
      parent_tool_use_id: null,
    } satisfies QuestionToolUse,
    result: {
      tool_use_id: id,
      is_error: false,
      content: "開発者に渡しました。答えは、この会話への発言で届きます。",
    } satisfies QuestionToolResult,
    expected: texts,
  }));

test.prop([legacyAskDeveloper])(
  "旧形式の ask_developer は、名前が合い、サブエージェントでなく、成功した固定の戻り文なら、渡された質問を 1 件ずつ読む",
  ({ use, result, expected }) => {
    expect(questionCallDisplay(use, result)).toEqual({ format: "old", texts: expected });
  },
);

const newFormat = fc
  .tuple(
    fc.array(
      fc.record({
        text,
        options: fc.option(
          fc.array(
            fc.record({
              label: text,
              description: fc.option(text, { nil: undefined }),
              recommended: fc.boolean(),
            }),
            { minLength: 1, maxLength: 4 },
          ),
          { nil: undefined },
        ),
        multi_select: fc.boolean(),
      }),
      { minLength: 1, maxLength: 4 },
    ),
    toolUseId,
    fc.boolean(),
  )
  .map(([questions, id, useFlag]) => ({
    use: {
      tool_use_id: id,
      name: "mcp__mantra__ask_developer",
      input: { questions },
      parent_tool_use_id: null,
    } satisfies QuestionToolUse,
    result: {
      tool_use_id: id,
      is_error: false,
      ...(useFlag
        ? { question_answer: true as const }
        : { content: "開発者の回答:\nQ: 問い\nA: 答え" }),
    } satisfies QuestionToolResult,
  }));

test.prop([newFormat])(
  "新形式の ask_developer は、成功した結果の本文が「開発者の回答:」で始まるか印が付いていれば、入力の形に関係なく新形式として読む",
  ({ use, result }) => {
    expect(questionCallDisplay(use, result)).toEqual({ format: "new" });
  },
);

type Case = { use: QuestionToolUse; result: QuestionToolResult };
const broken = fc.oneof(
  toolUseId.map((other) => ({ use, result }: Case) => ({
    use,
    result: { ...result, tool_use_id: `${use.tool_use_id}${other}` },
  })),
  fc
    .constantFrom(
      "mcp__mantra__report_conversation_stage",
      "ask_developer",
      "mcp__other__ask_developer",
      "Bash",
    )
    .map((name) => ({ use, result }: Case) => ({ use: { ...use, name }, result })),
  toolUseId.map((parent) => ({ use, result }: Case) => ({
    use: { ...use, parent_tool_use_id: parent },
    result,
  })),
  fc.constant(({ use, result }: Case) => ({ use, result: { ...result, is_error: true } })),
  fc
    .constantFrom<unknown>(
      null,
      {},
      { questions: [] },
      { questions: [{ text: 1 }] },
      { questions: "問い" },
    )
    .map((input) => ({ use, result }: Case) => ({ use: { ...use, input }, result })),
);

test.prop([legacyAskDeveloper, broken])(
  "旧形式の条件のどれかを満たさないと、質問を 1 件も読まない",
  (valid, breakCase) => {
    const { use, result } = breakCase(valid);
    expect(questionCallDisplay(use, result)).toBeNull();
  },
);

test.prop([fc.array(text, { minLength: 1, maxLength: 5 }), toolUseId])(
  "report_needs_human の保存済みの記録は、選択肢を箇条の行にして読む",
  (texts, id) => {
    const use: QuestionToolUse = {
      tool_use_id: id,
      name: "mcp__mantra__report_needs_human",
      input: {
        number: 1,
        questions: texts.map((value) => ({ text: value, options: ["A", "B"] })),
        summary: "確認",
      },
      parent_tool_use_id: null,
    };
    expect(
      questionCallDisplay(use, { tool_use_id: id, is_error: false, content: "渡しました" }),
    ).toEqual({
      format: "old",
      texts: texts.map((value) => `${value}\n\n- A\n- B`),
    });
  },
);

test.prop([
  fc.array(
    fc.record({
      text,
      images: fc.option(fc.array(text, { minLength: 0, maxLength: 3 }), { nil: undefined }),
      options: fc.option(
        fc.array(
          fc.record({
            label: text,
            description: fc.option(text, { nil: undefined }),
            recommended: fc.option(fc.boolean(), { nil: undefined }),
            images: fc.option(fc.array(text, { minLength: 0, maxLength: 3 }), { nil: undefined }),
          }),
          { minLength: 1, maxLength: 4 },
        ),
        { nil: undefined },
      ),
      multi_select: fc.option(fc.boolean(), { nil: undefined }),
    }),
    { minLength: 1, maxLength: 5 },
  ),
])("ask_developer の入力を question の記録の質問に写す", (questions) => {
  const record = askDeveloperQuestions({ questions });
  expect(questionsSchema.parse(record)).toStrictEqual(record);
  expect(record).toEqual(
    questions.map((question) => ({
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
    })),
  );
});
