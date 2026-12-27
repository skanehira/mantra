import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  fileViewTransition,
  initialFileView,
  type FileViewEffect,
  type FileViewEvent,
  type FileViewState,
} from "./file-view";

function expected(
  state: FileViewState,
  event: FileViewEvent,
): { state: FileViewState; effects: FileViewEffect[] } {
  const discard: FileViewEffect[] = state.status === "loading" ? [{ type: "discard" }] : [];
  switch (event.type) {
    case "open":
    case "reopen":
      return { state: initialFileView, effects: discard };
    case "close":
      if (state.status === "loading") return { state: initialFileView, effects: discard };
      if (state.status === "file") return { state: initialFileView, effects: [] };
      return { state, effects: [] };
    case "request":
      if (state.status === "diff" || state.status === "failed")
        return {
          state: { status: "loading", refetch: false },
          effects: [{ type: "fetch" }],
        };
      return { state, effects: [] };
    case "response":
      if (state.status !== "loading") return { state, effects: [] };
      if (state.refetch)
        return { state: { status: "loading", refetch: false }, effects: [{ type: "fetch" }] };
      return { state: { status: "file", refetch: false }, effects: [] };
    case "failure":
      if (state.status !== "loading") return { state, effects: [] };
      if (state.refetch)
        return { state: { status: "loading", refetch: false }, effects: [{ type: "fetch" }] };
      return {
        state: { status: "failed", refetch: false },
        effects: [{ type: "message", text: "ファイル全体を読み込めませんでした" }],
      };
    case "externalUpdate":
      if (state.status === "loading")
        return { state: { status: "loading", refetch: true }, effects: [] };
      if (state.status === "file")
        return { state: { status: "loading", refetch: false }, effects: [{ type: "fetch" }] };
      return { state, effects: [] };
    case "leaveScreen":
    case "historyBack":
    case "delete":
      return { state: initialFileView, effects: discard };
    case "time":
    case "resize":
    case "hidden":
      return { state, effects: [] };
  }
}

const states: FileViewState[] = [
  { status: "diff", refetch: false },
  { status: "loading", refetch: false },
  { status: "loading", refetch: true },
  { status: "file", refetch: false },
  { status: "failed", refetch: false },
];
const events: fc.Arbitrary<FileViewEvent> = fc.oneof(
  fc.constant<FileViewEvent>({ type: "open" }),
  fc.constant<FileViewEvent>({ type: "reopen" }),
  fc.constant<FileViewEvent>({ type: "close" }),
  fc.constant<FileViewEvent>({ type: "request" }),
  fc.constant<FileViewEvent>({ type: "response" }),
  fc.constant<FileViewEvent>({ type: "failure" }),
  fc.constant<FileViewEvent>({ type: "externalUpdate" }),
  fc.constant<FileViewEvent>({ type: "leaveScreen" }),
  fc.constant<FileViewEvent>({ type: "historyBack" }),
  fc.constant<FileViewEvent>({ type: "delete" }),
  fc.constant<FileViewEvent>({ type: "time" }),
  fc.constant<FileViewEvent>({ type: "resize" }),
  fc.constant<FileViewEvent>({ type: "hidden" }),
);

test.prop([fc.constantFrom(...states), fc.array(events, { maxLength: 8 })])(
  "ファイル全体の表示の遷移の列は、状態と出来事の表のとおりになる",
  (initial, sequence) => {
    let state = initial;
    for (const event of sequence) {
      const result = fileViewTransition(state, event);
      expect(result).toEqual(expected(state, event));
      state = result.state;
    }
  },
);

test("表のすべての組で、実装の結果が表と一致する", () => {
  const eventCases: { key: string; event: FileViewEvent }[] = [
    { key: "open", event: { type: "open" } },
    { key: "reopen", event: { type: "reopen" } },
    { key: "close", event: { type: "close" } },
    { key: "request", event: { type: "request" } },
    { key: "response", event: { type: "response" } },
    { key: "failure", event: { type: "failure" } },
    { key: "externalUpdate", event: { type: "externalUpdate" } },
    { key: "leaveScreen", event: { type: "leaveScreen" } },
    { key: "historyBack", event: { type: "historyBack" } },
    { key: "delete", event: { type: "delete" } },
    { key: "time", event: { type: "time" } },
    { key: "resize", event: { type: "resize" } },
    { key: "hidden", event: { type: "hidden" } },
  ];
  const visited = new Set<string>();
  for (const state of states)
    for (const { key, event } of eventCases) {
      expect(fileViewTransition(state, event)).toEqual(expected(state, event));
      visited.add(`${state.status}:${state.refetch}:${key}`);
    }
  const all = new Set(
    states.flatMap((state) =>
      eventCases.map(({ key }) => `${state.status}:${state.refetch}:${key}`),
    ),
  );
  expect([...all].filter((pair) => !visited.has(pair))).toEqual([]);
  expect(visited.size).toBe(all.size);
});
