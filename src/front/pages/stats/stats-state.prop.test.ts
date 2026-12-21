import { fc } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import type { StatsResponse } from "../../../shared/api/stats";
import {
  statsTransition,
  type StatsConditions,
  type StatsEffect,
  type StatsEvent,
  type StatsState,
} from "./stats-state";

type Kind = StatsState["kind"];
type Model = { kind: Kind; issued: number; conditions: StatsConditions; kept: boolean };
type Expected = { kind: Kind; effects: StatsEffect[]; kept: boolean };
const rows = new Set<string>();
const base: StatsConditions = {
  group: "category",
  days: 7,
  workspaces: null,
  project: null,
};
const other: StatsConditions = { ...base, days: 30 };
const withRows = (count: number): StatsResponse => ({
  group: "category",
  from: 0,
  to: 1,
  aggregatedAt: 0,
  total: { count, durationMs: 0, previousDurationMs: null, tokens: 0 },
  unknownCount: 0,
  noRecordCount: 0,
  rows: Array.from({ length: count }, (_, index) => ({
    key: `k${index}`,
    name: "名前",
    count: 1,
    durationMs: 1,
    tokens: 0,
    percentiles: { p25: 1, p50: 1, p75: 1, p90: 1 },
    previous: null,
    maxMs: 1,
    parts: { think: 1, tool: 0 },
    calls: [],
    items: [],
  })),
});
const waiting = (kind: Kind) => kind === "loading" || kind === "reloading";
const busy = (kind: Kind) => waiting(kind) || kind === "aggregating";
const keepsData = (kind: Kind) =>
  kind === "shown" || kind === "reloading" || kind === "aggregating";

function table(model: Model, event: StatsEvent): Expected {
  const same = { kind: model.kind, effects: [], kept: model.kept };
  const key = (name: string) => rows.add(`${model.kind}:${name}`);
  const request = (conditions: StatsConditions) => ({
    type: "request" as const,
    request: model.issued + 1,
    conditions,
  });
  switch (event.type) {
    case "open":
    case "back":
      key(event.type);
      return { kind: "loading", effects: [request(event.conditions)], kept: false };
    case "reopen":
      key("reopen");
      if (busy(model.kind)) return same;
      return {
        kind: "reloading",
        effects: [request(model.conditions)],
        kept: model.kind === "shown",
      };
    case "send": {
      key(`send-${event.reason}`);
      if (event.reason === "aggregate")
        return {
          kind: "aggregating",
          effects: [{ type: "aggregate", request: model.issued + 1 }],
          kept: keepsData(model.kind) ? model.kept : false,
        };
      const conditions = event.reason === "change" ? event.conditions : model.conditions;
      const effects: StatsEffect[] = [
        ...(event.reason === "change" ? [{ type: "replaceUrl" as const, conditions }] : []),
        request(conditions),
      ];
      return {
        kind: model.kind === "loading" ? "loading" : "reloading",
        effects,
        kept: keepsData(model.kind) ? model.kept : false,
      };
    }
    case "response": {
      const current = busy(model.kind) && event.request === model.issued;
      key(current ? "response" : "staleResponse");
      if (!current) return same;
      if (model.kind === "aggregating")
        return {
          kind: "reloading",
          effects: [request(model.conditions)],
          kept: model.kept,
        };
      const count = event.data?.rows.length ?? 0;
      return { kind: count > 0 ? "shown" : "empty", effects: [], kept: count > 0 };
    }
    case "failure": {
      const current = busy(model.kind) && event.request === model.issued;
      key(current ? "failure" : "staleFailure");
      return current ? { kind: "failed", effects: [], kept: false } : same;
    }
    case "leave":
    case "close":
    case "external":
    case "tick":
    case "resize":
    case "hidden":
    case "deleted":
      key(event.type);
      return same;
  }
}

type Which = "current" | "stale";
type Step =
  | Exclude<StatsEvent, { type: "response" } | { type: "failure" }>
  | { type: "response"; which: Which; data: StatsResponse }
  | { type: "failure"; which: Which };
