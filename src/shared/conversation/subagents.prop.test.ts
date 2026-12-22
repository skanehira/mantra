import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import type { ConversationEvent } from "../events";
import { collectSubagents, workDurationMs, type RecordedEvent } from "./subagents";

const ids = ["a", "b", "c"];
const parent = fc.option(fc.constantFrom(...ids), { nil: null });
const event: fc.Arbitrary<ConversationEvent> = fc.oneof(
  fc.record({ text: fc.string(), parent }).map(({ text, parent }): ConversationEvent => ({
    type: "assistant_text",
    payload: { text, parent_tool_use_id: parent },
  })),
  fc
    .record({ id: fc.constantFrom(...ids, "r1", "r2"), parent, launch: fc.boolean() })
    .map(({ id, parent, launch }): ConversationEvent => ({
      type: "tool_use",
      payload: {
        tool_use_id: id,
        name: launch ? "Agent" : "Read",
        input: {},
        parent_tool_use_id: parent,
      },
    })),
  fc
    .record({
      id: fc.constantFrom(...ids, "r1", "r2"),
      parent: fc.option(fc.constantFrom(...ids), { nil: undefined }),
      error: fc.boolean(),
    })
    .map(({ id, parent, error }): ConversationEvent => ({
      type: "tool_result",
      payload: {
        tool_use_id: id,
        is_error: error,
        content: "",
        truncated: false,
        bytes: 0,
        ...(parent ? { parent_tool_use_id: parent } : {}),
      },
    })),
  fc
    .record({ agent: parent, background: fc.boolean() })
    .map(({ agent, background }): ConversationEvent => ({
      type: "subagent_started",
      payload: {
        task_id: agent ?? "x",
        run_id: null,
        agent_tool_use_id: agent,
        tool_use_id: agent,
        background,
        description: "",
        subagent_type: null,
        prompt: null,
        prompt_truncated: false,
      },
    })),
  fc
    .record({ agent: parent, status: fc.constantFrom("completed", "failed", "stopped") })
    .map(({ agent, status }): ConversationEvent => ({
      type: "subagent_ended",
      payload: {
        task_id: agent ?? "x",
        run_id: null,
        agent_tool_use_id: agent,
        status,
        summary: "",
        truncated: false,
        usage: null,
      },
    })),
  fc.constantFrom<ConversationEvent>(
    { type: "stopped", payload: { reason: "user" } },
    { type: "user_message", payload: { text: "", images: [], origin: "interrupt" } },
  ),
);
const logs = fc
  .array(event, { maxLength: 30 })
  .map((events): RecordedEvent[] =>
    events.map((e, index) => ({ ...e, seq: index + 1, createdAt: index })),
  );

test.prop([logs])(
  "parent_tool_use_id を持つ記録は、ちょうど 1 体のサブエージェントに属する",
  (events) => {
    const agents = collectSubagents(events);
    const placed = agents.flatMap((agent) =>
      agent.runs.flatMap((run) => run.records.map((record) => ({ agent: agent.id, record }))),
    );
    for (const record of events) {
      const parentId =
        "parent_tool_use_id" in record.payload ? record.payload.parent_tool_use_id : undefined;
      if (typeof parentId !== "string") continue;
      expect(placed.filter((entry) => entry.record === record).map((entry) => entry.agent)).toEqual(
        [parentId],
      );
    }
  },
);

test.prop([logs])(
  "一覧のサブエージェントは 1 体 1 行で、親は自分より前に並び、字下げは親より 1 段深い",
  (events) => {
    const agents = collectSubagents(events);
    expect(new Set(agents.map((agent) => agent.id)).size).toBe(agents.length);
    agents.forEach((agent, index) => {
      const parentAt = agents.findIndex((other) => other.id === agent.parent);
      if (agent.parent === null) expect(agent.depth).toBe(0);
      else {
        expect(parentAt).toBeLessThan(index);
        expect(agent.depth).toBe(agents[parentAt].depth + 1);
      }
    });
  },
);

test.prop([fc.array(fc.nat(), { minLength: 2, maxLength: 30 })])(
  "同時刻に始まった最上位の作業も同じ親の子も、後から始まった順に 1 回ずつ並ぶ",
  (choices) => {
    const events: RecordedEvent[] = [];
    const siblings = new Map<string | null, string[]>();
    choices.forEach((choice, index) => {
      const id = String(index + 1);
      const parent = choice % (index + 1);
      const parentId = parent === 0 ? null : String(parent);
      siblings.set(parentId, [id, ...(siblings.get(parentId) ?? [])]);
      events.push(
        {
          seq: events.length + 1,
          createdAt: 0,
          type: "tool_use",
          payload: { tool_use_id: id, name: "Agent", input: {}, parent_tool_use_id: parentId },
        },
        {
          seq: events.length + 2,
          createdAt: 0,
          type: "assistant_text",
          payload: { text: "調べます", parent_tool_use_id: id },
        },
      );
    });
    const agents = collectSubagents(events);
    expect(agents).toHaveLength(choices.length);
    for (const [parent, expected] of siblings) {
      expect(agents.filter((agent) => agent.parent === parent).map((agent) => agent.id)).toEqual(
        expected,
      );
    }
  },
);

