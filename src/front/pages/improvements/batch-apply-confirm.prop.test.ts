import { fc } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import { prunedMessage, type ImprovementCheck } from "../../lib/improvement-check";
import {
  batchTransition,
  type BatchEffect,
  type BatchEvent,
  type BatchState,
} from "./batch-apply-confirm";

type Kind = BatchState["kind"];
type Model = { kind: Kind; issued: number; sent: string[] };
type Expected = { kind: Kind; effects: BatchEffect[] };
const rows = new Set<string>();

function table(model: Model, event: BatchEvent): Expected {
  const same = { kind: model.kind, effects: [] };
  const key = (name: string) => rows.add(`${model.kind}:${name}`);
  const dropSent: BatchEffect[] =
    model.kind === "sending" ? [{ type: "uncheck", ids: model.sent }] : [];
  switch (event.type) {
    case "open":
      key("open");
      return { kind: "idle", effects: dropSent };
    case "reopen":
      key("reopen");
      return { kind: "idle", effects: [] };
    case "back":
      key("back");
      return { kind: "idle", effects: dropSent };
    case "leave":
      key("leave");
      return { kind: "idle", effects: dropSent };
    case "send":
      key("send");
      if (model.kind === "idle")
        return { kind: "confirming", effects: [{ type: "focus", target: "no" }] };
      if (model.kind === "confirming")
        return {
          kind: "sending",
          effects: [{ type: "request", request: model.issued + 1, items: event.items }],
        };
      return same;
    case "close":
      key(`close-${event.via}`);
      if (model.kind === "idle")
        return { kind: "idle", effects: event.via === "clear" ? [{ type: "uncheckAll" }] : [] };
      if (model.kind === "confirming")
        return {
          kind: "idle",
          effects: event.via === "blur" ? [] : [{ type: "focus", target: "apply" }],
        };
      return same;
    case "response": {
      const current = model.kind === "sending" && event.request === model.issued;
      key(current ? "response" : "staleResponse");
      if (!current) return same;
      return {
        kind: "idle",
        effects: [
          { type: "uncheckAll" },
          { type: "reload" },
          { type: "message", kind: "info", text: `${model.sent.length} 件の反映を始めました` },
        ],
      };
    }
    case "failure": {
      const current = model.kind === "sending" && event.request === model.issued;
      key(current ? `failure-${event.status === 409 ? "conflict" : "other"}` : "staleFailure");
      if (!current) return same;
      return {
        kind: "idle",
        effects: [
          { type: "message", kind: "error", text: event.message },
          ...(event.status === 409
            ? [{ type: "uncheck" as const, ids: event.ids }, { type: "reload" as const }]
            : []),
        ],
      };
    }
    case "external": {
      key(`external-${event.removed.length > 0 ? "removed" : "kept"}`);
      if (model.kind === "sending" || event.removed.length === 0) return same;
      return {
        kind: "idle",
        effects: [
          { type: "uncheck", ids: event.removed },
          { type: "message", kind: "info", text: prunedMessage },
        ],
      };
    }
    case "tick":
    case "resize":
    case "hidden":
      key(event.type);
      return same;
  }
}

const checks = fc.uniqueArray(
  fc.constantFrom("a", "b", "c").map((id): ImprovementCheck => ({ id, headCommit: `${id}1` })),
  { selector: (entry) => entry.id, minLength: 1 },
);
const ids = fc.subarray(["a", "b", "c"]);
type Which = "current" | "stale";
type Step =
  | Exclude<BatchEvent, { type: "response" } | { type: "failure" }>
  | { type: "response"; which: Which }
  | { type: "failure"; which: Which; status: number; ids: string[] };
const resolve = (step: Step, issued: number): BatchEvent => {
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
  fc.constant({ type: "tick" as const }),
  fc.constant({ type: "resize" as const }),
  fc.constant({ type: "hidden" as const }),
  checks.map((items) => ({ type: "send" as const, items })),
  fc.constantFrom("clear", "answer", "blur").map((via) => ({ type: "close" as const, via })),
  which.map((current) => ({ type: "response" as const, which: current })),
  fc.tuple(which, fc.constantFrom(409, 500, 503), ids).map(([current, status, failed]) => ({
    type: "failure" as const,
    which: current,
    status,
    ids: failed,
  })),
  ids.map((removed) => ({ type: "external" as const, removed })),
);
const start: fc.Arbitrary<BatchState> = fc
  .tuple(
    fc.constantFrom<Kind>("idle", "confirming", "sending"),
    fc.integer({ min: 0, max: 3 }),
    fc.subarray(["a", "b", "c"], { minLength: 1 }),
  )
  .map(([kind, issued, sent]) => (kind === "sending" ? { kind, issued, sent } : { kind, issued }));

const kinds = ["idle", "confirming", "sending"] as const;
const everyStep: Step[] = [
  { type: "open" },
  { type: "reopen" },
  { type: "back" },
  { type: "leave" },
  { type: "send", items: [{ id: "a", headCommit: "a1" }] },
  { type: "close", via: "clear" },
  { type: "close", via: "answer" },
  { type: "close", via: "blur" },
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

it("まとめた反映の確認は、状態機械の表のとおりに移って外で起こすことを返し、表のすべての組を通る", () => {
  rows.clear();
  for (const kind of kinds)
    for (const step of everyStep) {
      const state: BatchState =
        kind === "sending" ? { kind, issued: 1, sent: ["a", "b"] } : { kind, issued: 1 };
      const model: Model = { kind, issued: 1, sent: kind === "sending" ? ["a", "b"] : [] };
      const item = resolve(step, model.issued);
      const actual = batchTransition(state, item);
      expect({ kind: actual.state.kind, effects: actual.effects }).toEqual(table(model, item));
    }
  fc.assert(
    fc.property(start, fc.array(event, { maxLength: 30 }), (initial, events) => {
      let state = initial;
      let model: Model = {
        kind: initial.kind,
        issued: initial.issued,
        sent: initial.kind === "sending" ? initial.sent : [],
      };
      for (const step of events) {
        const item = resolve(step, model.issued);
        const expected = table(model, item);
        const actual = batchTransition(state, item);
        expect({ kind: actual.state.kind, effects: actual.effects }).toEqual(expected);
        const request = expected.effects.find((effect) => effect.type === "request");
        model = {
          kind: expected.kind,
          issued: request?.type === "request" ? request.request : model.issued,
          sent: request?.type === "request" ? request.items.map((entry) => entry.id) : model.sent,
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
    "close-clear",
    "close-answer",
    "close-blur",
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