const resolve = (step: Step, issued: number): StatsEvent => {
  if (step.type !== "response" && step.type !== "failure") return step;
  const request = step.which === "current" ? issued : issued - 1;
  return step.type === "response"
    ? { type: "response", request, data: step.data }
    : { type: "failure", request };
};
const which = fc.constantFrom<Which>("current", "stale");
const conditions = fc.constantFrom(base, other);
const event: fc.Arbitrary<Step> = fc.oneof(
  conditions.map((value) => ({ type: "open" as const, conditions: value })),
  conditions.map((value) => ({ type: "back" as const, conditions: value })),
  fc.constant({ type: "reopen" as const }),
  conditions.map((value) => ({
    type: "send" as const,
    reason: "change" as const,
    conditions: value,
  })),
  fc.constant({ type: "send" as const, reason: "reload" as const }),
  fc.constant({ type: "send" as const, reason: "aggregate" as const }),
  fc.tuple(which, fc.integer({ min: 0, max: 2 })).map(([current, count]) => ({
    type: "response" as const,
    which: current,
    data: withRows(count),
  })),
  which.map((current) => ({ type: "failure" as const, which: current })),
  ...(["leave", "close", "external", "tick", "resize", "hidden", "deleted"] as const).map((type) =>
    fc.constant({ type }),
  ),
);
const stateOf = (kind: Kind, issued: number, keep: boolean): StatsState => ({
  kind,
  issued,
  conditions: base,
  data:
    kind === "shown"
      ? withRows(1)
      : kind === "empty"
        ? withRows(0)
        : (kind === "reloading" || kind === "aggregating") && keep
          ? withRows(1)
          : null,
});
const start: fc.Arbitrary<StatsState> = fc
  .tuple(
    fc.constantFrom<Kind>("loading", "shown", "empty", "failed", "reloading", "aggregating"),
    fc.integer({ min: 0, max: 3 }),
    fc.boolean(),
  )
  .map(([kind, issued, keep]) => stateOf(kind, issued, keep));
const kept = (state: StatsState) => state.data !== null && state.data.rows.length > 0;

const kinds: Kind[] = ["loading", "shown", "empty", "failed", "reloading", "aggregating"];
const everyStep: Step[] = [
  { type: "open", conditions: other },
  { type: "back", conditions: other },
  { type: "reopen" },
  { type: "send", reason: "change", conditions: other },
  { type: "send", reason: "reload" },
  { type: "send", reason: "aggregate" },
  { type: "response", which: "current", data: withRows(1) },
  { type: "response", which: "stale", data: withRows(1) },
  { type: "failure", which: "current" },
  { type: "failure", which: "stale" },
  { type: "leave" },
  { type: "close" },
  { type: "external" },
  { type: "tick" },
  { type: "resize" },
  { type: "hidden" },
  { type: "deleted" },
];

it("統計の画面は、状態機械の表のとおりに移って外で起こすことを返し、表のすべての組を通る", () => {
  rows.clear();
  for (const kind of kinds)
    for (const step of everyStep) {
      const state = stateOf(kind, 1, true);
      const model: Model = { kind, issued: 1, conditions: base, kept: kept(state) };
      const item = resolve(step, model.issued);
      const actual = statsTransition(state, item);
      expect({
        kind: actual.state.kind,
        effects: actual.effects,
        kept: kept(actual.state),
      }).toEqual(table(model, item));
    }
  fc.assert(
    fc.property(start, fc.array(event, { maxLength: 30 }), (initial, events) => {
      let state = initial;
      let model: Model = { ...initial, kept: kept(initial) };
      for (const step of events) {
        const item = resolve(step, model.issued);
        const expected = table(model, item);
        const actual = statsTransition(state, item);
        expect({
          kind: actual.state.kind,
          effects: actual.effects,
          kept: kept(actual.state),
        }).toEqual(expected);
        const sent = expected.effects.find(
          (effect) => effect.type === "request" || effect.type === "aggregate",
        );
        model = {
          kind: expected.kind,
          kept: expected.kept,
          issued:
            sent?.type === "request"
              ? sent.request
              : sent?.type === "aggregate"
                ? sent.request
                : item.type === "leave"
                  ? model.issued + 1
                  : model.issued,
          conditions: sent?.type === "request" ? sent.conditions : model.conditions,
        };
        state = actual.state;
        expect({ issued: state.issued, conditions: state.conditions }).toEqual({
          issued: model.issued,
          conditions: model.conditions,
        });
      }
    }),
    { numRuns: 400 },
  );
  const names = [
    "open",
    "back",
    "reopen",
    "send-change",
    "send-reload",
    "send-aggregate",
    "response",
    "staleResponse",
    "failure",
    "staleFailure",
    "leave",
    "close",
    "external",
    "tick",
    "resize",
    "hidden",
    "deleted",
  ];
  const reachable = (kind: Kind, name: string) =>
    !((name === "response" || name === "failure") && !busy(kind));
  const missing = kinds
    .flatMap((kind) =>
      names.filter((name) => reachable(kind, name)).map((name) => `${kind}:${name}`),
    )
    .filter((pair) => !rows.has(pair));
  expect(missing).toEqual([]);
});