const runSpec = fc.record({
  duration: fc.integer({ min: 1, max: 10_000_000 }),
  gap: fc.integer({ min: 0, max: 10_000_000 }),
  usage: fc.boolean(),
});

test.prop([fc.array(runSpec, { minLength: 1, maxLength: 5 })])(
  "作業時間は回ごとの時間の和になり、回の間に待った時間は含まれない",
  (runs) => {
    const events: RecordedEvent[] = [];
    let at = 0;
    runs.forEach((spec, index) => {
      if (index > 0) at += spec.gap;
      const start = at;
      const end = start + spec.duration;
      events.push(
        {
          seq: events.length + 1,
          createdAt: start,
          type: "subagent_started",
          payload: {
            task_id: "t",
            run_id: null,
            agent_tool_use_id: "a",
            tool_use_id: `run-${index}`,
            background: true,
            description: "",
            subagent_type: null,
            prompt: null,
            prompt_truncated: false,
          },
        },
        {
          seq: events.length + 2,
          createdAt: start + 1,
          type: "assistant_text",
          payload: { text: "作業", parent_tool_use_id: "a" },
        },
        {
          seq: events.length + 3,
          createdAt: end,
          type: "subagent_ended",
          payload: {
            task_id: "t",
            run_id: null,
            agent_tool_use_id: "a",
            status: "completed",
            summary: "",
            truncated: false,
            usage: spec.usage
              ? { total_tokens: 0, tool_uses: 1, duration_ms: spec.duration }
              : null,
          },
        },
      );
      at = end;
    });
    const [agent] = collectSubagents(events);
    const expected = runs.reduce((sum, spec) => sum + spec.duration, 0);
    expect(workDurationMs(agent!, 100_000_000)).toBe(expected);
  },
);

test.prop([
  fc.integer({ min: 0, max: 1_000_000 }),
  fc.integer({ min: 0, max: 1_000_000 }),
  fc.integer({ min: 1, max: 1_000_000 }),
])("動いている回の作業時間は、今の時刻を進めた分だけ増える", (done, runningStart, delta) => {
  const events: RecordedEvent[] = [
    {
      seq: 1,
      createdAt: 0,
      type: "subagent_started",
      payload: {
        task_id: "t",
        run_id: null,
        agent_tool_use_id: "a",
        tool_use_id: "first",
        background: true,
        description: "",
        subagent_type: null,
        prompt: null,
        prompt_truncated: false,
      },
    },
    {
      seq: 2,
      createdAt: done,
      type: "subagent_ended",
      payload: {
        task_id: "t",
        run_id: null,
        agent_tool_use_id: "a",
        status: "completed",
        summary: "",
        truncated: false,
        usage: { total_tokens: 0, tool_uses: 1, duration_ms: done },
      },
    },
    {
      seq: 3,
      createdAt: 1000 + runningStart,
      type: "subagent_started",
      payload: {
        task_id: "t",
        run_id: null,
        agent_tool_use_id: "a",
        tool_use_id: "second",
        background: true,
        description: "",
        subagent_type: null,
        prompt: null,
        prompt_truncated: false,
      },
    },
  ];
  const [agent] = collectSubagents(events);
  const now = 1000 + runningStart + 500;
  expect(workDurationMs(agent!, now + delta)).toBe(workDurationMs(agent!, now)! + delta);
});

const preamble = fc.array(fc.constantFrom("", "  ", " A=", "export _2=3", "  ROOT_1=/work  "));

test.prop([preamble, fc.constantFrom("1A=B", "A =B", "export key=1", "差分を読む")])(
  "依頼の先頭に空行や設定行を何行足しても最初の作業行が作業名になる",
  (lines, name) => {
    const prompt = [...lines, `  ${name}  `, "後の作業"].join("\n");
    const agents = collectSubagents([
      {
        seq: 1,
        createdAt: 0,
        type: "tool_use",
        payload: { tool_use_id: "a", name: "Agent", input: { prompt }, parent_tool_use_id: null },
      },
      {
        seq: 2,
        createdAt: 1,
        type: "assistant_text",
        payload: { text: "調べます", parent_tool_use_id: "a" },
      },
    ]);
    expect(agents.map((agent) => agent.description)).toEqual([name]);
  },
);
