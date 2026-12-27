import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  backgroundModalTransition,
  initialBackgroundModal,
  type BackgroundModalEffect,
  type BackgroundModalEvent,
  type BackgroundModalState,
} from "./background-modal";

function expected(
  state: BackgroundModalState,
  event: BackgroundModalEvent,
): { state: BackgroundModalState; effects: BackgroundModalEffect[] } {
  const close = (detach: boolean) => ({
    state: initialBackgroundModal,
    effects: [{ type: "closeModal" as const }, ...(detach ? [{ type: "detach" as const }] : [])],
  });
  switch (event.type) {
    case "open":
      if (state.status === "closed") return { state: { status: "open" }, effects: [] };
      return { state, effects: [] };
    case "reopen":
      return { state, effects: [] };
    case "close":
      if (state.status !== "open") return { state, effects: [] };
      return close(false);
    case "request":
      if (state.status !== "open") return { state, effects: [] };
      return { state: { status: "sending" }, effects: [{ type: "send" }] };
    case "response":
      if (state.status !== "sending") return { state, effects: [] };
      return {
        state: { status: "open" },
        effects: [{ type: "closeInput" }, { type: "reload" }],
      };
    case "failure":
      if (state.status !== "sending") return { state, effects: [] };
      return {
        state: { status: "open" },
        effects: [{ type: "error", text: `送れませんでした: ${event.message}` }],
      };
    case "externalUpdate":
      if (state.status === "closed") return { state, effects: [] };
      if (event.itemGone)
        return {
          state: initialBackgroundModal,
          effects:
            state.status === "sending"
              ? [{ type: "reload" }, { type: "closeModal" }, { type: "detach" }]
              : [{ type: "reload" }, { type: "closeModal" }],
        };
      if (state.status === "sending") return { state, effects: [{ type: "reload" }] };
      return {
        state,
        effects: [{ type: "reload" }, ...(event.replying ? [{ type: "closeInput" as const }] : [])],
      };
    case "leaveScreen":
    case "historyBack":
      if (state.status === "closed") return { state, effects: [] };
      return close(state.status === "sending");
    case "delete":
      if (state.status === "closed") return { state, effects: [] };
      return close(false);
    case "time":
    case "resize":
    case "hidden":
      return { state, effects: [] };
  }
}

const states: BackgroundModalState[] = [
  { status: "closed" },
  { status: "open" },
  { status: "sending" },
];
const events: fc.Arbitrary<BackgroundModalEvent> = fc.oneof(
  fc.constant<BackgroundModalEvent>({ type: "open" }),
  fc.constant<BackgroundModalEvent>({ type: "reopen" }),
  fc.constant<BackgroundModalEvent>({ type: "close" }),
  fc.constant<BackgroundModalEvent>({ type: "request" }),
  fc.constant<BackgroundModalEvent>({ type: "response" }),
  fc.record({ type: fc.constant("failure" as const), message: fc.constant("失敗") }),
  fc.record({
    type: fc.constant("externalUpdate" as const),
    itemGone: fc.boolean(),
    replying: fc.boolean(),
  }),
  fc.constant<BackgroundModalEvent>({ type: "leaveScreen" }),
  fc.constant<BackgroundModalEvent>({ type: "historyBack" }),
  fc.constant<BackgroundModalEvent>({ type: "delete" }),
  fc.constant<BackgroundModalEvent>({ type: "time" }),
  fc.constant<BackgroundModalEvent>({ type: "resize" }),
  fc.constant<BackgroundModalEvent>({ type: "hidden" }),
);

test.prop([fc.constantFrom(...states), fc.array(events, { maxLength: 8 })])(
  "変更の背景のモーダルの遷移の列は、状態と出来事の表のとおりになる",
  (initial, sequence) => {
    let state = initial;
    for (const event of sequence) {
      const result = backgroundModalTransition(state, event);
      expect(result).toEqual(expected(state, event));
      state = result.state;
    }
  },
);

test("表のすべての組で、実装の結果が表と一致する", () => {
  const eventCases: { key: string; event: BackgroundModalEvent }[] = [
    { key: "open", event: { type: "open" } },
    { key: "reopen", event: { type: "reopen" } },
    { key: "close", event: { type: "close" } },
    { key: "request", event: { type: "request" } },
    { key: "response", event: { type: "response" } },
    { key: "failure", event: { type: "failure", message: "失敗" } },
    {
      key: "externalUpdate-none",
      event: { type: "externalUpdate", itemGone: false, replying: false },
    },
    {
      key: "externalUpdate-replying",
      event: { type: "externalUpdate", itemGone: false, replying: true },
    },
    {
      key: "externalUpdate-gone",
      event: { type: "externalUpdate", itemGone: true, replying: false },
    },
    { key: "leaveScreen", event: { type: "leaveScreen" } },
    { key: "historyBack", event: { type: "historyBack" } },
    { key: "delete", event: { type: "delete" } },
    { key: "time", event: { type: "time" } },
    { key: "resize", event: { type: "resize" } },
    { key: "hidden", event: { type: "hidden" } },
  ];
  const visited = new Set<string>();
  for (const state of states)
    for (const { key, event } of eventCases) {
      expect(backgroundModalTransition(state, event)).toEqual(expected(state, event));
      visited.add(`${state.status}:${key}`);
    }
  const all = new Set(
    states.flatMap((state) => eventCases.map(({ key }) => `${state.status}:${key}`)),
  );
  expect([...all].filter((pair) => !visited.has(pair))).toEqual([]);
  expect(visited.size).toBe(all.size);
});
