import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { rememberUsage, takeTokens, type SubagentUsage } from "./subagent-tokens";

const n = fc.nat(1000);
const report = fc.record({
  parentToolUseId: fc.constantFrom("launch", "send", "other"),
  messageId: fc.constantFrom("m1", "m2", "m3"),
  tokens: fc.record({
    inputTokens: n,
    outputTokens: n,
    cacheCreationInputTokens: n,
    cacheReadInputTokens: n,
  }),
});

test.prop([fc.array(report, { minLength: 1, maxLength: 40 })])(
  "複数の回の発言は各回で最後の値だけを数え、集計した回から順に消える",
  (reports) => {
    let pending: SubagentUsage = [];
    for (const r of reports) pending = rememberUsage(pending, r);
    for (const [toolUseId, agentToolUseId] of [
      ["send", "launch"],
      ["other", "other"],
    ]) {
      const expected = ["m1", "m2", "m3"].flatMap((id) => {
        const last = reports.findLast(
          (r) => r.messageId === id && [toolUseId, agentToolUseId].includes(r.parentToolUseId),
        );
        return last ? [last.tokens] : [];
      });
      const result = takeTokens(pending, { toolUseId, agentToolUseId });
      const sum = (key: keyof (typeof expected)[number]) =>
        expected.reduce((s, t) => s + t[key], 0);
      expect(result.tokens).toEqual(
        expected.length
          ? {
              agent: "claude",
              inputTokens: sum("inputTokens"),
              outputTokens: sum("outputTokens"),
              cacheCreationInputTokens: sum("cacheCreationInputTokens"),
              cacheReadInputTokens: sum("cacheReadInputTokens"),
            }
          : undefined,
      );
      pending = result.remaining;
      expect(takeTokens(pending, { toolUseId, agentToolUseId }).tokens).toBeUndefined();
    }
    expect(pending).toEqual([]);
  },
);
