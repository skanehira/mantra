import { describe, expect, it } from "vitest";
import { timelineSchema, type TimelineEntry } from "./schema";
import { parseTimelineOps, replayTaskSpans, replayTimeline } from "./timeline-replay";

const entry = (seq: number, ops: unknown[], phase = 1): TimelineEntry => ({
  at: seq * 1000,
  toolUseId: `call-${seq}`,
  phase,
  seq,
  ops: parseTimelineOps(ops),
});

describe("タスクの区間と分類の再生", () => {
  it("再生では、タスクに最後に当てた分類を使い、category の無い操作は分類を変えない", () => {
    const spans = replayTaskSpans([
      entry(1, [{ op: "add", id: "a", title: "調べる", category: "read" }]),
      entry(2, [{ op: "update", id: "a", category: "test" }]),
      entry(3, [{ op: "update", id: "a", status: "in_progress" }]),
    ]);
    expect(spans.map(({ id, category }) => ({ id, category }))).toEqual([
      { id: "a", category: "test" },
    ]);
  });

  it("再生では、分類のキーでない category を分類が無いとみなし、同じ操作のほかの項目を当てる", () => {
    const spans = replayTaskSpans([
      entry(1, [{ op: "add", id: "a", category: "review" }]),
      entry(2, [{ op: "update", id: "a", status: "in_progress", category: "deploy" }]),
    ]);
    expect(spans.map(({ status, category }) => ({ status, category }))).toEqual([
      { status: "in_progress", category: "review" },
    ]);
  });

  it("タスクの区間は、初めて進行中にした呼び出しと最後に完了にした呼び出しを、引き継ぎの段と記録番号付きで返す", () => {
    const spans = replayTaskSpans([
      entry(0, [{ op: "add", id: "p", title: "親" }], 0),
      entry(1, [{ op: "add", id: "a", parent: "p", title: "子", status: "in_progress" }], 0),
      entry(5, [{ op: "update", id: "a", status: "completed" }]),
      entry(7, [{ op: "update", id: "a", status: "in_progress" }]),
      entry(9, [{ op: "update", id: "a", status: "completed" }]),
    ]);
    expect(spans).toEqual([
      {
        id: "p",
        title: "親",
        parentTitle: null,
        leaf: false,
        status: "completed",
        category: null,
        started: { at: 1000, toolUseId: "call-1", phase: 0, seq: 1 },
        completed: { at: 9000, toolUseId: "call-9", phase: 1, seq: 9 },
        startedOrder: 1,
      },
      {
        id: "a",
        title: "子",
        parentTitle: "親",
        leaf: true,
        status: "completed",
        category: null,
        started: { at: 1000, toolUseId: "call-1", phase: 0, seq: 1 },
        completed: { at: 9000, toolUseId: "call-9", phase: 1, seq: 9 },
        startedOrder: 0,
      },
    ]);
  });

  it("進み具合の応答のタスクには分類を出さない", () => {
    const timeline = replayTimeline({
      journal: [entry(1, [{ op: "add", id: "a", category: "read", status: "in_progress" }])],
    });
    expect(timelineSchema.safeParse(timeline).success).toBe(true);
  });
});
