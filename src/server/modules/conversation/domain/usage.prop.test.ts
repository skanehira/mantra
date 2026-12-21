import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { summarizeUsage, type UsageRecords } from "./usage";

const tokenCounts = fc.record({
  input_tokens: fc.integer({ min: 0, max: 1000 }),
  output_tokens: fc.integer({ min: 0, max: 1000 }),
  cache_creation_input_tokens: fc.integer({ min: 0, max: 1000 }),
  cache_read_input_tokens: fc.integer({ min: 0, max: 1000 }),
});
const totalTokens = (tokens: {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
}) =>
  tokens.input_tokens +
  tokens.output_tokens +
  tokens.cache_creation_input_tokens +
  tokens.cache_read_input_tokens;

const turnEvent = fc.record({
  agent: fc.constantFrom("claude", "codex", "dsh"),
  provider: fc.constantFrom("default", "ollama-cloud", "fireworks", null),
  model: fc.constantFrom("m1", "m2", null),
  tokens: tokenCounts,
  age: fc.integer({ min: 0, max: 7 * 24 * 60 * 60 * 1000 }),
});

test.prop([fc.array(turnEvent, { maxLength: 10 })])(
  "エージェントの合計とプロバイダー・モデル別の合計はどちらの期間でも一致し、5 時間の値は 7 日の値以下になる",
  (turns) => {
    const now = 10 * 24 * 60 * 60 * 1000;
    const records: UsageRecords = {
      rateLimit: null,
      projects: [{ id: "p", name: "在庫" }],
      conversations: [
        {
          id: "chat",
          projectId: "p",
          title: null,
          parentConversationId: null,
          agent: "claude",
        },
      ],
      events: turns.map((turn, index) => ({
        conversationId: "chat",
        seq: index + 1,
        createdAt: now - turn.age,
        type: "turn_end",
        payload: {
          subtype: "success",
          usage: turn.tokens,
          duration_ms: 1,
          permission_denials: 0,
          agent: {
            agent: turn.agent,
            apiProvider: turn.provider,
            model: turn.model,
            effort: null,
          },
        },
      })),
      subagentUsage: [],
      calls: [],
    };
    const report = summarizeUsage(records, now, true);
    const sum = (rows: { tokens5h: number; tokens7d: number }[]) =>
      rows.reduce(
        (acc, row) => ({
          tokens5h: acc.tokens5h + row.tokens5h,
          tokens7d: acc.tokens7d + row.tokens7d,
        }),
        { tokens5h: 0, tokens7d: 0 },
      );
    expect(sum(report.agents.map((row) => row.total))).toEqual(sum(report.models));
    for (const row of [...report.models, ...report.agents.map((row) => row.total)])
      expect(row.tokens5h).toBeLessThanOrEqual(row.tokens7d);
    for (const project of report.projects) {
      expect(project.total).toEqual(sum(project.conversations));
    }
  },
);

test.prop([tokenCounts, fc.constantFrom("claude", "codex"), fc.constantFrom("m1", "m2")])(
  "1 回の番のトークンは、プロバイダーとモデルの行と、エージェントとプロジェクトの合計にそれぞれ同じだけ加わる",
  (tokens, agent, model) => {
    const now = 1_000_000;
    const provider = agent === "codex" ? "openai" : "default";
    const report = summarizeUsage(
      {
        rateLimit: null,
        projects: [{ id: "p", name: "在庫" }],
        conversations: [
          {
            id: "chat",
            projectId: "p",
            title: "会話",
            parentConversationId: null,
            agent,
          },
        ],
        events: [
          {
            conversationId: "chat",
            seq: 1,
            createdAt: now,
            type: "turn_end",
            payload: {
              subtype: "success",
              usage: tokens,
              duration_ms: 1,
              permission_denials: 0,
              agent: {
                agent,
                apiProvider: agent === "codex" ? null : "default",
                model,
                effort: null,
              },
            },
          },
        ],
        subagentUsage: [],
        calls: [],
      },
      now,
      true,
    );
    const count = totalTokens(tokens);
    expect(report.models).toEqual([{ provider, model, tokens5h: count, tokens7d: count }]);
    expect(report.agents).toEqual([
      {
        agent,
        total: { tokens5h: count, tokens7d: count },
        conversations: { tokens5h: count, tokens7d: count },
        subagents: { tokens5h: 0, tokens7d: 0 },
        appCalls: { tokens5h: 0, tokens7d: 0, purposes: [] },
      },
    ]);
    expect(report.projects).toEqual([
      {
        projectId: "p",
        name: "在庫",
        total: { tokens5h: count, tokens7d: count },
        conversations: [
          { conversationId: "chat", title: "会話", tokens5h: count, tokens7d: count },
        ],
      },
    ]);
  },
);

test.prop([fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 8 })])(
  "5 時間と 7 日の境目はちょうどを含み、スレッドの番は最上位の会話とプロジェクトに数える",
  (ages) => {
    const now = 10 * 24 * 60 * 60 * 1000;
    const hour = 3_600_000;
    const day = 24 * hour;
    const offsets = [0, 5 * hour, 5 * hour + 1, 7 * day];
    const records: UsageRecords = {
      rateLimit: null,
      projects: [{ id: "p", name: "在庫" }],
      conversations: [
        { id: "root", projectId: "p", title: "根", parentConversationId: null, agent: "claude" },
        {
          id: "thread",
          projectId: "p",
          title: "枝",
          parentConversationId: "root",
          agent: "claude",
        },
      ],
      events: ages.map((age, index) => ({
        conversationId: "thread",
        seq: index + 1,
        createdAt: now - offsets[age]!,
        type: "turn_end",
        payload: {
          subtype: "success",
          usage: {
            input_tokens: 1,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
          duration_ms: 1,
          permission_denials: 0,
          agent: { agent: "claude", apiProvider: "default", model: "m", effort: null },
        },
      })),
      subagentUsage: [],
      calls: [],
    };
    const report = summarizeUsage(records, now, true);
    const within5h = ages.filter((age) => offsets[age]! <= 5 * hour).length;
    const within7d = ages.filter((age) => offsets[age]! <= 7 * day).length;
    expect(report.models[0]).toMatchObject({ tokens5h: within5h, tokens7d: within7d });
    expect(report.projects[0]!.conversations).toEqual([
      { conversationId: "root", title: "根", tokens5h: within5h, tokens7d: within7d },
    ]);
  },
);
