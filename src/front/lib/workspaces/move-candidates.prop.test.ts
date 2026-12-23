import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { moveCandidates, type MoveState, type MoveEvent } from "./move-candidates";

const projects = [{ id: "p", name: "shop-api", colorIndex: 0 }];
const ticket = { destination: "to", source: "from", request: 1 };
const closed = { phase: "closed" } as const;
const empty = {
  phase: "choosing",
  destination: "to",
  source: "",
  projects: [],
  selected: null,
  failed: false,
} as const;
const loading = { phase: "loading", ...ticket } as const;
const ready = { ...empty, source: "from", projects };
const chosen = { ...ready, selected: "p" };
const initial = [closed, chosen, loading];

type Outcome = "same" | "open" | "load" | "close" | "refresh" | "ready" | "error" | "pick";
type Row = [MoveEvent, Outcome, Outcome, Outcome];
const table: Row[] = [
  [{ type: "open", destination: "to" }, "open", "open", "open"],
  [{ type: "reopen", destination: "to" }, "open", "open", "open"],
  [{ type: "close" }, "close", "close", "close"],
  [{ type: "navigate" }, "close", "close", "close"],
  [{ type: "history" }, "close", "close", "close"],
  [{ type: "request", source: "from", request: 1 }, "same", "load", "load"],
  [{ type: "response", ...ticket, projects }, "same", "same", "ready"],
  [{ type: "failure", ...ticket, missing: false }, "same", "same", "error"],
  [{ type: "failure", ...ticket, missing: true }, "same", "same", "refresh"],
  [{ type: "response", ...ticket, request: 0, projects }, "same", "same", "same"],
  [{ type: "response", ...ticket, source: "other", projects }, "same", "same", "same"],
  [{ type: "failure", ...ticket, destination: "other", missing: true }, "same", "same", "same"],
  [{ type: "failure", ...ticket, request: 0, missing: true }, "same", "same", "same"],
  [{ type: "changed", sourceChanged: true }, "same", "open", "open"],
  [{ type: "changed", sourceChanged: false }, "same", "same", "same"],
  [{ type: "resize" }, "same", "same", "same"],
  [{ type: "hide" }, "same", "same", "same"],
  [{ type: "removed", id: "from" }, "same", "refresh", "refresh"],
  [{ type: "removed", id: "to" }, "same", "refresh", "refresh"],
  [{ type: "removed", id: "other" }, "same", "same", "same"],
  [{ type: "pick", id: "p" }, "same", "pick", "same"],
];

type Model = { state: MoveState };
function command([event, whenClosed, whenChoosing, whenLoading]: Row): fc.Command<Model, Model> {
  return {
    check: () => true,
    toString: () => JSON.stringify(event),
    run(model, real) {
      const before = model.state;
      const outcome = { closed: whenClosed, choosing: whenChoosing, loading: whenLoading }[
        before.phase
      ];
      let effect = "none";
      switch (outcome) {
        case "open":
          model.state = empty;
          break;
        case "load":
          model.state = loading;
          effect = "load";
          break;
        case "close":
          model.state = closed;
          break;
        case "refresh":
          if (
            event.type === "removed" &&
            event.id === "from" &&
            before.phase === "choosing" &&
            !before.source
          )
            break;
          model.state = closed;
          effect = "verify";
          break;
        case "ready":
          model.state = ready;
          break;
        case "error":
          model.state = { ...empty, failed: true };
          break;
        case "pick":
          if (before.phase === "choosing" && before.projects.length) model.state = chosen;
          break;
      }
      const result = moveCandidates(real.state, event);
      expect(result).toEqual({ state: model.state, effect });
      real.state = result.state;
    },
  };
}
test.prop([
  fc.commands(
    table.map((row) => fc.constant(command(row))),
    { maxCommands: 12 },
  ),
])("移動候補の全状態と出来事の組から操作を続け、最新の選択と取得だけを表示する", (commands) => {
  for (const state of initial)
    for (const row of table) {
      fc.modelRun(() => ({ model: { state }, real: { state } }), [command(row), ...commands]);
    }
});
