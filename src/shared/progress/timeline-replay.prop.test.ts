import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { normalizedRecords, type WorkEvent } from "../activity/work-time";
import { taskBreakdown } from "../stats/time-breakdown";
import {
  replayTimeline,
  sumLeafTaskDurations,
  timelineJournal,
  type TaskSpan,
} from "./timeline-replay";

test.prop([
  fc.array(fc.string(), { minLength: 1, maxLength: 20 }),
  fc.integer({ min: 1, max: 100000 }),
])("逆順の記録から木と題名と新しい順の報告を復元する", (titles, start) => {
  const timeline = replayTimeline({
    journal: timelineJournal(
      [],
      titles
        .map((title, index) => ({
          at: start + index,
          toolUseId: String(index),
          ops: [{ op: "add" as const, id: `task${index}`, title }],
        }))
        .toReversed(),
    ),
    reports: titles.map((text, index) => ({ at: start + index, text })),
  });
  expect({
    tasks: timeline.tasks.map(({ id, title, status, completed }) => ({
      id,
      title,
      status,
      completed,
    })),
    defaultTreeId: timeline.defaultTreeId,
    reports: timeline.reports,
    history: timeline.history.map(({ at, taskId, from, to }) => ({ at, taskId, from, to })),
  }).toEqual({
    tasks: titles.map((title, index) => ({
      id: `task${index}`,
      title,
      status: "pending",
      completed: 0,
    })),
    defaultTreeId: `task${titles.length - 1}`,
    reports: titles.map((text, index) => ({ at: start + index, text })).toReversed(),
    history: titles
      .map((_title, index) => ({
        at: start + index,
        taskId: `task${index}`,
        from: null,
        to: "pending",
      }))
      .toReversed(),
  });
});

test.prop([fc.integer({ min: 1, max: 25 }), fc.integer({ min: 1, max: 100 })])(
  "末端の完了を深い木の全祖先と履歴へ伝える",
  (depth, total) => {
    const timeline = replayTimeline({
      reports: [],
      journal: [
        {
          at: 1,
          toolUseId: "plan",
          ops: Array.from({ length: depth + 1 }, (_, index) => ({
            op: "add" as const,
            id: `task${index}`,
            ...(index ? { parent: `task${index - 1}` } : {}),
          })),
        },
        {
          at: 2,
          toolUseId: "complete",
          ops: [{ op: "update", id: `task${depth}`, done: [total, total] }],
        },
      ],
    });
    expect({
      tasks: timeline.tasks.map(({ id, status, completed }) => ({ id, status, completed })),
      changed: timeline.history
        .filter((entry) => entry.at === 2)
        .map(({ taskId, from, to, completedBefore, completedAfter }) => ({
          taskId,
          from,
          to,
          completedBefore,
          completedAfter,
        })),
    }).toEqual({
      tasks: Array.from({ length: depth + 1 }, (_, index) => ({
        id: `task${index}`,
        status: "completed",
        completed: 1,
      })),
      changed: [
        ...Array.from({ length: depth }, (_, index) => `task${depth - index - 1}`),
        `task${depth}`,
      ].map((taskId) => ({
        taskId,
        from: "pending",
        to: "completed",
        completedBefore: 0,
        completedAfter: 1,
      })),
    });
  },
);

const statuses = ["pending", "in_progress", "completed", "blocked"] as const;
test.prop([fc.array(fc.constantFrom(...statuses), { maxLength: 30 })])(
  "状態を 1 回ずつ変える呼び出しの列から、初めて進行中にした時刻と最後に完了にした時刻を求める",
  (changes) => {
    const at = (index: number) => (index + 2) * 1000;
    let first: number | null = null;
    let last: number | null = null;
    let previous: (typeof statuses)[number] = "pending";
    for (const [index, status] of changes.entries()) {
      if (status === "in_progress" && first === null) first = at(index);
      if (previous !== "completed" && status === "completed") last = at(index);
      previous = status;
    }

    const timeline = replayTimeline({
      journal: [
        { at: 1000, toolUseId: "add", ops: [{ op: "add", id: "a" }] },
        ...changes.map((status, index) => ({
          at: at(index),
          toolUseId: String(index),
          ops: [{ op: "update" as const, id: "a", status }],
        })),
      ],
    });
    expect(
      timeline.tasks.map(({ firstInProgressAt, lastCompletedAt }) => ({
        firstInProgressAt,
        lastCompletedAt,
      })),
    ).toEqual([
      { firstInProgressAt: first, lastCompletedAt: previous === "completed" ? last : null },
    ]);
  },
);

