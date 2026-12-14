import { fc, test } from "@fast-check/vitest";
import { afterAll, expect } from "vite-plus/test";
import {
  closedTitleField,
  transitionTitleField,
  type TitleFieldEffect,
  type TitleFieldEvent,
  type TitleFieldState,
} from "./title-field";

type Kind = TitleFieldState["kind"];
type Expected = { state: TitleFieldState; effects: TitleFieldEffect[] };
type Open = Exclude<TitleFieldState, { kind: "closed" }>;
const same = (state: TitleFieldState): Expected => ({ state, effects: [] });
const closed = (): Expected => same(closedTitleField);
const long = "😀".repeat(101);
const acceptable = (text: string, saved: string) =>
  text.trim() !== "" &&
  text.trim() !== saved &&
  Array.from(text.trim()).length <= 100 &&
  !/[\p{Cc}\u2028\u2029]/u.test(text.trim());
const typed = ({ saved }: Open, text: string): Expected =>
  same(text === saved ? { kind: "shown", saved, text } : { kind: "editing", saved, text });
const submitted = (s: Open): Expected =>
  acceptable(s.text, s.saved)
    ? {
        state: { kind: "saving", saved: s.saved, text: s.text },
        effects: [{ type: "save", title: s.text.trim() }],
      }
    : same(s);
const updated = (s: Open, saved: string): Expected =>
  same(
    s.text === saved
      ? { kind: "shown", saved, text: saved }
      : s.kind === "failed"
        ? { ...s, saved }
        : { kind: "editing", saved, text: s.text },
  );
const failureMessage = (message: string | null) => message ?? "題名を変えられませんでした。";

type Rows = {
  [K in Kind]: {
    [E in TitleFieldEvent["type"]]: (
      s: Extract<TitleFieldState, { kind: K }>,
      e: Extract<TitleFieldEvent, { type: E }>,
    ) => Expected;
  };
};
const ignored = {
  reopen: same,
  tick: same,
  resize: same,
  hidden: same,
  deleted: closed,
} as const;
const table: Rows = {
  closed: {
    ...ignored,
    open: (_s, e) => same({ kind: "shown", saved: e.saved, text: e.saved }),
    close: same,
    navigate: same,
    back: same,
    submit: same,
    response: same,
    failure: same,
    update: same,
    input: same,
  },
  shown: {
    ...ignored,
    open: same,
    close: closed,
    navigate: closed,
    back: closed,
    submit: same,
    response: same,
    failure: same,
    update: (_s, e) => same({ kind: "shown", saved: e.saved, text: e.saved }),
    input: (s, e) => typed(s, e.text),
  },
  editing: {
    ...ignored,
    open: same,
    close: closed,
    navigate: closed,
    back: closed,
    submit: submitted,
    response: same,
    failure: same,
    update: (s, e) => updated(s, e.saved),
    input: (s, e) => typed(s, e.text),
  },
  saving: {
    ...ignored,
    open: same,
    close: closed,
    navigate: closed,
    back: closed,
    submit: same,
    response: (_s, e) => same({ kind: "shown", saved: e.saved, text: e.saved }),
    failure: (s, e) =>
      same({ kind: "failed", saved: s.saved, text: s.text, error: failureMessage(e.message) }),
    update: (s, e) => same({ ...s, saved: e.saved }),
    input: same,
  },
  failed: {
    ...ignored,
    open: same,
    close: closed,
    navigate: closed,
    back: closed,
    submit: submitted,
    response: same,
    failure: same,
    update: (s, e) => updated(s, e.saved),
    input: (s, e) => typed(s, e.text),
  },
};

