import { fc } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import {
  isResumeRequest,
  stepResume,
  type ResumeEvent,
  type ResumeSlot,
  type ResumeState,
} from "./resume-transition";
import { stepCliImport, type CliImportEvent, type CliImportState } from "./import-cli-transition";

type Stage = "projects" | "conversations";
type Model = {
  mode: "closed" | Stage;
  previous: Stage | null;
  requests: Partial<Record<ResumeSlot, number>>;
};
type Effect =
  | "listProjects"
  | "listConversations"
  | "abort"
  | "restore"
  | "restoreState"
  | "loading"
  | "accept"
  | "showFailure";

function modelStep(state: Model, event: ResumeEvent): { state: Model; effects: Effect[] } {
  switch (event.kind) {
    case "open": {
      if (state.mode !== "closed") return { state, effects: [] };
      if (state.previous !== null)
        return {
          state: { mode: state.previous, previous: null, requests: {} },
          effects: ["restoreState"],
        };
      return {
        state: {
          mode: event.project ? "conversations" : "projects",
          previous: null,
          requests: {},
        },
        effects: [event.project ? "listConversations" : "listProjects"],
      };
    }
    case "chooseProject": {
      if (state.mode === "closed") return { state, effects: [] };
      return {
        state: {
          mode: event.project ? "conversations" : "projects",
          previous: null,
          requests: {},
        },
        effects: ["abort", event.project ? "listConversations" : "listProjects"],
      };
    }
    case "close":
      if (state.mode === "closed") return { state, effects: [] };
      return {
        state: { mode: "closed", previous: state.mode, requests: {} },
        effects: ["abort", "restore"],
      };
    case "navigate":
    case "history":
      if (state.mode === "closed") return { state, effects: [] };
      return {
        state: { mode: "closed", previous: state.mode, requests: {} },
        effects: ["abort"],
      };
    case "request":
      if (state.mode === "closed") return { state, effects: [] };
      return {
        state: { ...state, requests: { ...state.requests, [event.slot]: event.id } },
        effects: ["loading"],
      };
    case "response":
    case "failure": {
      if (state.mode === "closed" || state.requests[event.slot] !== event.id)
        return { state, effects: [] };
      const requests = { ...state.requests };
      delete requests[event.slot];
      return {
        state: { ...state, requests },
        effects: [event.kind === "response" ? "accept" : "showFailure"],
      };
    }
    default:
      return { state, effects: [] };
  }
}

const label = (state: Pick<ResumeState, "mode" | "previous">) =>
  state.mode !== "closed"
    ? state.mode
    : state.previous === null
      ? "closed-none"
      : "closed-previous";

it("状態機械: 会話を探すモーダルの表の全組で、次の状態と外で起こすことが一致する", () => {
  const events: ResumeEvent[] = [
    { kind: "open", project: false },
    { kind: "open", project: true },
    { kind: "reopen" },
    { kind: "close" },
    { kind: "navigate" },
    { kind: "history" },
    { kind: "chooseProject", project: true },
    { kind: "chooseProject", project: false },
    { kind: "request", slot: "preview", id: 2 },
    { kind: "response", slot: "preview", id: 1 },
    { kind: "response", slot: "preview", id: 2 },
    { kind: "failure", slot: "preview", id: 2 },
    { kind: "update" },
    { kind: "time" },
    { kind: "resize" },
    { kind: "hide" },
    { kind: "delete" },
  ];
  const starts: ResumeState[] = [
    { mode: "closed", previous: null, requests: {} },
    { mode: "closed", previous: "projects", requests: {} },
    { mode: "closed", previous: "conversations", requests: {} },
    { mode: "projects", previous: null, requests: { preview: 2 } },
    { mode: "conversations", previous: null, requests: { preview: 2 } },
  ];
  const labels = ["closed-none", "closed-previous", "projects", "conversations"] as const;
  const required = new Set<string>();
  for (const name of labels)
    for (let index = 0; index < events.length; index += 1) required.add(`${name}:${index}`);
  const visited = new Set<string>();
  for (const initial of starts)
    for (const [index, event] of events.entries()) {
      const expected = modelStep(
        { mode: initial.mode, previous: initial.previous, requests: initial.requests },
        event,
      );
      const result = stepResume(initial, event);
      expect({ state: result.state, effects: result.effects }).toEqual(expected);
      visited.add(`${label(initial)}:${index}`);
    }
  expect([...required].every((entry) => visited.has(entry))).toBe(true);

  const commands = events.map(
    (event, index) =>
      ({
        check: () => true,
        run(model: Model, real: { state: ResumeState }) {
          const expected = modelStep(model, event);
          const actual = stepResume(real.state, event);
          expect({ state: actual.state, effects: actual.effects }).toEqual(expected);
          visited.add(`${label(model)}:${index}`);
          model.mode = expected.state.mode;
          model.previous = expected.state.previous;
          model.requests = expected.state.requests;
          real.state = actual.state;
        },
        toString: () => JSON.stringify(events[index]),
      }) satisfies fc.Command<Model, { state: ResumeState }>,
  );
  fc.assert(
    fc.property(
      fc.commands(
        commands.map((command) => fc.constant(command)),
        { maxCommands: 20 },
      ),
      (list) => {
        const initial: ResumeState = {
          mode: "conversations",
          previous: null,
          requests: { preview: 2 },
        };
        fc.modelRun(
          () => ({
            model: { mode: initial.mode, previous: initial.previous, requests: initial.requests },
            real: { state: initial },
          }),
          list,
        );
      },
    ),
  );
});

