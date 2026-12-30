import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { subagentTokensFromHistory } from "./subagent-tokens";
import type { SavedSubagentMessage } from "../../../../shared/agent-port";

const model = fc.constantFrom<string | null>("m-a", "m-b", null);
const count = fc.integer({ min: 0, max: 500 });
const message = fc.record({
  messageId: fc.string({ minLength: 1, maxLength: 6 }),
  model,
  usage: fc.option(
    fc.record({
      inputTokens: count,
      outputTokens: count,
      cacheCreationInputTokens: count,
      cacheReadInputTokens: count,
    }),
    { nil: null },
  ),
});

test.prop({ entries: fc.array(message, { maxLength: 12 }) })(
  "発言の ID ごとに最後の値だけを使い、同じ ID は 1 回だけ数え、モデルごとに合計する",
  ({ entries }) => {
    const last = new Map<string, SavedSubagentMessage>();
    for (const entry of entries) last.set(entry.messageId, entry);
    const ids = [...last.keys()];
    const result = subagentTokensFromHistory(entries, ids);
    if (result === null) {
      expect(last.size === 0 || [...last.values()].some((entry) => entry.usage === null)).toBe(
        true,
      );
      return;
    }
    const expected = new Map<string | null, { input: number; output: number }>();
    for (const entry of last.values()) {
      const bucket = expected.get(entry.model) ?? { input: 0, output: 0 };
      bucket.input += entry.usage!.inputTokens;
      bucket.output += entry.usage!.outputTokens;
      expected.set(entry.model, bucket);
    }
    expect(result.length).toBe(expected.size);
    for (const row of result) {
      expect(row.input_tokens).toBe(expected.get(row.model)!.input);
      expect(row.output_tokens).toBe(expected.get(row.model)!.output);
    }
  },
);

test.prop({ entries: fc.array(message, { maxLength: 8 }) })(
  "対象の発言 ID が 1 つでも欠けているか未確定なら null を返す",
  ({ entries }) => {
    if (!entries.length) return;
    const ids = [...new Set(entries.map((entry) => entry.messageId))];
    const missing = subagentTokensFromHistory(entries, [...ids, "missing-id"]);
    expect(missing).toBeNull();
  },
);