const covered = new Set<string>();
const allPairs = (Object.keys(table) as Kind[]).flatMap((kind) =>
  Object.keys(table[kind]).map((event) => `${kind}:${event}`),
);
type Model = { state: TitleFieldState };
class Apply implements fc.Command<Model, Model> {
  readonly event: TitleFieldEvent;
  constructor(event: TitleFieldEvent) {
    this.event = event;
  }
  check = () => true;
  run(model: Model, real: Model): void {
    covered.add(`${model.state.kind}:${this.event.type}`);
    const row = table[model.state.kind][this.event.type] as (
      s: TitleFieldState,
      e: TitleFieldEvent,
    ) => Expected;
    const expected = row(model.state, this.event);
    const actual = transitionTitleField(real.state, this.event);
    expect(actual).toEqual(expected);
    model.state = expected.state;
    real.state = actual.state;
  }
  toString = () => JSON.stringify(this.event);
}

const titles = ["在庫の調査", "決済 API のリトライ上限"];
const texts = [...titles, "", "  ", " 在庫の調査 ", long, "決済\u2028リトライ", "決済\tリトライ"];
const events: fc.Arbitrary<TitleFieldEvent> = fc.oneof(
  fc.constantFrom(...titles).map((saved) => ({ type: "open", saved }) as const),
  fc.constantFrom(...titles).map((saved) => ({ type: "update", saved }) as const),
  fc.constantFrom(...titles).map((saved) => ({ type: "response", saved }) as const),
  fc.constantFrom(...texts).map((text) => ({ type: "input", text }) as const),
  fc
    .constantFrom("題名は 100 文字までです。", null)
    .map((message) => ({ type: "failure", message }) as const),
  fc.constantFrom(
    ...(
      [
        "reopen",
        "close",
        "navigate",
        "back",
        "submit",
        "tick",
        "resize",
        "hidden",
        "deleted",
      ] as const
    ).map((type) => ({ type })),
  ),
);
const opened = fc
  .tuple(fc.constantFrom(...titles), fc.constantFrom(...texts))
  .map(([saved, text]) => ({ saved, text }));
const startStates: fc.Arbitrary<TitleFieldState> = fc.oneof(
  fc.constant(closedTitleField),
  opened.map(({ saved }) => ({ kind: "shown", saved, text: saved }) as const),
  opened
    .filter(({ saved, text }) => saved !== text)
    .map(({ saved, text }) => ({ kind: "editing", saved, text }) as const),
  opened.map(({ saved, text }) => ({ kind: "saving", saved, text }) as const),
  opened
    .filter(({ saved, text }) => saved !== text)
    .map(({ saved, text }) => ({ kind: "failed", saved, text, error: "理由" }) as const),
);

test.prop([startStates, fc.commands([events.map((event) => new Apply(event))], { size: "+1" })], {
  numRuns: 300,
})(
  "題名の欄は、どの状態から出来事が届いても、表のとおりに状態を移し、保存の要求を返す",
  (start, commands) => {
    fc.modelRun(() => ({ model: { state: start }, real: { state: start } }), commands);
  },
);

const everyState: TitleFieldState[] = [
  closedTitleField,
  { kind: "shown", saved: titles[0]!, text: titles[0]! },
  ...texts
    .filter((text) => text !== titles[0])
    .flatMap((text) => [
      { kind: "editing" as const, saved: titles[0]!, text },
      { kind: "saving" as const, saved: titles[0]!, text },
      { kind: "failed" as const, saved: titles[0]!, text, error: "理由" },
    ]),
];
const everyEvent: TitleFieldEvent[] = [
  ...titles.flatMap((saved) => [
    { type: "open" as const, saved },
    { type: "update" as const, saved },
    { type: "response" as const, saved },
  ]),
  ...texts.map((text) => ({ type: "input" as const, text })),
  { type: "failure", message: "題名は 100 文字までです。" },
  { type: "failure", message: null },
  ...(
    [
      "reopen",
      "close",
      "navigate",
      "back",
      "submit",
      "tick",
      "resize",
      "hidden",
      "deleted",
    ] as const
  ).map((type) => ({ type })),
];

test("題名の欄は、各状態に各出来事を 1 回ずつ与えても、表のとおりに状態を移す", () => {
  for (const start of everyState)
    for (const event of everyEvent) new Apply(event).run({ state: start }, { state: start });
});

afterAll(() => {
  expect(allPairs.filter((pair) => !covered.has(pair))).toEqual([]);
});
