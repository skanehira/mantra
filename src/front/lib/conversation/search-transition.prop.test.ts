import { fc } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import {
  isSearchRequest,
  stepSearch,
  type SearchEffect,
  type SearchEvent,
  type SearchSlot,
  type SearchState,
} from "./search-transition";

const events: SearchEvent[] = [
  { kind: "open", query: "" },
  { kind: "open", query: "在庫" },
  { kind: "open", query: "予約" },
  { kind: "reopen" },
  { kind: "close" },
  { kind: "navigate" },
  { kind: "history" },
  { kind: "request", slot: "search", id: 2, query: "在庫" },
  { kind: "request", slot: "preview", id: 3 },
  { kind: "response", slot: "search", id: 2 },
  { kind: "response", slot: "search", id: 1 },
  { kind: "failure", slot: "preview", id: 3 },
  { kind: "failure", slot: "preview", id: 1 },
  { kind: "update" },
  { kind: "time" },
  { kind: "resize" },
  { kind: "hide" },
  { kind: "delete" },
];

type Phase = "none" | "previous" | "open";
type Model = {
  phase: Phase;
  query: string;
  requests: Partial<Record<SearchSlot, number>>;
};

function modelStep(state: Model, event: SearchEvent): { state: Model; effects: SearchEffect[] } {
  const clear = (slot: SearchSlot) => {
    const requests = { ...state.requests };
    delete requests[slot];
    return { ...state, requests };
  };
  switch (event.kind) {
    case "open":
      if (state.phase === "open") return { state, effects: [] };
      if (state.phase === "previous" && event.query.trim() === "")
        return {
          state: { phase: "open", query: state.query, requests: {} },
          effects: ["focus", "restoreState"],
        };
      return {
        state: { phase: "open", query: event.query, requests: {} },
        effects: event.query.trim() ? ["focus", "startSearch"] : ["focus"],
      };
    case "reopen":
      return { state, effects: [] };
    case "close":
      if (state.phase !== "open") return { state, effects: [] };
      return {
        state: { phase: "previous", query: state.query, requests: {} },
        effects: ["abort", "restore"],
      };
    case "navigate":
    case "history":
      if (state.phase !== "open") return { state, effects: [] };
      return {
        state: { phase: "previous", query: state.query, requests: {} },
        effects: ["abort"],
      };
    case "request":
      if (state.phase !== "open") return { state, effects: [] };
      return {
        state: {
          ...state,
          ...(event.slot === "search" && event.query !== undefined ? { query: event.query } : {}),
          requests:
            event.slot === "search"
              ? { search: event.id }
              : { ...state.requests, [event.slot]: event.id },
        },
        effects: ["loading"],
      };
    case "response":
    case "failure": {
      if (state.phase !== "open" || state.requests[event.slot] !== event.id)
        return { state, effects: ["discard"] };
      return {
        state: clear(event.slot),
        effects: [event.kind === "response" ? "accept" : "showFailure"],
      };
    }
    case "update":
    case "time":
    case "resize":
    case "hide":
    case "delete":
      return { state, effects: [] };
  }
}

const start = (phase: Phase): SearchState =>
  phase === "open"
    ? { phase: "open", query: "在庫", requests: { search: 2, preview: 3 } }
    : phase === "previous"
      ? { phase: "previous", query: "在庫", requests: {} }
      : { phase: "none", query: "", requests: {} };

const row = (phase: Phase, event: SearchEvent) => `${phase}:${JSON.stringify(event)}`;

it("状態機械: 会話検索の fuzzy finder の表の全組で、次の状態と外で起こすことが一致する", () => {
  const phases: Phase[] = ["none", "previous", "open"];
  const required = new Set<string>();
  for (const phase of phases) for (const event of events) required.add(row(phase, event));
  const visited = new Set<string>();
  const check = (model: Model, real: SearchState, event: SearchEvent) => {
    const expected = modelStep(model, event);
    const result = stepSearch(real, event);
    expect({ state: result.state, effects: result.effects }).toEqual(expected);
    visited.add(row(model.phase, event));
    return expected.state;
  };
  for (const phase of phases)
    for (const event of events) {
      const initial = start(phase);
      check(initial, initial, event);
    }
  expect([...required].every((entry) => visited.has(entry))).toBe(true);

  const commands = events.map(
    (event, index) =>
      ({
        check: () => true,
        run(model: Model, real: { state: SearchState }) {
          const expected = modelStep(model, event);
          const actual = stepSearch(real.state, event);
          expect({ state: actual.state, effects: actual.effects }).toEqual(expected);
          visited.add(row(model.phase, event));
          model.phase = expected.state.phase;
          model.query = expected.state.query;
          model.requests = expected.state.requests;
          real.state = actual.state;
        },
        toString: () => JSON.stringify(events[index]),
      }) satisfies fc.Command<Model, { state: SearchState }>,
  );
  fc.assert(
    fc.property(
      fc.commands(
        commands.map((command) => fc.constant(command)),
        { maxCommands: 20 },
      ),
      (list) => {
        const initial = start("open");
        fc.modelRun(() => ({ model: { ...initial }, real: { state: initial } }), list);
      },
    ),
  );
});

it("今の要求の番号と一致するときだけ、その読み取りの応答を受け取る", () => {
  const state = start("open");
  expect(isSearchRequest(state, "search", 2)).toBe(true);
  expect(isSearchRequest(state, "search", 1)).toBe(false);
  expect(isSearchRequest({ ...state, phase: "previous" }, "search", 2)).toBe(false);
  expect(stepSearch(state, { kind: "response", slot: "search", id: 1 })).toEqual({
    state,
    effects: ["discard"],
  });
  expect(stepSearch(state, { kind: "response", slot: "search", id: 2 })).toEqual({
    state: { ...state, requests: { preview: 3 } },
    effects: ["accept"],
  });
});
