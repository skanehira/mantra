import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  initialSheet,
  sheetTransition,
  type SheetEvent,
  type SheetState,
} from "./improvement-sheet";

function expected(state: SheetState, event: SheetEvent): { state: SheetState; effects: unknown[] } {
  switch (event.type) {
    case "open":
      if (state.status !== "closed") return { state, effects: [] };
      return {
        state:
          event.kind === "reject"
            ? { status: "rejecting", error: null }
            : { status: "commenting", error: null },
        effects: [{ type: "focusInput" }],
      };
    case "reopen":
      return {
        state: initialSheet,
        effects: state.status === "sending" ? [{ type: "detach" }] : [],
      };
    case "close":
      if (state.status === "sending" || state.status === "closed") return { state, effects: [] };
      return { state: initialSheet, effects: [] };
    case "request":
      if (state.status === "rejecting")
        return {
          state: { status: "sending", returnTo: "reject", error: null },
          effects: [{ type: "send", kind: "reject" }],
        };
      if (state.status === "commenting")
        return {
          state: { status: "sending", returnTo: "comment", error: null },
          effects: [{ type: "send", kind: "comment" }],
        };
      return { state, effects: [] };
    case "response":
      if (state.status !== "sending") return { state, effects: [] };
      return state.returnTo === "reject"
        ? { state: initialSheet, effects: [{ type: "navigateList", message: "却下しました" }] }
        : { state: initialSheet, effects: [{ type: "showComment" }] };
    case "failure":
      if (state.status !== "sending") return { state, effects: [] };
      return {
        state: {
          status: state.returnTo === "reject" ? "rejecting" : "commenting",
          error: `送れませんでした: ${event.message}`,
        },
        effects: [],
      };
    case "leaveScreen":
    case "historyBack":
      return {
        state: initialSheet,
        effects: state.status === "sending" ? [{ type: "detach" }] : [],
      };
    case "externalUpdate":
      if (state.status === "closed" || state.status === "sending")
        return { state, effects: [{ type: "reload" }] };
      if (!event.operable || event.replying)
        return {
          state: initialSheet,
          effects: [
            { type: "reload" },
            {
              type: "message",
              text: event.replying ? "AI が返信しています" : "ほかの端末で操作されました",
            },
          ],
        };
      return { state, effects: [{ type: "reload" }] };
    case "time":
    case "resize":
    case "hidden":
    case "delete":
      return { state, effects: [] };
  }
}

const states: SheetState[] = [
  { status: "closed" },
  { status: "rejecting", error: null },
  { status: "commenting", error: null },
  { status: "sending", returnTo: "reject", error: null },
  { status: "sending", returnTo: "comment", error: null },
];

const events: fc.Arbitrary<SheetEvent> = fc.oneof(
  fc.record({ type: fc.constant("open" as const), kind: fc.constantFrom("reject", "comment") }),
  fc.constant<SheetEvent>({ type: "reopen" }),
  fc.constant<SheetEvent>({ type: "close" }),
  fc.constant<SheetEvent>({ type: "request" }),
  fc.constant<SheetEvent>({ type: "response" }),
  fc.record({ type: fc.constant("failure" as const), message: fc.constant("失敗") }),
  fc.constant<SheetEvent>({ type: "leaveScreen" }),
  fc.constant<SheetEvent>({ type: "historyBack" }),
  fc.record({
    type: fc.constant("externalUpdate" as const),
    operable: fc.boolean(),
    replying: fc.boolean(),
  }),
  fc.constant<SheetEvent>({ type: "time" }),
  fc.constant<SheetEvent>({ type: "resize" }),
  fc.constant<SheetEvent>({ type: "hidden" }),
  fc.constant<SheetEvent>({ type: "delete" }),
);

test.prop([fc.constantFrom(...states), fc.array(events, { maxLength: 8 })])(
  "スマホのシートの遷移の列は、状態と出来事の表のとおりになる",
  (initial, sequence) => {
    let state = initial;
    for (const event of sequence) {
      const result = sheetTransition(state, event);
      expect(result).toEqual(expected(state, event));
      state = result.state;
    }
  },
);

test("表のすべての組で、実装の結果が表と一致する", () => {
  const eventCases: { key: string; event: SheetEvent }[] = [
    { key: "open-reject", event: { type: "open", kind: "reject" } },
    { key: "open-comment", event: { type: "open", kind: "comment" } },
    { key: "reopen", event: { type: "reopen" } },
    { key: "close", event: { type: "close" } },
    { key: "request", event: { type: "request" } },
    { key: "response", event: { type: "response" } },
    { key: "failure", event: { type: "failure", message: "失敗" } },
    { key: "leaveScreen", event: { type: "leaveScreen" } },
    { key: "historyBack", event: { type: "historyBack" } },
    {
      key: "externalUpdate-operable",
      event: { type: "externalUpdate", operable: true, replying: false },
    },
    {
      key: "externalUpdate-not-operable",
      event: { type: "externalUpdate", operable: false, replying: false },
    },
    {
      key: "externalUpdate-replying",
      event: { type: "externalUpdate", operable: true, replying: true },
    },
    { key: "time", event: { type: "time" } },
    { key: "resize", event: { type: "resize" } },
    { key: "hidden", event: { type: "hidden" } },
    { key: "delete", event: { type: "delete" } },
  ];
  const visited = new Set<string>();
  for (const state of states)
    for (const { key, event } of eventCases) {
      expect(sheetTransition(state, event)).toEqual(expected(state, event));
      visited.add(
        `${state.status === "sending" ? `sending-${state.returnTo}` : state.status}:${key}`,
      );
    }
  const all = new Set(
    states.flatMap((state) => {
      const label = state.status === "sending" ? `sending-${state.returnTo}` : state.status;
      return eventCases.map(({ key }) => `${label}:${key}`);
    }),
  );
  expect([...all].filter((pair) => !visited.has(pair))).toEqual([]);
  expect(visited.size).toBe(all.size);
});
