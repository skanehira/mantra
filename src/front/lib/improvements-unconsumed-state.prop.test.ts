import { fc } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import {
  unconsumedTransition,
  type UnconsumedEffect,
  type UnconsumedEvent,
  type UnconsumedState,
} from "./improvements-unconsumed-state";

type Status = UnconsumedState["status"];
type Model = { status: Status; issued: number; count: number | null };
type Expected = {
  status: Status;
  issued: number;
  count: number | null;
  effects: UnconsumedEffect[];
};

const rows = new Set<string>();

function table(model: Model, event: UnconsumedEvent): Expected {
  const key = (name: string) => rows.add(`${model.status}:${name}`);
  const next = model.issued + 1;
  const request = [{ type: "request" as const, request: next }];
  const same = {
    status: model.status,
    issued: model.issued,
    count: model.count,
    effects: [] as UnconsumedEffect[],
  };
  switch (event.type) {
    case "open":
      key("open");
      return { ...same, issued: next, effects: request };
    case "reopen":
      key("reopen");
      return { status: "unfetched", issued: next, count: null, effects: request };
    case "leave":
      key("leave");
      return { status: "unfetched", issued: next, count: null, effects: [] };
    case "historyBack":
      key("historyBack");
      return { status: "unfetched", issued: next, count: null, effects: request };
    case "response": {
      const current = event.request === model.issued;
      key(current ? "response" : "staleResponse");
      if (!current) return same;
      return { status: "fetched", issued: model.issued, count: event.count, effects: [] };
    }
    case "failure":
      key("failure");
      return same;
    case "externalUpdate":
      key("externalUpdate");
      return { ...same, issued: next, effects: request };
    case "time":
    case "resize":
    case "hidden":
    case "delete":
      key(event.type);
      return same;
  }
}

const stateOf = (model: Model): UnconsumedState =>
  model.status === "fetched"
    ? { status: "fetched", issued: model.issued, count: model.count! }
    : { status: "unfetched", issued: model.issued };

const actualOf = (state: UnconsumedState) => ({
  status: state.status,
  issued: state.issued,
  count: state.status === "fetched" ? state.count : null,
});

type Which = "current" | "stale";
type Step =
  | Exclude<UnconsumedEvent, { type: "response" }>
  | { type: "response"; which: Which; count: number };
const resolve = (step: Step, issued: number): UnconsumedEvent => {
  if (step.type !== "response") return step;
  const request = step.which === "current" ? issued : issued - 1;
  return { type: "response", request, count: step.count };
};
const which = fc.constantFrom<Which>("current", "stale");
const event: fc.Arbitrary<Step> = fc.oneof(
  fc.constant({ type: "open" as const }),
  fc.constant({ type: "reopen" as const }),
  fc.constant({ type: "leave" as const }),
  fc.constant({ type: "historyBack" as const }),
  which.map((current) => ({ type: "response" as const, which: current, count: 4 })),
  fc.constant({ type: "failure" as const }),
  fc.constant({ type: "externalUpdate" as const }),
  ...(["time", "resize", "hidden", "delete"] as const).map((type) => fc.constant({ type })),
);

const start: fc.Arbitrary<UnconsumedState> = fc
  .tuple(
    fc.constantFrom<Status>("unfetched", "fetched"),
    fc.integer({ min: 1, max: 3 }),
    fc.integer({ min: 0, max: 10 }),
  )
  .map(([status, issued, count]) =>
    status === "fetched" ? { status, issued, count } : { status, issued },
  );

const everyStep: Step[] = [
  { type: "open" },
  { type: "reopen" },
  { type: "leave" },
  { type: "historyBack" },
  { type: "response", which: "current", count: 4 },
  { type: "response", which: "stale", count: 4 },
  { type: "failure" },
  { type: "externalUpdate" },
  { type: "time" },
  { type: "resize" },
  { type: "hidden" },
  { type: "delete" },
];

it("まだ消費していない会話の数の遷移は状態機械の表のとおりで、表のすべての組を通る", () => {
  rows.clear();
  for (const status of ["unfetched", "fetched"] as const) {
    const counts = status === "fetched" ? [0, 4] : [null];
    for (const count of counts) {
      for (const step of everyStep) {
        const model: Model = { status, issued: 1, count };
        const event = resolve(step, model.issued);
        const expected = table(model, event);
        const actual = unconsumedTransition(stateOf(model), event);
        expect({ ...actualOf(actual.state), effects: actual.effects }).toEqual(expected);
      }
    }
  }
  fc.assert(
    fc.property(start, fc.array(event, { maxLength: 30 }), (initial, events) => {
      let state = initial;
      let model: Model = {
        status: initial.status,
        issued: initial.issued,
        count: initial.status === "fetched" ? initial.count : null,
      };
      for (const step of events) {
        const item = resolve(step, model.issued);
        const expected = table(model, item);
        const actual = unconsumedTransition(state, item);
        expect({ ...actualOf(actual.state), effects: actual.effects }).toEqual(expected);
        model = {
          status: expected.status,
          issued: expected.issued,
          count: expected.count,
        };
        state = actual.state;
      }
    }),
    { numRuns: 400 },
  );
  const names = [
    "open",
    "reopen",
    "leave",
    "historyBack",
    "response",
    "staleResponse",
    "failure",
    "externalUpdate",
    "time",
    "resize",
    "hidden",
    "delete",
  ];
  const all = new Set(
    (["unfetched", "fetched"] as const).flatMap((status) =>
      names.map((name) => `${status}:${name}`),
    ),
  );
  expect([...all].filter((pair) => !rows.has(pair))).toEqual([]);
  expect(rows.size).toBe(all.size);
});
