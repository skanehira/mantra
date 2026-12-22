import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  countOutputTokens,
  emptyOutputTokens,
  outputDecode,
  outputTokenTotal,
} from "./output-tokens";

const written = fc.array(
  fc.oneof(
    fc.string().map((text) => ({ kind: "text_delta" as const, text })),
    fc.nat({ max: 10000 }).map((characters) => ({ kind: "output_chars" as const, characters })),
  ),
);
test.prop([fc.array(fc.tuple(written, fc.nat({ max: 100000 })), { minLength: 1 }), written])(
  "確定した数が届いたメッセージは、文字数に関係なくその数で数える",
  (messages, last) => {
    let state = emptyOutputTokens;
    let at = 0;
    for (const [outputs, confirmed] of messages) {
      state = countOutputTokens(state, { kind: "message_start" }, at++);
      for (const output of outputs) state = countOutputTokens(state, output, at++);
      state = countOutputTokens(state, { kind: "message_usage", outputTokens: confirmed }, at++);
    }
    const total = messages.reduce((sum, [, confirmed]) => sum + confirmed, 0);
    expect(outputTokenTotal(state)).toBe(total);
    state = countOutputTokens(state, { kind: "message_start" }, at++);
    for (const output of last) state = countOutputTokens(state, output, at++);
    const characters = last.reduce(
      (sum, output) =>
        sum + (output.kind === "text_delta" ? Array.from(output.text).length : output.characters),
      0,
    );
    expect(outputTokenTotal(state)).toBe(total + Math.ceil(characters / 4));
  },
);

test.prop([
  fc.array(
    fc.oneof(
      fc.string().map((text) => ({ kind: "text_delta" as const, text })),
      fc.nat({ max: 10000 }).map((characters) => ({ kind: "output_chars" as const, characters })),
    ),
    { minLength: 1, maxLength: 30 },
  ),
  fc.integer({ min: 0, max: 1_000_000 }),
  fc.integer({ min: 0, max: 60_000 }),
])(
  "確定した材料のトークン数は文字数に関係なく確定した数になり、経過は最初のトークンから確定までの差になる",
  (outputs, startedAt, confirmedTokens) => {
    let state = countOutputTokens(emptyOutputTokens, { kind: "message_start" }, startedAt - 1);
    let firstAt: number | null = null;
    let at = startedAt;
    for (const output of outputs) {
      state = countOutputTokens(state, output, at);
      if (firstAt === null && outputTokenTotal(state) > 0) firstAt = at;
      at++;
    }
    state = countOutputTokens(state, { kind: "message_usage", outputTokens: confirmedTokens }, at);
    const material = outputDecode(state, at + 1000);
    if (firstAt === null) {
      expect(material).toBeNull();
      return;
    }
    expect(material).toEqual({
      tokens: confirmedTokens,
      ms: at - firstAt,
      streaming: false,
    });
  },
);
