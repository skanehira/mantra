import { fc } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import type { ImprovementsProgress } from "../../../shared/api/improvements";
import {
  progressTransition,
  type ProgressEffect,
  type ProgressEvent,
  type ProgressState,
} from "./improvements-progress-state";

type Kind = ProgressState["kind"];
type Model = { kind: Kind; issued: number; hasData: boolean; reloadQueued: boolean };
type Expected = {
  kind: Kind;
  effects: ProgressEffect[];
  hasData: boolean;
  reloadQueued: boolean;
};

const data: ImprovementsProgress = {
  round: {
    kind: "daily",
    startedAt: 1,
    finishedAt: null,
    running: true,
    error: null,
    steps: [{ step: "pick", state: "doing", done: 1, total: 2 }],
    events: [],
  },
  proposalEvents: [],
  proposalEventsMore: false,
};

const rows = new Set<string>();
const waiting = (kind: Kind) => kind === "loading" || kind === "reloading";

function table(model: Model, event: ProgressEvent): Expected {
  const same = {
    kind: model.kind,
    effects: [],
    hasData: model.hasData,
    reloadQueued: model.reloadQueued,
  };
  const key = (name: string) => rows.add(`${model.kind}:${name}`);
  const next = model.issued + 1;
  const request = [{ type: "request" as const, request: next }];
  switch (event.type) {
    case "open":
    case "historyBack":
      key(event.type);
      return { kind: "loading", effects: request, hasData: false, reloadQueued: false };
    case "reopen":
      key("reopen");
      if (model.kind === "shown" || model.kind === "failed")
        return {
          kind: "reloading",
          effects: request,
          hasData: model.kind === "shown" && model.hasData,
          reloadQueued: false,
        };
      return same;
    case "close":
      key("close");
      return same;
    case "leave":
      key("leave");
      return { ...same, effects: [], reloadQueued: false };
    case "send":
      key("send");
      if (model.kind === "shown" || model.kind === "failed")
        return {
          kind: "reloading",
          effects: request,
          hasData: model.kind === "shown" && model.hasData,
          reloadQueued: false,
        };
      return {
        kind: model.kind,
        effects: request,
        hasData: model.hasData,
        reloadQueued: model.reloadQueued,
      };
    case "response": {
      const current = waiting(model.kind) && event.request === model.issued;
      key(current ? "response" : "staleResponse");
      if (!current) return same;
      if (model.reloadQueued)
        return {
          kind: "reloading",
          effects: request,
          hasData: true,
          reloadQueued: false,
        };
      return { kind: "shown", effects: [], hasData: true, reloadQueued: false };
    }
    case "failure": {
      const current = waiting(model.kind) && event.request === model.issued;
      key(current ? "failure" : "staleFailure");
      if (!current) return same;
      return { kind: "failed", effects: [], hasData: false, reloadQueued: false };
    }
    case "externalUpdate":
      key("externalUpdate");
      if (model.kind === "shown" || model.kind === "failed")
        return {
          kind: "reloading",
          effects: request,
          hasData: model.kind === "shown" && model.hasData,
          reloadQueued: false,
        };
      return { ...same, reloadQueued: true };
    case "time":
    case "resize":
    case "hidden":
    case "deleted":
      key(event.type);
      return same;
  }
}

const kinds: Kind[] = ["loading", "shown", "failed", "reloading"];
const variants: { hasData: boolean; reloadQueued: boolean }[] = [
  { hasData: false, reloadQueued: false },
  { hasData: false, reloadQueued: true },
  { hasData: true, reloadQueued: false },
  { hasData: true, reloadQueued: true },
];
const validVariants = (kind: Kind) =>
  variants.filter(({ hasData, reloadQueued }) => {
    if (kind === "shown") return hasData && !reloadQueued;
    if (kind === "failed") return !hasData && !reloadQueued;
    if (kind === "loading") return !hasData;
    return true;
  });
const stateOf = (model: Model): ProgressState => ({
  kind: model.kind,
  issued: model.issued,
  data: model.hasData ? data : null,
  reloadQueued: model.reloadQueued,
});

type Which = "current" | "stale";
type Step =
  | Exclude<ProgressEvent, { type: "response" } | { type: "failure" }>
  | { type: "response"; which: Which; data: ImprovementsProgress }
  | { type: "failure"; which: Which };
