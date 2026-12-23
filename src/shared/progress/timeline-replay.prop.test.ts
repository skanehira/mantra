import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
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

test.prop([
  fc.array(generatedSpan, { minLength: 1, maxLength: 8 }),
  fc.integer({ min: 0, max: 200_000 }),
])(
  "タスクの時間の合計は、子の無い時間の分かるタスクの時間を完了の時刻までに収めて足す",
  (spans, completedAt) => {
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
            return total + Math.max(0, end - span.started!.at);
          }, 0);
    expect(sumLeafTaskDurations(spans, completedAt)).toBe(expected);
  },
);