it("閉じている間は読み取りの要求の応答を受け取らない", () => {
  expect(
    isResumeRequest({ mode: "closed", previous: "conversations", requests: {} }, "preview", 2),
  ).toBe(false);
});

it("CLI 引き継ぎの各状態と出来事を照合し、閉じた後の応答は通知だけにする", () => {
  const states = ["idle", "workspace", "pending", "detached"] as const;
  const events: CliImportEvent[] = [
    "open",
    "reopen",
    "close",
    "backdrop",
    "navigate",
    "history",
    "send",
    "success",
    "workspaceRequired",
    "failure",
    "update",
    "time",
    "resize",
    "hide",
    "delete",
  ];
  const table: Record<CliImportState, string[]> = {
    idle: [
      "pending:send",
      "idle:",
      "idle:close",
      "idle:close",
      "idle:",
      "idle:",
      "idle:",
      "idle:",
      "idle:",
      "idle:",
      "idle:",
      "idle:",
      "idle:",
      "idle:",
      "idle:",
    ],
    workspace: [
      "workspace:",
      "workspace:",
      "idle:back",
      "idle:close",
      "idle:",
      "idle:",
      "pending:send",
      "workspace:",
      "workspace:",
      "workspace:",
      "workspace:",
      "workspace:",
      "workspace:",
      "workspace:",
      "workspace:",
    ],
    pending: [
      "pending:",
      "pending:",
      "detached:close",
      "detached:close",
      "detached:",
      "detached:",
      "pending:",
      "idle:navigate",
      "workspace:chooseWorkspace",
      "idle:showFailure",
      "pending:",
      "pending:",
      "pending:",
      "pending:",
      "pending:",
    ],
    detached: [
      "detached:",
      "detached:",
      "detached:",
      "detached:",
      "detached:",
      "detached:",
      "detached:",
      "idle:notifySuccess",
      "idle:notifyFailure",
      "idle:notifyFailure",
      "detached:",
      "detached:",
      "detached:",
      "detached:",
      "detached:",
    ],
  };
  const visited = new Set<string>();
  const command = (
    event: CliImportEvent,
  ): fc.Command<{ state: CliImportState }, { state: CliImportState }> => ({
    check: () => true,
    run(model, real) {
      const from = model.state;
      const expected = table[from][events.indexOf(event)]!;
      const next = stepCliImport(real.state, event);
      expect(`${next.state}:${next.effect ?? ""}`).toBe(expected);
      model.state = expected.split(":")[0] as CliImportState;
      real.state = next.state;
      visited.add(`${from}:${event}`);
    },
    toString: () => event,
  });
  const start = (state: CliImportState) => ({ model: { state }, real: { state } });
  for (const state of states)
    for (const event of events) fc.modelRun(() => start(state), [command(event)]);
  expect(visited.size).toBe(states.length * events.length);
  fc.assert(
    fc.property(fc.commands(events.map((event) => fc.constant(command(event)))), (commands) => {
      fc.modelRun(() => start("idle"), commands);
    }),
  );
});
