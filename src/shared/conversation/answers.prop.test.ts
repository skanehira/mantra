import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import type { ConversationEvent } from "../events";
import { formatAnswer, formatAnswerMessage, sameAnswers, writtenAnswerText } from "./answers";

const answer = fc.record({
  choices: fc.array(fc.string()),
  text: fc.option(fc.string(), { nil: null }),
  images: fc.array(fc.string(), { maxLength: 3 }),
});
const draft = fc.dictionary(fc.nat({ max: 20 }).map(String), answer, { minKeys: 1 });

test.prop([draft])("同じ回答を読み直した場合は送信確認を使える", (saved) => {
  const reread = Object.fromEntries(
    Object.entries(saved)
      .reverse()
      .map(([index, { choices, text, images }]) => [
        index,
        { text, choices: [...choices], images: [...images] },
      ]),
  );
  expect(sameAnswers(saved, reread)).toBe(true);
});

test.prop([draft, fc.nat()])("どの質問の文章が変わっても送信確認が必要になる", (saved, offset) => {
  const indices = Object.keys(saved);
  const index = indices[offset % indices.length]!;
  const original = saved[index]!;
  const changed = { ...saved, [index]: { ...original, text: `${original.text ?? ""}追記` } };
  expect(sameAnswers(saved, changed)).toBe(false);
});

test.prop([draft, fc.nat()])(
  "同じ回答でも質問番号が移れば送信確認が必要になる",
  (saved, offset) => {
    const indices = Object.keys(saved);
    const index = indices[offset % indices.length]!;
    const { [index]: moved, ...other } = saved;
    const newIndex = String(Math.max(...indices.map(Number)) + 1);
    expect(sameAnswers(saved, { ...other, [newIndex]: moved! })).toBe(false);
  },
);

test.prop([draft, fc.nat()])("選択肢が変われば送信確認が必要になる", (saved, offset) => {
  const indices = Object.keys(saved);
  const index = indices[offset % indices.length]!;
  const original = saved[index]!;
  const choices = original.choices.length
    ? original.choices.map((choice, position) => (position === 0 ? choice + "追記" : choice))
    : ["追加した選択肢"];
  expect(sameAnswers(saved, { ...saved, [index]: { ...original, choices } })).toBe(false);
});

test("画像の枚数や並びが変われば送信確認が必要になる", () => {
  const saved = { "0": { choices: [], text: null, images: ["a", "b"] } };
  expect({
    same: sameAnswers(saved, { "0": { choices: [], text: null, images: ["a", "b"] } }),
    reordered: sameAnswers(saved, { "0": { choices: [], text: null, images: ["b", "a"] } }),
    fewer: sameAnswers(saved, { "0": { choices: [], text: null, images: ["a"] } }),
    more: sameAnswers(saved, { "0": { choices: [], text: null, images: ["a", "b", "c"] } }),
    missing: sameAnswers(saved, { "0": { choices: [], text: null } }),
  }).toEqual({ same: true, reordered: false, fewer: false, more: false, missing: false });
});

test("画像が無い回答は、images を省いても空の配列でも同じ回答として扱う", () => {
  expect(
    sameAnswers(
      { "0": { choices: ["A"], text: "文" } },
      { "0": { choices: ["A"], text: "文", images: [] } },
    ),
  ).toBe(true);
});

const questionPayload = (
  count: number,
): Extract<ConversationEvent, { type: "question" }>["payload"] => ({
  request_id: "q",
  questions: Array.from({ length: count }, (_, index) => ({
    question: `質問${index + 1}`,
    header: "",
    options: [],
    multi_select: false,
  })),
});

test("画像だけの回答は (画像 <n> 枚) の文にし、選択肢や文があればそちらを答える", () => {
  const payload = questionPayload(4);
  expect(
    formatAnswer(payload, {
      "0": { choices: [], text: null, images: ["a", "b"] },
      "1": { choices: ["A"], text: null, images: ["a"] },
      "2": { choices: [], text: "文", images: ["a"] },
      "3": { choices: ["A"], text: "文", images: ["a"] },
    }),
  ).toEqual(["(画像 2 枚)", "A", "文", "A: 文"]);
});

test("選択肢も文も画像も無い回答は (開発者は答えなかった) にする", () => {
  const payload = questionPayload(2);
  expect(
    formatAnswer(payload, {
      "0": { choices: [], text: null },
      "1": { choices: [], text: null, images: [] },
    }),
  ).toEqual(["(開発者は答えなかった)", "(開発者は答えなかった)"]);
});

test("秘密の回答は画像があっても文を (秘密の回答) に伏せる", () => {
  const payload = { ...questionPayload(1), secret: [0] };
  expect(
    formatAnswerMessage(payload, {
      "0": { choices: [], text: null, images: ["a"] },
    }),
  ).toBe("Q: 質問1\nA: (秘密の回答)");
});

const writtenChar = fc.constantFrom("a", "B", "1", "あ", "漢", "-", "_");
const writtenWord = fc
  .array(writtenChar, { minLength: 1, maxLength: 300 })
  .map((chars) => chars.join(""));
const lineBreak = fc.constantFrom("\n", "\r\n", "\r");
const edgeSpace = fc.array(fc.constantFrom(" ", "\t", "　"), { maxLength: 3 });

test.prop([
  edgeSpace,
  fc.array(fc.tuple(writtenWord, lineBreak), { minLength: 1, maxLength: 4 }),
  fc.option(writtenWord, { nil: null }),
  edgeSpace,
])(
  "自由記述の文は前後の空白を除き、改行を 1 つずつ空白 1 つに置き換え、全文を返す",
  (lead, parts, tail, trail) => {
    const text = `${lead.join("")}${parts.map(([word, breakChar]) => `${word}${breakChar}`).join("")}${tail ?? ""}${trail.join("")}`;
    const words = parts.map(([word]) => word).join(" ");
    expect(writtenAnswerText(text)).toBe(tail === null ? words : `${words} ${tail}`);
  },
);

test.prop([fc.array(fc.constantFrom(" ", "\t", "\n", "\r", "　"), { maxLength: 10 })])(
  "空か空白だけの自由記述の文は空の文字にする",
  (chars) => {
    expect({
      text: writtenAnswerText(chars.join("")),
      nil: writtenAnswerText(null),
      missing: writtenAnswerText(undefined),
    }).toEqual({ text: "", nil: "", missing: "" });
  },
);

test("連続する改行も 1 つずつ空白 1 つに置き換える", () => {
  expect(writtenAnswerText("a\n\nb\r\n\r\nc")).toBe("a  b  c");
});
