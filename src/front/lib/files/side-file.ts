export type SideTarget = { path: string; line: number; column?: number };
export type SideFileState =
  | { kind: "closed" }
  | { kind: "loading"; target: SideTarget; restore: boolean; changed: boolean }
  | {
      kind: "shown";
      path: string;
      requested: string;
      wait: "none" | "timer" | "visual";
      inflight: "none" | "edit" | "auto";
    }
  | {
      kind: "replacing";
      path: string;
      requested: string;
      target: SideTarget;
      changed: boolean;
    };
export type SideFileEvent =
  | { type: "open"; target: SideTarget }
  | { type: "reopen"; target: SideTarget }
  | { type: "close"; how: "full" | "close" }
  | { type: "leave" }
  | { type: "back"; remembered?: SideTarget; wide: boolean }
  | { type: "request"; source: "edit" | "visualEnd" }
  | { type: "response"; path: string }
  | { type: "failure"; status: number; message: string }
  | { type: "changed"; path: string }
  | { type: "tick"; visual: boolean }
  | { type: "resize" }
  | { type: "hide" }
  | { type: "delete" };
export type SideFileEffect =
  | { type: "fetch"; path: string; purpose: "open" | "edit" | "auto" }
  | { type: "abort" }
  | { type: "wait" }
  | { type: "stopWait" }
  | { type: "show"; target: SideTarget; restore: boolean }
  | { type: "refresh"; auto: boolean }
  | { type: "place"; target: SideTarget }
  | { type: "replaceWithMessage"; message: string }
  | { type: "error"; message: string }
  | { type: "reloadTree" }
  | { type: "remember"; path: string }
  | { type: "forget" }
  | { type: "full"; path: string }
  | { type: "focusConversation" };
export type SideFileTransition = { state: SideFileState; effects: SideFileEffect[] };

export const closedSideFile: SideFileState = { kind: "closed" };

const stay = (state: SideFileState, effects: SideFileEffect[] = []): SideFileTransition => ({
  state,
  effects,
});

const missingFile = (status: number): SideFileEffect[] =>
  status === 404 ? [{ type: "reloadTree" }] : [];

function loaded(
  target: SideTarget,
  path: string,
  restore: boolean,
  changed: boolean,
): SideFileTransition {
  return stay(
    {
      kind: "shown",
      path,
      requested: target.path,
      wait: "none",
      inflight: changed ? "auto" : "none",
    },
    [
      { type: "show", target, restore },
      { type: "remember", path },
      ...(changed ? [{ type: "fetch", path, purpose: "auto" } as const] : []),
    ],
  );
}

function closeShown(path: string, how: "full" | "close"): SideFileTransition {
  return stay(closedSideFile, [
    { type: "abort" },
    { type: "stopWait" },
    { type: "forget" },
    how === "full" ? { type: "full", path } : { type: "focusConversation" },
  ]);
}

function fromClosed(state: SideFileState, event: SideFileEvent): SideFileTransition {
  if (event.type === "open")
    return stay({ kind: "loading", target: event.target, restore: false, changed: false }, [
      { type: "fetch", path: event.target.path, purpose: "open" },
    ]);
  if (event.type === "back" && event.remembered && event.wide)
    return stay({ kind: "loading", target: event.remembered, restore: true, changed: false }, [
      { type: "fetch", path: event.remembered.path, purpose: "open" },
    ]);
  return stay(state);
}

function fromLoading(
  state: Extract<SideFileState, { kind: "loading" }>,
  event: SideFileEvent,
): SideFileTransition {
  switch (event.type) {
    case "reopen":
      return stay({ kind: "loading", target: event.target, restore: false, changed: false }, [
        { type: "fetch", path: event.target.path, purpose: "open" },
      ]);
    case "leave":
    case "delete":
      return stay(closedSideFile, [{ type: "abort" }]);
    case "response":
      return loaded(state.target, event.path, state.restore, state.changed);
    case "failure":
      return stay(closedSideFile, [
        { type: "error", message: event.message },
        ...(state.restore && event.status === 404 ? [{ type: "forget" } as const] : []),
        ...missingFile(event.status),
      ]);
    case "changed":
      return stay(event.path === state.target.path ? { ...state, changed: true } : state);
    default:
      return stay(state);
  }
}

function fromShown(
  state: Extract<SideFileState, { kind: "shown" }>,
  event: SideFileEvent,
): SideFileTransition {
  switch (event.type) {
    case "reopen":
      return event.target.path === state.path || event.target.path === state.requested
        ? stay(state, [{ type: "place", target: event.target }])
        : stay(
            {
              kind: "replacing",
              path: state.path,
              requested: state.requested,
              target: event.target,
              changed: false,
            },
            [{ type: "stopWait" }, { type: "fetch", path: event.target.path, purpose: "open" }],
          );
    case "close":
      return closeShown(state.path, event.how);
    case "leave":
    case "delete":
      return stay(closedSideFile, [{ type: "abort" }, { type: "stopWait" }]);
    case "request":
      if (event.source === "edit")
        return stay({ ...state, inflight: "edit" }, [
          { type: "fetch", path: state.path, purpose: "edit" },
        ]);
      return state.wait === "visual"
        ? stay({ ...state, wait: "none", inflight: "auto" }, [
            { type: "fetch", path: state.path, purpose: "auto" },
          ])
        : stay(state);
    case "response":
      return state.inflight === "none"
        ? stay(state)
        : stay({ ...state, inflight: "none" }, [
            { type: "refresh", auto: state.inflight === "auto" },
          ]);
    case "failure":
      if (state.inflight === "none") return stay(state);
      return stay({ ...state, inflight: "none" }, [
        state.inflight === "edit" || event.status === 404
          ? { type: "replaceWithMessage", message: event.message }
          : { type: "error", message: event.message },
      ]);
    case "changed":
      return event.path === state.path
        ? stay({ ...state, wait: "timer" }, [{ type: "wait" }])
        : stay(state);
    case "tick":
      if (state.wait !== "timer") return stay(state);
      return event.visual
        ? stay({ ...state, wait: "visual" })
        : stay({ ...state, wait: "none", inflight: "auto" }, [
            { type: "fetch", path: state.path, purpose: "auto" },
          ]);
    default:
      return stay(state);
  }
}

function fromReplacing(
  state: Extract<SideFileState, { kind: "replacing" }>,
  event: SideFileEvent,
): SideFileTransition {
  switch (event.type) {
    case "reopen":
      return stay({ ...state, target: event.target, changed: false }, [
        { type: "fetch", path: event.target.path, purpose: "open" },
      ]);
    case "close":
      return closeShown(state.path, event.how);
    case "leave":
    case "delete":
      return stay(closedSideFile, [{ type: "abort" }]);
    case "response":
      return loaded(state.target, event.path, false, state.changed);
    case "failure":
      return stay(
        {
          kind: "shown",
          path: state.path,
          requested: state.requested,
          wait: "none",
          inflight: "none",
        },
        [{ type: "error", message: event.message }, ...missingFile(event.status)],
      );
    case "changed":
      return stay(event.path === state.target.path ? { ...state, changed: true } : state);
    default:
      return stay(state);
  }
}

export function transitionSideFile(state: SideFileState, event: SideFileEvent): SideFileTransition {
  switch (state.kind) {
    case "closed":
      return fromClosed(state, event);
    case "loading":
      return fromLoading(state, event);
    case "shown":
      return fromShown(state, event);
    case "replacing":
      return fromReplacing(state, event);
  }
}
