import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { perTurnCost, summarizeUsage } from "./usage";

const charge = fc.integer({ min: 1, max: 1_000_000 });

test.prop([charge, charge])(
  "累計に足された番の料金は以前の料金にかかわらず同じになる",
  (previous, turn) => {
    expect(perTurnCost(previous + turn, previous)).toBe(turn);
  },
);

test.prop([charge, charge])(
  "累計がリセットされた後は最初の番の料金を数える",
  (turn, beforeReset) => {
    expect(perTurnCost(turn, turn + beforeReset)).toBe(turn);
  },
);

const tokens = fc.record({
  agent: fc.constantFrom("claude", "codex"),
  input_tokens: fc.integer({ min: 1, max: 1000000 }),
  output_tokens: fc.nat(10000),
  cache_creation_input_tokens: fc.nat(100000),
  cache_read_input_tokens: fc.nat(1000000),
});
test.prop([fc.array(tokens, { minLength: 1, maxLength: 12 })])(
  "サブエージェントだけが終了した期間も、会話の現在の設定に関係なく記録したエージェントごとに分け、プロジェクトでは合算する",
  (runs) => {
    const report = summarizeUsage(
      {
        rateLimit: null,
        projects: [{ id: "p", name: "在庫" }],
        calls: [],
        conversations: [
          {
            id: "chat",
            projectId: "p",
            title: null,
            parentConversationId: null,
            agent: "dsh",
          },
        ],
        events: runs.map((tokens, i) => ({
          conversationId: "chat",
          type: "subagent_ended",
          createdAt: 10,
          previousCost: null,
          payload: {
            task_id: String(i),
            run_id: null,
            agent_tool_use_id: null,
            status: "completed",
            summary: "",
            truncated: false,
            usage: null,
            tokens,
          },
        })),
      },
      10,
      true,
    );
    const totals = (values: typeof runs) => {
      const sum = values.reduce(
        (n, t) =>
          n +
          t.input_tokens +
          t.output_tokens +
          t.cache_creation_input_tokens +
          t.cache_read_input_tokens,
        0,
      );
      return { tokens5h: sum, tokens7d: sum, costUsd7d: null };
    };
    expect(report.agents.map(({ agent, subagents }) => ({ agent, subagents }))).toEqual(
      ["claude", "codex"].flatMap((agent) => {
        const group = runs.filter((t) => t.agent === agent);
        return group.length ? [{ agent, subagents: totals(group) }] : [];
      }),
    );
    expect(report.projects).toEqual([
      {
        projectId: "p",
        name: "在庫",
        total: totals(runs),
        conversations: [{ conversationId: "chat", title: "", ...totals(runs) }],
      },
    ]);
  },
);
