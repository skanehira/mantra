import { fc, test } from "@fast-check/vitest";
import { afterAll, expect } from "vite-plus/test";
import {
  closedSideFile,
  transitionSideFile,
  type SideFileEffect,
  type SideFileEvent,
  type SideFileState,
  type SideTarget,
} from "./side-file";

type Kind = SideFileState["kind"];
type Expected = { state: SideFileState; effects: SideFileEffect[] };
const same = (state: SideFileState, effects: SideFileEffect[] = []): Expected => ({
  state,
  effects,
});
const ignored = (state: SideFileState): Expected => same(state);
const fetch = (path: string, purpose: "open" | "edit" | "auto"): SideFileEffect => ({
  type: "fetch",
  path,
  purpose,
});
const shownAfter = (
  target: SideTarget,
  path: string,
  restore: boolean,
  changed: boolean,
): Expected =>
  same(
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
      ...(changed ? [fetch(path, "auto")] : []),
    ],
  );
const closing = (
  path: string,
  how: Extract<SideFileEvent, { type: "close" }>["how"],
): SideFileEffect[] => [
  { type: "abort" },
  { type: "stopWait" },
  { type: "forget" },
  how === "full" ? { type: "full", path } : { type: "focusConversation" },
];

type Rows = {
  [K in Kind]: {
    [E in SideFileEvent["type"]]: (
      s: Extract<SideFileState, { kind: K }>,
      e: Extract<SideFileEvent, { type: E }>,
    ) => Expected;
  };
};
const table: Rows = {
  closed: {
    open: (_s, e) =>
      same({ kind: "loading", target: e.target, restore: false, changed: false }, [
        fetch(e.target.path, "open"),
      ]),
    reopen: ignored,
    close: ignored,
    leave: ignored,
    back: (s, e) =>
      e.remembered && e.wide
        ? same({ kind: "loading", target: e.remembered, restore: true, changed: false }, [
            fetch(e.remembered.path, "open"),
          ])
        : same(s),
    request: ignored,
    response: ignored,
    failure: ignored,
    changed: ignored,
    tick: ignored,
    resize: ignored,
    hide: ignored,
    delete: ignored,
  },
  loading: {
    open: ignored,
    reopen: (_s, e) =>
      same({ kind: "loading", target: e.target, restore: false, changed: false }, [
        fetch(e.target.path, "open"),
      ]),
    close: ignored,
    leave: () => same(closedSideFile, [{ type: "abort" }]),
    back: ignored,
    request: ignored,
    response: (s, e) => shownAfter(s.target, e.path, s.restore, s.changed),
    failure: (s, e) =>
      same(closedSideFile, [
        { type: "error", message: e.message },
        ...(s.restore && e.status === 404 ? [{ type: "forget" } as const] : []),
        ...(e.status === 404 ? [{ type: "reloadTree" } as const] : []),
      ]),
    changed: (s, e) => same(e.path === s.target.path ? { ...s, changed: true } : s),
    tick: ignored,
    resize: ignored,
    hide: ignored,
    delete: () => same(closedSideFile, [{ type: "abort" }]),
  },
  shown: {
    open: ignored,
    reopen: (s, e) =>
      e.target.path === s.path || e.target.path === s.requested
        ? same(s, [{ type: "place", target: e.target }])
        : same(
            {
              kind: "replacing",
              path: s.path,
              requested: s.requested,
              target: e.target,
              changed: false,
            },
            [{ type: "stopWait" }, fetch(e.target.path, "open")],
          ),
    close: (s, e) => same(closedSideFile, closing(s.path, e.how)),
    leave: () => same(closedSideFile, [{ type: "abort" }, { type: "stopWait" }]),
    back: ignored,
    request: (s, e) =>
      e.source === "edit"
        ? same({ ...s, inflight: "edit" }, [fetch(s.path, "edit")])
        : s.wait === "visual"
          ? same({ ...s, wait: "none", inflight: "auto" }, [fetch(s.path, "auto")])
          : same(s),
    response: (s) =>
      s.inflight === "none"
        ? same(s)
        : same({ ...s, inflight: "none" }, [{ type: "refresh", auto: s.inflight === "auto" }]),
    failure: (s, e) =>
      s.inflight === "none"
        ? same(s)
        : same({ ...s, inflight: "none" }, [
            s.inflight === "edit" || e.status === 404
              ? { type: "replaceWithMessage", message: e.message }
              : { type: "error", message: e.message },
          ]),
    changed: (s, e) =>
      e.path === s.path ? same({ ...s, wait: "timer" }, [{ type: "wait" }]) : same(s),
    tick: (s, e) =>
      s.wait !== "timer"
        ? same(s)
        : e.visual
          ? same({ ...s, wait: "visual" })
          : same({ ...s, wait: "none", inflight: "auto" }, [fetch(s.path, "auto")]),
    resize: ignored,
    hide: ignored,
    delete: () => same(closedSideFile, [{ type: "abort" }, { type: "stopWait" }]),
  },
  replacing: {
    open: ignored,
    reopen: (s, e) =>
      same({ ...s, target: e.target, changed: false }, [fetch(e.target.path, "open")]),
    close: (s, e) => same(closedSideFile, closing(s.path, e.how)),
    leave: () => same(closedSideFile, [{ type: "abort" }]),
    back: ignored,
    request: ignored,
    response: (s, e) => shownAfter(s.target, e.path, false, s.changed),
    failure: (s, e) =>
      same(
        { kind: "shown", path: s.path, requested: s.requested, wait: "none", inflight: "none" },
        [
          { type: "error", message: e.message },
          ...(e.status === 404 ? [{ type: "reloadTree" } as const] : []),
        ],
      ),
    changed: (s, e) => same(e.path === s.target.path ? { ...s, changed: true } : s),
    tick: ignored,
    resize: ignored,
    hide: ignored,
    delete: () => same(closedSideFile, [{ type: "abort" }]),
  },
};

