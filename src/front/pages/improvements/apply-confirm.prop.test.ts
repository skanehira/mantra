import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  confirmTransition,
  initialConfirm,
  type ConfirmEffect,
  type ConfirmEvent,
  type ConfirmState,
} from "./apply-confirm";

function expected(
  state: ConfirmState,
  event: ConfirmEvent,
): { state: ConfirmState; effects: ConfirmEffect[] } {
  const status = state.status;
  switch (event.type) {
    case "open":
      if (status === "idle") return { state, effects: [{ type: "reload" }] };
      return {
        state: initialConfirm,
        effects: status === "sending" ? [{ type: "detach" }] : [],
      };
    case "reopen":
      return {
        state: initialConfirm,
        effects: status === "sending" ? [{ type: "detach" }] : [],
      };
    case "close":
      if (status !== "confirming") return { state, effects: [] };
      return { state: initialConfirm, effects: [{ type: "focusApply" }] };
    case "request":
      if (status === "idle") {
        if (event.adoptedCount < 1) return { state, effects: [] };
        return { state: { status: "confirming" }, effects: [] };
      }
      if (status === "confirming")
        return { state: { status: "sending" }, effects: [{ type: "send" }] };
      return { state, effects: [] };
    case "response":
      if (status !== "sending") return { state, effects: [] };
      return {
        state: initialConfirm,
        effects: event.status === 202 ? [{ type: "reload" }] : [],
      };
    case "failure":
      if (status !== "sending") return { state, effects: [] };
      return {
        state: initialConfirm,
        effects: [
          { type: "error", text: event.message },
          ...(event.status === 409 ? [{ type: "reload" as const }] : []),
        ],
      };
    case "leaveScreen":
    case "historyBack":
      return {
        state: initialConfirm,
        effects: status === "sending" ? [{ type: "detach" }] : [],
      };
    case "externalUpdate":
      if (status === "idle") return { state, effects: [{ type: "reload" }] };
      if (status === "sending") return { state, effects: [{ type: "reload" }] };
      {
        const effects: ConfirmEffect[] = [{ type: "reload" }];
        if (event.replyingOrApplyingAdded) effects.push({ type: "disableOperations" });
        if (event.adoptedChanged || event.diffHashChanged) {
          effects.push({ type: "message", text: "採用した変更が変わりました" });
          return { state: initialConfirm, effects };
        }
        return { state, effects };
      }
    case "time":
    case "resize":
    case "hidden":
    case "delete":
      return { state, effects: [] };
  }
}

const states: ConfirmState[] = [
  { status: "idle" },
  { status: "confirming" },
  { status: "sending" },
];
const events: fc.Arbitrary<ConfirmEvent> = fc.oneof(
  fc.constant<ConfirmEvent>({ type: "open" }),
  fc.constant<ConfirmEvent>({ type: "reopen" }),
  fc.constant<ConfirmEvent>({ type: "close" }),
  fc.record({
    type: fc.constant("request" as const),
    adoptedCount: fc.integer({ min: 0, max: 3 }),
  }),
  fc.record({ type: fc.constant("response" as const), status: fc.constantFrom(200, 202, 500) }),
  fc.record({
    type: fc.constant("failure" as const),
    status: fc.constantFrom(409, 500, 503),
    message: fc.constant("失敗"),
  }),
  fc.constant<ConfirmEvent>({ type: "leaveScreen" }),
  fc.constant<ConfirmEvent>({ type: "historyBack" }),
  fc.record({
    type: fc.constant("externalUpdate" as const),
    adoptedChanged: fc.boolean(),
    diffHashChanged: fc.boolean(),
    replyingOrApplyingAdded: fc.boolean(),
  }),
  fc.constant<ConfirmEvent>({ type: "time" }),
  fc.constant<ConfirmEvent>({ type: "resize" }),
  fc.constant<ConfirmEvent>({ type: "hidden" }),
  fc.constant<ConfirmEvent>({ type: "delete" }),
);

test.prop([fc.constantFrom(...states), fc.array(events, { maxLength: 8 })])(
  "反映の確認の遷移の列は、状態と出来事の表のとおりになる",
  (initial, sequence) => {
    let state = initial;
    for (const event of sequence) {
      const result = confirmTransition(state, event);
      expect(result).toEqual(expected(state, event));
      state = result.state;
    }
  },
);

test("表のすべての組で、実装の結果が表と一致する", () => {
  const eventCases: { key: string; event: ConfirmEvent }[] = [
    { key: "open", event: { type: "open" } },
    { key: "reopen", event: { type: "reopen" } },
    { key: "close", event: { type: "close" } },
    { key: "request-empty", event: { type: "request", adoptedCount: 0 } },
    { key: "request", event: { type: "request", adoptedCount: 1 } },
    { key: "response-202", event: { type: "response", status: 202 } },
    { key: "response-200", event: { type: "response", status: 200 } },
    { key: "failure-409", event: { type: "failure", status: 409, message: "衝突" } },
    { key: "failure-500", event: { type: "failure", status: 500, message: "失敗" } },
    { key: "leaveScreen", event: { type: "leaveScreen" } },
    { key: "historyBack", event: { type: "historyBack" } },
    {
      key: "externalUpdate-none",
      event: {
        type: "externalUpdate",
        adoptedChanged: false,
        diffHashChanged: false,
        replyingOrApplyingAdded: false,
      },
    },
    {
      key: "externalUpdate-adopted",
      event: {
        type: "externalUpdate",
        adoptedChanged: true,
        diffHashChanged: false,
        replyingOrApplyingAdded: false,
      },
    },
    {
      key: "externalUpdate-diffHash",
      event: {
        type: "externalUpdate",
        adoptedChanged: false,
        diffHashChanged: true,
        replyingOrApplyingAdded: false,
      },
    },
    {
      key: "externalUpdate-replying",
      event: {
        type: "externalUpdate",
        adoptedChanged: false,
        diffHashChanged: false,
        replyingOrApplyingAdded: true,
      },
    },
    {
      key: "externalUpdate-all",
      event: {
        type: "externalUpdate",
        adoptedChanged: true,
        diffHashChanged: true,
        replyingOrApplyingAdded: true,
      },
    },
    { key: "time", event: { type: "time" } },
    { key: "resize", event: { type: "resize" } },
    { key: "hidden", event: { type: "hidden" } },
    { key: "delete", event: { type: "delete" } },
  ];
  const visited = new Set<string>();
  for (const state of states)
    for (const { key, event } of eventCases) {
      expect(confirmTransition(state, event)).toEqual(expected(state, event));
      visited.add(`${state.status}:${key}`);
    }
  const all = new Set(
    states.flatMap((state) => eventCases.map(({ key }) => `${state.status}:${key}`)),
  );
  expect([...all].filter((pair) => !visited.has(pair))).toEqual([]);
  expect(visited.size).toBe(all.size);
});
