import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  inputTransition,
  initialInput,
  type InputEffect,
  type InputEvent,
  type InputState,
} from "./improvement-input";

function expected(
  state: InputState,
  event: InputEvent,
): { state: InputState; effects: InputEffect[] } {
  switch (event.type) {
    case "open": {
      if (state.status === "sending") return { state, effects: [] };
      const next: InputState =
        event.kind === "reject"
          ? { status: "rejecting", targetId: event.targetId, error: null }
          : { status: "commenting", targetId: event.targetId, error: null };
      if (state.status === "closed") return { state: next, effects: [{ type: "focusInput" }] };
      const sameTarget =
        state.targetId === event.targetId &&
        (state.status === "rejecting" ? event.kind === "reject" : event.kind === "comment");
      if (sameTarget) return { state, effects: [] };
      return { state: next, effects: [{ type: "clear" }, { type: "focusInput" }] };
    }
    case "reopen":
      if (state.status === "closed") return { state, effects: [] };
      return {
        state: initialInput,
        effects: state.status === "sending" ? [{ type: "detach" }] : [{ type: "clear" }],
      };
    case "close":
      if (state.status === "closed" || state.status === "sending") return { state, effects: [] };
      return { state: initialInput, effects: [{ type: "clear" }] };
    case "request":
      if (state.status === "rejecting")
        return {
          state: { status: "sending", kind: "reject", targetId: state.targetId, error: null },
          effects: [{ type: "send", kind: "reject", targetId: state.targetId }],
        };
      if (state.status === "commenting")
        return {
          state: { status: "sending", kind: "comment", targetId: state.targetId, error: null },
          effects: [{ type: "send", kind: "comment", targetId: state.targetId }],
        };
      return { state, effects: [] };
    case "response":
      if (state.status !== "sending") return { state, effects: [] };
      return {
        state: initialInput,
        effects: [
          { type: "clear" },
          state.kind === "reject"
            ? { type: "rejected", targetId: state.targetId }
            : { type: "commented", targetId: state.targetId },
        ],
      };
    case "failure":
      if (state.status !== "sending") return { state, effects: [] };
      return {
        state:
          state.kind === "reject"
            ? {
                status: "rejecting",
                targetId: state.targetId,
                error: `送れませんでした: ${event.message}`,
              }
            : {
                status: "commenting",
                targetId: state.targetId,
                error: `送れませんでした: ${event.message}`,
              },
        effects: [],
      };
    case "leaveScreen":
    case "historyBack":
      if (state.status === "closed") return { state, effects: [] };
      return {
        state: initialInput,
        effects: state.status === "sending" ? [{ type: "detach" }] : [{ type: "clear" }],
      };
    case "externalUpdate":
      if (state.status === "closed" || state.status === "sending")
        return { state, effects: [{ type: "reload" }] };
      if (!event.operable || event.replying) {
        return {
          state: initialInput,
          effects: [
            { type: "reload" },
            {
              type: "message",
              text: event.replying ? "AI が返信しています" : "ほかの端末で操作されました",
            },
            { type: "clear" },
          ],
        };
      }
      return { state, effects: [{ type: "reload" }] };
    case "time":
    case "resize":
    case "hidden":
    case "delete":
      return { state, effects: [] };
  }
}

const states: InputState[] = [
  { status: "closed" },
  { status: "rejecting", targetId: "i1", error: null },
  { status: "commenting", targetId: "c1", error: null },
  { status: "sending", kind: "reject", targetId: "i1", error: null },
  { status: "sending", kind: "comment", targetId: "c1", error: null },
];
const events: fc.Arbitrary<InputEvent> = fc.oneof(
  fc.record({
    type: fc.constant("open" as const),
    kind: fc.constantFrom("reject" as const, "comment" as const),
    targetId: fc.constantFrom("i1", "i2", "c1", "c2"),
  }),
  fc.constant<InputEvent>({ type: "reopen" }),
  fc.constant<InputEvent>({ type: "close" }),
  fc.constant<InputEvent>({ type: "request" }),
  fc.constant<InputEvent>({ type: "response" }),
  fc.record({ type: fc.constant("failure" as const), message: fc.constant("失敗") }),
  fc.constant<InputEvent>({ type: "leaveScreen" }),
  fc.constant<InputEvent>({ type: "historyBack" }),
  fc.record({
    type: fc.constant("externalUpdate" as const),
    operable: fc.boolean(),
    replying: fc.boolean(),
  }),
  fc.constant<InputEvent>({ type: "time" }),
  fc.constant<InputEvent>({ type: "resize" }),
  fc.constant<InputEvent>({ type: "hidden" }),
  fc.constant<InputEvent>({ type: "delete" }),
);

test.prop([fc.constantFrom(...states), fc.array(events, { maxLength: 8 })])(
  "入力欄の遷移の列は、状態と出来事の表のとおりになる",
  (initial, sequence) => {
    let state = initial;
    for (const event of sequence) {
      const result = inputTransition(state, event);
      expect(result).toEqual(expected(state, event));
      state = result.state;
    }
  },
);

test("表のすべての組で、実装の結果が表と一致する", () => {
  const eventCases: { key: string; event: InputEvent }[] = [
    { key: "open-same", event: { type: "open", kind: "reject", targetId: "i1" } },
    { key: "open-other", event: { type: "open", kind: "comment", targetId: "c1" } },
    { key: "open-other-target", event: { type: "open", kind: "reject", targetId: "i2" } },
    { key: "reopen", event: { type: "reopen" } },
    { key: "close", event: { type: "close" } },
    { key: "request", event: { type: "request" } },
    { key: "response", event: { type: "response" } },
    { key: "failure", event: { type: "failure", message: "衝突" } },
    { key: "leaveScreen", event: { type: "leaveScreen" } },
    { key: "historyBack", event: { type: "historyBack" } },
    {
      key: "externalUpdate-ok",
      event: { type: "externalUpdate", operable: true, replying: false },
    },
    {
      key: "externalUpdate-replying",
      event: { type: "externalUpdate", operable: false, replying: true },
    },
    {
      key: "externalUpdate-gone",
      event: { type: "externalUpdate", operable: false, replying: false },
    },
    { key: "time", event: { type: "time" } },
    { key: "resize", event: { type: "resize" } },
    { key: "hidden", event: { type: "hidden" } },
    { key: "delete", event: { type: "delete" } },
  ];
  const visited = new Set<string>();
  for (const state of states)
    for (const { key, event } of eventCases) {
      expect(inputTransition(state, event)).toEqual(expected(state, event));
      visited.add(`${state.status}:${key}`);
    }
  const all = new Set(
    states.flatMap((state) => eventCases.map(({ key }) => `${state.status}:${key}`)),
  );
  expect([...all].filter((pair) => !visited.has(pair))).toEqual([]);
  expect(visited.size).toBe(all.size);
});
