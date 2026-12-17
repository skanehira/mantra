import { fc } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import { prunedMessage, type ImprovementCheck } from "../../lib/improvement-check";
import {
  checkModeTransition,
  type CheckModeEffect,
  type CheckModeEvent,
  type CheckModeState,
} from "./improvement-check-mode";

type Kind = CheckModeState["kind"];
type Model = { kind: Kind; issued: number; sent: number };
type Expected = { kind: Kind; effects: CheckModeEffect[] };
const rows = new Set<string>();

function table(model: Model, event: CheckModeEvent): Expected {
  const same = { kind: model.kind, effects: [] };
  const key = (name: string) => rows.add(`${model.kind}:${name}`);
  const normal = (effects: CheckModeEffect[] = [{ type: "uncheckAll" }]) => ({
    kind: "normal" as const,
    effects,
  });
  switch (event.type) {
    case "open":
      key("open");
      return model.kind === "normal" ? { kind: "checking", effects: [] } : same;
    case "reopen":
      key("reopen");
      return normal();
    case "back":
      key("back");
      return normal();
    case "leave":
      key("leave");
      return model.kind === "normal" ? same : normal();
    case "send":
      key("send");
      if (model.kind !== "checking") return same;
      return {
        kind: "sending",
        effects: [{ type: "request", request: model.issued + 1, items: event.items }],
      };
    case "close":
      key("close");
      return model.kind === "checking" ? normal() : same;
    case "response": {
      const current = model.kind === "sending" && event.request === model.issued;
      key(current ? "response" : "staleResponse");
      if (!current) return same;
      return normal([
        { type: "uncheckAll" },
        { type: "reload" },
        { type: "message", text: `${model.sent} 件の反映を始めました` },
      ]);
    }
    case "failure": {
      const current = model.kind === "sending" && event.request === model.issued;
      key(current ? `failure-${event.status === 409 ? "conflict" : "other"}` : "staleFailure");
      if (!current) return same;
      return {
        kind: "checking",
        effects: [
          { type: "message", text: `反映できませんでした: ${event.message}` },
          ...(event.status === 409
            ? [{ type: "uncheck" as const, ids: event.ids }, { type: "reload" as const }]
            : []),
        ],
      };
    }
    case "external":
      key(`external-${event.removed.length > 0 ? "removed" : "kept"}`);
      if (model.kind !== "checking" || event.removed.length === 0) return same;
      return {
        kind: "checking",
        effects: [
          { type: "uncheck", ids: event.removed },
          { type: "message", text: prunedMessage },
        ],
      };
    case "tick":
    case "resize":
    case "hidden":
      key(event.type);
      return same;
  }
}

const items = fc.uniqueArray(
  fc.constantFrom("a", "b", "c").map((id): ImprovementCheck => ({ id, headCommit: `${id}1` })),
  { selector: (entry) => entry.id, minLength: 1 },
);
const ids = fc.subarray(["a", "b", "c"]);
type Which = "current" | "stale";
type Step =
  | Exclude<CheckModeEvent, { type: "response" } | { type: "failure" }>
  | { type: "response"; which: Which }
  | { type: "failure"; which: Which; status: number; ids: string[] };
const resolve = (step: Step, issued: number): CheckModeEvent => {
  if (step.type !== "response" && step.type !== "failure") return step;
  const request = step.which === "current" ? issued : issued - 1;
  return step.type === "response"
    ? { type: "response", request }
    : { type: "failure", request, status: step.status, message: "失敗", ids: step.ids };
};
const which = fc.constantFrom<Which>("current", "stale");
const event: fc.Arbitrary<Step> = fc.oneof(
  fc.constant({ type: "open" as const }),
  fc.constant({ type: "reopen" as const }),
  fc.constant({ type: "back" as const }),
  fc.constant({ type: "leave" as const }),
  fc.constant({ type: "close" as const }),
  fc.constant({ type: "tick" as const }),
  fc.constant({ type: "resize" as const }),
  fc.constant({ type: "hidden" as const }),
  items.map((checked) => ({ type: "send" as const, items: checked })),
  which.map((current) => ({ type: "response" as const, which: current })),
  fc.tuple(which, fc.constantFrom(409, 500, 503), ids).map(([current, status, failed]) => ({
    type: "failure" as const,
    which: current,
    status,
    ids: failed,
  })),
  ids.map((removed) => ({ type: "external" as const, removed })),
);
const start: fc.Arbitrary<CheckModeState> = fc
  .tuple(
    fc.constantFrom<Kind>("normal", "checking", "sending"),
    fc.integer({ min: 0, max: 3 }),
    fc.integer({ min: 1, max: 3 }),
  )
  .map(([kind, issued, sent]) => (kind === "sending" ? { kind, issued, sent } : { kind, issued }));

const kinds = ["normal", "checking", "sending"] as const;
const everyStep: Step[] = [
  { type: "open" },
  { type: "reopen" },
  { type: "back" },
  { type: "leave" },
  { type: "send", items: [{ id: "a", headCommit: "a1" }] },
  { type: "close" },
  { type: "tick" },
  { type: "resize" },
  { type: "hidden" },
  { type: "response", which: "current" },
  { type: "response", which: "stale" },
  { type: "failure", which: "current", status: 409, ids: ["a"] },
  { type: "failure", which: "current", status: 500, ids: [] },
  { type: "failure", which: "stale", status: 409, ids: ["a"] },
  { type: "external", removed: ["a"] },
  { type: "external", removed: [] },
];

it("スマホのチェックの表示は、状態機械の表のとおりに移って外で起こすことを返し、表のすべての組を通る", () => {
  rows.clear();
  for (const kind of kinds)
    for (const step of everyStep) {
      const state: CheckModeState =
        kind === "sending" ? { kind, issued: 1, sent: 2 } : { kind, issued: 1 };
      const model: Model = { kind, issued: 1, sent: kind === "sending" ? 2 : 0 };
      const item = resolve(step, model.issued);
      const actual = checkModeTransition(state, item);
      expect({ kind: actual.state.kind, effects: actual.effects }).toEqual(table(model, item));
    }
  fc.assert(
    fc.property(start, fc.array(event, { maxLength: 30 }), (initial, events) => {
      let state = initial;
      let model: Model = {
        kind: initial.kind,
        issued: initial.issued,
        sent: initial.kind === "sending" ? initial.sent : 0,
      };
      for (const step of events) {
        const item = resolve(step, model.issued);
        const expected = table(model, item);
        const actual = checkModeTransition(state, item);
        expect({ kind: actual.state.kind, effects: actual.effects }).toEqual(expected);
        const request = expected.effects.find((effect) => effect.type === "request");
        model = {
          kind: expected.kind,
          issued: request?.type === "request" ? request.request : model.issued,
          sent: request?.type === "request" ? request.items.length : model.sent,
        };
        state = actual.state;
        expect(state.issued).toBe(model.issued);
      }
    }),
    { numRuns: 500 },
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
    "failure-conflict",
    "failure-other",
    "staleFailure",
    "external-removed",
    "external-kept",
    "tick",
    "resize",
    "hidden",
  ];
  const reachable = (kind: Kind, name: string) =>
    !(["response", "failure-conflict", "failure-other"].includes(name) && kind !== "sending");
  const missing = kinds
    .flatMap((kind) =>
      names.filter((name) => reachable(kind, name)).map((name) => `${kind}:${name}`),
    )
    .filter((pair) => !rows.has(pair));
  expect(missing).toEqual([]);
});