const taskStatuses = ["pending", "in_progress", "completed", "blocked"] as const;
const generatedSpan = fc
  .record({
    id: fc.string(),
    leaf: fc.boolean(),
    status: fc.constantFrom(...taskStatuses),
    startedAt: fc.option(fc.integer({ min: 0, max: 200_000 }), { nil: null }),
    completedAt: fc.option(fc.integer({ min: 0, max: 200_000 }), { nil: null }),
  })
  .map(({ id, leaf, status, startedAt, completedAt }): TaskSpan => ({
    id,
    title: id,
    parentTitle: null,
    leaf,
    status,
    category: null,
    started: startedAt === null ? null : { at: startedAt, toolUseId: id },
    completed: completedAt === null ? null : { at: completedAt, toolUseId: id },
    startedOrder: null,
  }));

const ids = ["a", "b", "c"];
const eventShape = fc
  .record({
    type: fc.constantFrom(
      "user_message",
      "assistant_text",
      "tool_use",
      "tool_result",
      "turn_end",
      "stopped",
      "resumed",
      "permission_request",
      "permission_decision",
      "question",
      "answer",
      "background_tasks",
      "subagent_started",
      "retracted",
    ),
    id: fc.constantFrom(...ids),
    parent: fc.option(fc.constantFrom(...ids), { freq: 3 }),
    name: fc.constantFrom("Bash", "Agent", "AskUserQuestion"),
    alive: fc.boolean(),
    imported: fc.boolean(),
    restarted: fc.boolean(),
    target: fc.integer({ min: 0, max: 10 }),
  })
  .map((value) => value);
const events: fc.Arbitrary<WorkEvent[]> = fc
  .array(fc.tuple(eventShape, fc.integer({ min: 0, max: 60 })), { minLength: 1, maxLength: 40 })
  .map((items) => {
    let at = 1_000;
    const built = items.map(([item, step], index) => {
      const createdAt = (at += step);
      const seq = index + 1;
      const parent = item.parent === null ? null : item.parent;
      let payload: Record<string, unknown> = {};
      switch (item.type) {
        case "user_message":
          payload = { text: "", imported: item.imported };
          break;
        case "assistant_text":
          payload = { text: "", parent_tool_use_id: parent, imported: item.imported };
          break;
        case "tool_use":
          payload = { tool_use_id: item.id, name: item.name, parent_tool_use_id: parent };
          break;
        case "tool_result":
          payload = { tool_use_id: item.id, parent_tool_use_id: parent };
          break;
        case "stopped":
          payload = { reason: item.restarted ? "restarted" : "user" };
          break;
        case "permission_request":
        case "permission_decision":
        case "question":
        case "answer":
          payload = { request_id: item.id };
          break;
        case "background_tasks":
          payload = {
            tasks: [
              {
                task_id: "t",
                counted: item.alive ? "alive" : "ended",
                parent_task_id: null,
              },
            ],
          };
          break;
        case "subagent_started":
          payload = { agent_tool_use_id: item.id, tool_use_id: null };
          break;
        case "retracted":
          payload = { seq: 0 };
          break;
      }
      return { seq, type: item.type, payload, createdAt, target: item.target };
    });
    for (const [index, event] of built.entries()) {
      if (event.type !== "retracted") continue;
      const targetIndex = Math.min(event.target, Math.max(0, index - 1));
      event.payload = { seq: built[targetIndex]?.seq ?? 1 };
    }
    return built.map(({ target: _target, ...event }) => event);
  });

test.prop([
  fc.array(generatedSpan, { minLength: 1, maxLength: 8 }),
  events,
  fc.integer({ min: 0, max: 200_000 }),
])(
  "タスクの作業時間の合計は、子の無い時間の分かるタスクの作業時間を完了の時刻までに収めて足す",
  (spans, rawEvents, completedAt) => {
    const records = normalizedRecords(rawEvents);
    const counted = spans.filter(
      (span) =>
        span.leaf &&
        span.status !== "pending" &&
        span.started !== null &&
        (span.status !== "completed" || span.completed !== null),
    );
    const expected =
      counted.length === 0
        ? null
        : counted.reduce((total, span) => {
            const end =
              span.status === "completed" ? Math.min(span.completed!.at, completedAt) : completedAt;
            const parts = taskBreakdown(records, span.started!.at, end);
            return total + parts.think + parts.tool + parts.agent + parts.background;
          }, 0);
    const actual = sumLeafTaskDurations(spans, completedAt, records);
    expect(actual).toBe(expected);
    if (actual !== null) expect(actual).toBeGreaterThanOrEqual(0);
  },
);