const covered = new Set<string>();
const allPairs = (Object.keys(table) as Kind[]).flatMap((kind) =>
  Object.keys(table[kind]).map((event) => `${kind}:${event}`),
);
type Model = { state: SideFileState };
class Apply implements fc.Command<Model, Model> {
  readonly event: SideFileEvent;
  constructor(event: SideFileEvent) {
    this.event = event;
  }
  check = () => true;
  run(model: Model, real: Model): void {
    covered.add(`${model.state.kind}:${this.event.type}`);
    const row = table[model.state.kind][this.event.type] as (
      s: SideFileState,
      e: SideFileEvent,
    ) => Expected;
    const expected = row(model.state, this.event);
    const actual = transitionSideFile(real.state, this.event);
    expect(actual).toEqual(expected);
    model.state = expected.state;
    real.state = actual.state;
  }
  toString = () => JSON.stringify(this.event);
}

const paths = ["src/order.ts", "/Users/me/memo/a.markdown", "~/memo/a.markdown"];
const targets = fc
  .tuple(fc.constantFrom(...paths), fc.integer({ min: 1, max: 3 }))
  .map(([path, line]): SideTarget => ({ path, line }));
const events: fc.Arbitrary<SideFileEvent> = fc.oneof(
  targets.map((target) => ({ type: "open", target }) as const),
  targets.map((target) => ({ type: "reopen", target }) as const),
  fc.constantFrom("full", "close").map((how) => ({ type: "close", how }) as const),
  fc
    .tuple(fc.option(targets, { nil: undefined }), fc.boolean())
    .map(([remembered, wide]) => ({ type: "back", remembered, wide }) as const),
  fc.constantFrom("edit", "visualEnd").map((source) => ({ type: "request", source }) as const),
  fc.constantFrom(...paths).map((path) => ({ type: "response", path }) as const),
  fc.constantFrom(404, 500).map(
    (status) =>
      ({
        type: "failure",
        status,
        message: status === 404 ? "ファイルがありません" : "失敗",
      }) as const,
  ),
  fc.constantFrom(...paths).map((path) => ({ type: "changed", path }) as const),
  fc.boolean().map((visual) => ({ type: "tick", visual }) as const),
  fc.constantFrom(...(["leave", "resize", "hide", "delete"] as const).map((type) => ({ type }))),
);
const startStates: fc.Arbitrary<SideFileState> = fc.oneof(
  fc.constant(closedSideFile),
  fc
    .tuple(targets, fc.boolean(), fc.boolean())
    .map(([target, restore, changed]) => ({ kind: "loading", target, restore, changed }) as const),
  fc
    .tuple(
      fc.constantFrom(...paths),
      fc.constantFrom(...paths),
      fc.constantFrom("none", "timer", "visual" as const),
      fc.constantFrom("none", "edit", "auto" as const),
    )
    .map(
      ([path, requested, wait, inflight]) =>
        ({ kind: "shown", path, requested, wait, inflight }) as const,
    ),
  fc
    .tuple(fc.constantFrom(...paths), fc.constantFrom(...paths), targets, fc.boolean())
    .map(
      ([path, requested, target, changed]) =>
        ({ kind: "replacing", path, requested, target, changed }) as const,
    ),
);

test.prop([startStates, fc.commands([events.map((event) => new Apply(event))], { size: "+1" })], {
  numRuns: 400,
})(
  "会話の横のファイルは、どの状態から出来事が届いても、表のとおりに状態を移し、外で起こすことを返す",
  (start, commands) => {
    fc.modelRun(() => ({ model: { state: start }, real: { state: start } }), commands);
  },
);

afterAll(() => {
  expect(allPairs.filter((pair) => !covered.has(pair))).toEqual([]);
});
