import { fc } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import {
  confirmTransition,
  elsewhereMessage,
  excludedMessage,
  regeneratedMessage,
  staleMessage,
  type ConfirmEffect,
  type ConfirmEvent,
  type ConfirmState,
} from "./apply-confirm";

type Kind = ConfirmState["kind"];
type Model = { kind: Kind; issued: number };
type Expected = { kind: Kind; effects: ConfirmEffect[] };
const rows = new Set<string>();

function table(model: Model, event: ConfirmEvent): Expected {
  const same = { kind: model.kind, effects: [] };
  const key = (name: string) => rows.add(`${model.kind}:${name}`);
  switch (event.type) {
    case "open":
      key("open");
      return { kind: "idle", effects: [] };
    case "reopen":
      key("reopen");
      return { kind: "idle", effects: [] };
    case "back":
      key("back");
      return { kind: "idle", effects: [] };
    case "send":
      key("send");
      if (model.kind === "idle")
        return { kind: "confirming", effects: [{ type: "focus", target: "no" }] };
      if (model.kind === "confirming")
        return {
          kind: "sending",
          effects: [{ type: "request", request: model.issued + 1, headCommit: event.headCommit }],
        };
      return same;
    case "close":
      key("close");
      if (model.kind !== "confirming") return same;
      return { kind: "idle", effects: event.focusLeft ? [] : [{ type: "focus", target: "apply" }] };
    case "response": {
      const current = model.kind === "sending" && event.request === model.issued;
      key(current ? "response" : "staleResponse");
      return current ? { kind: "idle", effects: [{ type: "reload" }] } : same;
    }
    case "failure": {
      const current = model.kind === "sending" && event.request === model.issued;
      key(current ? "failure" : "staleFailure");
      if (!current) return same;
      return {
        kind: "idle",
        effects:
          event.status === 409
            ? [{ type: "message", text: staleMessage }, { type: "reload" }]
            : [{ type: "message", text: event.message }],
      };
    }
    case "leave":
      key("leave");
      return { kind: "idle", effects: [] };
    case "external":
      key("external");
      if (model.kind !== "confirming") return same;
      if (!["open", "failed"].includes(event.state))
        return {
          kind: "idle",
          effects: [
            {
              type: "message",
              text:
                event.state === "rejected" && event.rejectedBy === "ai"
                  ? excludedMessage
                  : elsewhereMessage,
            },
          ],
        };
      if (event.headCommit !== event.shownHead)
        return { kind: "idle", effects: [{ type: "message", text: regeneratedMessage }] };
      return same;
    case "tick":
    case "resize":
    case "hidden":
      key(event.type);
      return same;
  }
}

type Which = "current" | "stale";
type Step =
  | Exclude<ConfirmEvent, { type: "response" } | { type: "failure" }>
  | { type: "response"; which: Which }
  | { type: "failure"; which: Which; status: number };
const resolve = (step: Step, issued: number): ConfirmEvent => {
  if (step.type !== "response" && step.type !== "failure") return step;
  const request = step.which === "current" ? issued : issued - 1;
  return step.type === "response"
    ? { type: "response", request }
    : { type: "failure", request, status: step.status, message: "失敗" };
};
const which = fc.constantFrom<Which>("current", "stale");
const event: fc.Arbitrary<Step> = fc.oneof(
  fc.constant({ type: "open" as const }),
  fc.constant({ type: "reopen" as const }),
  fc.constant({ type: "back" as const }),
  fc.constant({ type: "leave" as const }),
  fc.constant({ type: "tick" as const }),
  fc.constant({ type: "resize" as const }),
  fc.constant({ type: "hidden" as const }),
  fc.constantFrom("c1", "c2", null).map((headCommit) => ({ type: "send" as const, headCommit })),
  fc.boolean().map((focusLeft) => ({ type: "close" as const, focusLeft })),
  which.map((current) => ({ type: "response" as const, which: current })),
  fc
    .tuple(which, fc.constantFrom(409, 500, 503))
    .map(([current, status]) => ({ type: "failure" as const, which: current, status })),
  fc
    .tuple(
      fc.constantFrom("open", "failed", "applying", "applied", "rejected", "superseded"),
      fc.constantFrom("c1", "c2", null),
      fc.constantFrom("developer", "ai", null),
    )
    .map(([state, headCommit, rejectedBy]) => ({
      type: "external" as const,
      state: state as "open",
      headCommit,
      shownHead: "c1",
      rejectedBy: rejectedBy as "ai" | null,
    })),
);
const start: fc.Arbitrary<ConfirmState> = fc
  .tuple(fc.constantFrom<Kind>("idle", "confirming", "sending"), fc.integer({ min: 0, max: 3 }))
  .map(([kind, issued]) => ({ kind, issued }));

const kinds = ["idle", "confirming", "sending"] as const;
const everyStep: Step[] = [
  { type: "open" },
  { type: "reopen" },
  { type: "back" },
  { type: "leave" },
  { type: "send", headCommit: "c1" },
  { type: "close", focusLeft: true },
  { type: "close", focusLeft: false },
  { type: "tick" },
  { type: "resize" },
  { type: "hidden" },
  { type: "response", which: "current" },
  { type: "response", which: "stale" },
  { type: "failure", which: "current", status: 409 },
  { type: "failure", which: "current", status: 500 },
  { type: "failure", which: "stale", status: 409 },
  { type: "external", state: "applied", headCommit: "c1", shownHead: "c1", rejectedBy: null },
  { type: "external", state: "rejected", headCommit: "c1", shownHead: "c1", rejectedBy: "ai" },
];

it("反映の確認は、状態機械の表のとおりに移って外で起こすことを返し、表のすべての組を通る", () => {
  rows.clear();
  for (const kind of kinds)
    for (const step of everyStep) {
      const model: Model = { kind, issued: 1 };
      const item = resolve(step, model.issued);
      const actual = confirmTransition({ kind, issued: 1 }, item);
      expect({ kind: actual.state.kind, effects: actual.effects }).toEqual(table(model, item));
    }
  fc.assert(
    fc.property(start, fc.array(event, { maxLength: 30 }), (initial, events) => {
      let state = initial;
      let model: Model = { ...initial };
      for (const step of events) {
        const item = resolve(step, model.issued);
        const expected = table(model, item);
        const actual = confirmTransition(state, item);
        expect({ kind: actual.state.kind, effects: actual.effects }).toEqual(expected);
        const request = expected.effects.find((effect) => effect.type === "request");
        model = {
          kind: expected.kind,
          issued: request?.type === "request" ? request.request : model.issued,
        };
        state = actual.state;
        expect(state.issued).toBe(model.issued);
      }
    }),
    { numRuns: 400 },
  );
  const names = [
    "open",
    "reopen",
    "back",
    "leave",
    "send",
    "close",
    "response",
    "staleResponse",
    "failure",
    "staleFailure",
    "external",
    "tick",
    "resize",
    "hidden",
  ];
  const reachable = (kind: Kind, name: string) =>
    !((name === "response" || name === "failure") && kind !== "sending");
  const missing = (["idle", "confirming", "sending"] as const)
    .flatMap((kind) =>
      names.filter((name) => reachable(kind, name)).map((name) => `${kind}:${name}`),
    )
    .filter((pair) => !rows.has(pair));
  expect(missing).toEqual([]);
});