const resolve = (step: Step, issued: number): ProgressEvent => {
  if (step.type !== "response" && step.type !== "failure") return step;
  const request = step.which === "current" ? issued : issued - 1;
  return step.type === "response"
    ? { type: "response", request, data: step.data }
    : { type: "failure", request };
};
const which = fc.constantFrom<Which>("current", "stale");
const event: fc.Arbitrary<Step> = fc.oneof(
  fc.constant({ type: "open" as const }),
  fc.constant({ type: "reopen" as const }),
  fc.constant({ type: "close" as const }),
  fc.constant({ type: "leave" as const }),
  fc.constant({ type: "historyBack" as const }),
  fc.constant({ type: "send" as const }),
  which.map((current) => ({ type: "response" as const, which: current, data })),
  which.map((current) => ({ type: "failure" as const, which: current })),
  fc.constant({ type: "externalUpdate" as const }),
  ...(["time", "resize", "hidden", "deleted"] as const).map((type) => fc.constant({ type })),
);
const start: fc.Arbitrary<ProgressState> = fc
  .tuple(fc.constantFrom(...kinds), fc.integer({ min: 1, max: 3 }))
  .chain(([kind, issued]) =>
    fc
      .constantFrom(...validVariants(kind))
      .map(({ hasData, reloadQueued }) => stateOf({ kind, issued, hasData, reloadQueued })),
  );

const kindsForCoverage: Kind[] = ["loading", "shown", "failed", "reloading"];
const everyStep: Step[] = [
  { type: "open" },
  { type: "reopen" },
  { type: "close" },
  { type: "leave" },
  { type: "historyBack" },
  { type: "send" },
  { type: "response", which: "current", data },
  { type: "response", which: "stale", data },
  { type: "failure", which: "current" },
  { type: "failure", which: "stale" },
  { type: "externalUpdate" },
  { type: "time" },
  { type: "resize" },
  { type: "hidden" },
  { type: "deleted" },
];

it("改善案の進捗の画面は、状態機械の表のとおりに移って外で起こすことを返し、表のすべての組を通る", () => {
  rows.clear();
  for (const kind of kindsForCoverage)
    for (const variant of validVariants(kind))
      for (const step of everyStep) {
        const model: Model = { kind, issued: 1, ...variant };
        const item = resolve(step, model.issued);
        const actual = progressTransition(stateOf(model), item);
        expect({
          kind: actual.state.kind,
          effects: actual.effects,
          hasData: actual.state.data !== null,
          reloadQueued: actual.state.reloadQueued,
        }).toEqual(table(model, item));
      }
  fc.assert(
    fc.property(start, fc.array(event, { maxLength: 30 }), (initial, events) => {
      let state = initial;
      let model: Model = {
        kind: initial.kind,
        issued: initial.issued,
        hasData: initial.data !== null,
        reloadQueued: initial.reloadQueued,
      };
      for (const step of events) {
        const item = resolve(step, model.issued);
        const expected = table(model, item);
        const actual = progressTransition(state, item);
        expect({
          kind: actual.state.kind,
          effects: actual.effects,
          hasData: actual.state.data !== null,
          reloadQueued: actual.state.reloadQueued,
        }).toEqual(expected);
        const sent = expected.effects.find((effect) => effect.type === "request");
        model = {
          kind: expected.kind,
          hasData: expected.hasData,
          reloadQueued: expected.reloadQueued,
          issued: sent ? sent.request : item.type === "leave" ? model.issued + 1 : model.issued,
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
    "close",
    "leave",
    "historyBack",
    "send",
    "response",
    "staleResponse",
    "failure",
    "staleFailure",
    "externalUpdate",
    "time",
    "resize",
    "hidden",
    "deleted",
  ];
  const reachable = (kind: Kind, name: string) => {
    if (name === "response" || name === "failure") return waiting(kind);
    return true;
  };
  const missing = kindsForCoverage
    .flatMap((kind) =>
      names.filter((name) => reachable(kind, name)).map((name) => `${kind}:${name}`),
    )
    .filter((pair) => !rows.has(pair));
  expect(missing).toEqual([]);
});
