import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { replayTimeline } from "../../../shared/progress/timeline-replay";
import { transitionTasks, type TaskEvent, type TaskState, type TaskTransition } from "./transition";

const target = { kind: "conversation", id: "1" } as const;
const previous = {
  conversationId: "c",
  timeline: replayTimeline({
    journal: [{ at: 1, toolUseId: "a", ops: [{ op: "add", id: "p", title: "計画" }] }],
  }),
};
const states: TaskState[] = [
  { kind: "closed", request: 1 },
  { kind: "loading", request: 1, target, data: null, previous: null, sent: false, queued: false },
  {
    kind: "loading",
    request: 1,
    target,
    data: previous,
    previous: "shown",
    sent: true,
    queued: false,
  },
  {
    kind: "loading",
    request: 1,
    target,
    data: previous,
    previous: "shown",
    sent: true,
    queued: true,
  },
  { kind: "shown", request: 1, target, data: previous },
  { kind: "failed", request: 1, target, data: previous },
];

const events: TaskEvent[] = [
  { type: "open", target: { kind: "conversation", id: "1" } },
  { type: "open", target },
  { type: "retry" },
  { type: "close" },
  { type: "navigate" },
  { type: "back" },
  { type: "send" },
  { type: "success", request: 1, data: { conversationId: "d", timeline: null } },
  { type: "success", request: 0, data: previous },
  { type: "failure", request: 1, conversationId: "c" },
  { type: "failure", request: 1, conversationId: "d" },
  { type: "failure", request: 1, conversationId: null },
  { type: "failure", request: 0, conversationId: "c" },
  { type: "update", available: true },
  { type: "update", available: false },
  { type: "tick" },
  { type: "resize" },
  { type: "hidden" },
  { type: "deleted" },
];

const common = {
  open: "load",
  close: "clear",
  navigate: "clear",
  back: "clear",
  tick: "keep",
  resize: "keep",
  hidden: "keep",
  deleted: "clear",
} as const;
const inactive = { send: "keep", success: "keep", failure: "keep", retry: "keep" } as const;
const table = {
  closed: { ...common, ...inactive, update: "keep" },
  loading: {
    ...common,
    retry: "keep",
    update: "queue",
    send: "send",
    success: "show",
    failure: "fail",
  },
  shown: { ...common, ...inactive, update: "load" },
  failed: { ...common, ...inactive, retry: "load", update: "load" },
} as const satisfies Record<TaskState["kind"], Record<TaskEvent["type"], string>>;

function expected(state: TaskState, event: TaskEvent): TaskTransition {
  const action = table[state.kind][event.type];
  const request = state.request;
  const keep = { state, read: null };
  if (action === "keep") return keep;
  if (action === "clear" || (event.type === "update" && !event.available))
    return { state: { kind: "closed", request }, read: null };
  const start = { kind: "loading", sent: false, queued: false, request: request + 1 } as const;
  if (event.type === "open")
    return { state: { ...start, target: event.target, data: null, previous: null }, read: null };
  if (state.kind === "closed") throw new Error("開いた行がありません");
  const row = { target: state.target, data: state.data };
  if (action === "load" && state.kind !== "loading")
    return { state: { ...start, ...row, previous: state.kind }, read: null };
  if (state.kind !== "loading") throw new Error("読み込み中ではありません");
  if (action === "queue") return { state: { ...state, queued: true }, read: null };
  if (action === "send")
    return state.sent
      ? keep
      : { state: { ...state, sent: true }, read: { target: row.target, request } };
  if (event.type !== "success" && event.type !== "failure") throw new Error("応答ではありません");
  if (event.request !== request || !state.sent) return keep;
  const data =
    event.type === "success"
      ? event.data
      : event.conversationId !== null && event.conversationId === row.data?.conversationId
        ? row.data
        : null;
  const kind = action === "show" ? "shown" : "failed";
  return {
    state: state.queued
      ? { ...start, target: row.target, data, previous: kind }
      : { kind, request, target: row.target, data },
    read: null,
  };
}

type Machine = { state: TaskState };
class Apply implements fc.Command<Machine, Machine> {
  readonly event: TaskEvent;
  constructor(event: TaskEvent) {
    this.event = event;
  }
  check = () => true;
  run(model: Machine, real: Machine) {
    const event =
      "request" in this.event
        ? { ...this.event, request: model.state.request + this.event.request - 1 }
        : this.event;
    const next = expected(model.state, event);
    const actual = transitionTasks(real.state, event);
    expect(actual).toEqual(next);
    real.state = actual.state;
    model.state = next.state;
  }
  toString = () => JSON.stringify(this.event);
}

test.prop([
  fc.constantFrom(...states),
  fc.commands([fc.constantFrom(...events).map((e) => new Apply(e))]),
])(
  "一覧のタスクは出来事の順が変わっても、開いた行だけを読み、重なる更新を一度にまとめ、古い応答を捨てる",
  (state, commands) => {
    fc.modelRun(() => ({ model: { state }, real: { state } }), commands);
  },
);

test("一覧のタスクの4状態と13種類の出来事の全組で、次の状態と送る要求が表に一致する", () => {
  const covered = new Set<string>();
  for (const state of states) {
    for (const event of events) {
      new Apply(event).run({ state }, { state });
      covered.add(`${state.kind}:${event.type}`);
    }
  }
  expect(covered.size).toBe(4 * 13);
});
