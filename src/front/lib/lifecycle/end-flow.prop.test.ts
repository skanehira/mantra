import { fc } from "@fast-check/vitest";
import { expect, it } from "vite-plus/test";
import type { RunState } from "../../../shared/events";
import type { EndedWorktree, RemainingSummary } from "../../../shared/lifecycle";
import {
  stepEndFlow,
  type EndFlowEffect,
  type EndFlowEvent,
  type EndFlowState,
  type EndOperation,
  type EndTarget,
} from "./end-flow";

type Kind = "待機" | "確かめ中" | "確認中" | "実行中";
type EventName =
  | "開く"
  | "開き直す"
  | "閉じる"
  | "要求を送る"
  | "応答が届く"
  | "失敗が届く"
  | "外から更新が届く"
  | "ほかの画面へ移る"
  | "履歴で戻る"
  | "時間が過ぎる"
  | "大きさが変わる"
  | "画面が隠れる"
  | "削除される";
type Model = {
  kind: Kind;
  target: EndTarget | null;
  summary: RemainingSummary | null;
  request: number | null;
  next: number;
};
type Params = {
  target: EndTarget;
  summary: RemainingSummary;
  modalAvailable: boolean;
  worktree: EndedWorktree | null;
  status: number | null;
  message: string;
};
type Expected = { model: Model; effects: EndFlowEffect<EndTarget>[] };

const kinds: readonly Kind[] = ["待機", "確かめ中", "確認中", "実行中"];
const eventNames: readonly EventName[] = [
  "開く",
  "開き直す",
  "閉じる",
  "要求を送る",
  "応答が届く",
  "失敗が届く",
  "外から更新が届く",
  "ほかの画面へ移る",
  "履歴で戻る",
  "時間が過ぎる",
  "大きさが変わる",
  "画面が隠れる",
  "削除される",
];
const checkingMessage = "残っているものを確かめています (Esc でやめる)";
const completeMessage = "会話を完了にしています";
const withdrawMessage = "会話を取り下げています";
const keptMessage = "残っているものがあるので、完了にも取り下げもしませんでした";
const conflictMessage =
  "会話の状態が変わったので、完了にも取り下げもしませんでした。もう一度操作すると、残りを確かめ直します";
const missing = "会話が見つかりません。ほかのタブで削除されたかもしれません";

function isAiWorking(runState: RunState): boolean {
  return (
    runState === "working" || runState === "waiting_answer" || runState === "waiting_permission"
  );
}

function hasRemaining({ runState, remaining }: RemainingSummary): boolean {
  const { uncommitted, unpushed, stock, runningThreads } = remaining;
  return (
    isAiWorking(runState) ||
    (uncommitted !== undefined &&
      (!uncommitted.ok || uncommitted.items.length + uncommitted.more > 0)) ||
    (unpushed !== undefined && (!unpushed.ok || unpushed.count > 0)) ||
    stock.questions + stock.instructions > 0 ||
    runningThreads.length > 0
  );
}

function executingMessage(operation: EndOperation): string {
  return operation === "complete" ? completeMessage : withdrawMessage;
}

function endFailureMessage(status: number | null, message: string): string {
  if (status === 404) return missing;
  return status === 409 ? conflictMessage : message;
}

const unchanged = (model: Model): Expected => ({ model, effects: [] });
const toIdle = (model: Model, effects: EndFlowEffect<EndTarget>[]): Expected => ({
  model: { kind: "待機", target: null, summary: null, request: null, next: model.next },
  effects,
});
function startCheck(model: Model, target: EndTarget): Expected {
  return {
    model: { kind: "確かめ中", target, summary: null, request: model.next, next: model.next + 1 },
    effects: [
      { kind: "check", id: target.id, request: model.next },
      { kind: "holdKeys" },
      { kind: "notify", message: checkingMessage, level: "info" },
    ],
  };
}
function sendEnd(
  model: Model,
  stopIfWorking: boolean,
  before: EndFlowEffect<EndTarget>[],
  after: EndFlowEffect<EndTarget>[],
): Expected {
  const target = model.target!;
  return {
    model: { kind: "実行中", target, summary: null, request: model.next, next: model.next + 1 },
    effects: [
      ...before,
      {
        kind: "end",
        id: target.id,
        operation: target.operation,
        stopIfWorking,
        request: model.next,
      },
      { kind: "notify", message: executingMessage(target.operation), level: "info" },
      ...after,
    ],
  };
}
const leaveScreen = (model: Model): Expected =>
  model.kind === "確かめ中"
    ? toIdle(model, [{ kind: "releaseKeys", deliver: false }, { kind: "clearMessage" }])
    : model.kind === "確認中"
      ? toIdle(model, [{ kind: "closeModal", restore: false }])
      : model.kind === "実行中"
        ? toIdle(model, [{ kind: "clearMessage" }])
        : unchanged(model);
const failure = (model: Model, status: number | null, message: string): Expected =>
  model.kind === "確かめ中"
    ? toIdle(model, [
        { kind: "releaseKeys", deliver: false },
        { kind: "notify", message: status === 404 ? missing : message, level: "error" },
      ])
    : model.kind === "実行中"
      ? toIdle(model, [
          { kind: "notify", message: endFailureMessage(status, message), level: "error" },
        ])
      : unchanged(model);

const otherTarget = (model: Model, { target }: Params): EndTarget =>
  target.id === model.target?.id ? { ...target, id: target.id + "-other" } : target;

const table: Record<EventName, (model: Model, params: Params) => Expected> = {
  開く: (model, params) => {
    if (model.kind === "待機") return startCheck(model, params.target);
    if (model.kind !== "実行中") return unchanged(model);
    return startCheck(model, otherTarget(model, params));
  },
  開き直す: (model) =>
    model.kind === "実行中"
      ? {
          model,
          effects: [
            { kind: "notify", message: executingMessage(model.target!.operation), level: "info" },
          ],
        }
      : unchanged(model),
  閉じる: (model) =>
    model.kind === "確かめ中"
      ? toIdle(model, [{ kind: "releaseKeys", deliver: false }, { kind: "clearMessage" }])
      : model.kind === "確認中"
        ? toIdle(model, [{ kind: "closeModal", restore: true }])
        : unchanged(model),
  要求を送る: (model) =>
    model.kind === "確認中"
      ? sendEnd(
          model,
          isAiWorking(model.summary!.runState),
          [{ kind: "closeModal", restore: true }],
          [],
        )
      : unchanged(model),
  応答が届く: (model, { summary, modalAvailable, worktree }) => {
    if (model.kind === "確かめ中") {
      if (!hasRemaining(summary))
        return sendEnd(model, false, [], [{ kind: "releaseKeys", deliver: true }]);
      if (!modalAvailable)
        return toIdle(model, [
          { kind: "releaseKeys", deliver: false },
          { kind: "notify", message: keptMessage, level: "info" },
        ]);
      return {
        model: { ...model, kind: "確認中", summary, request: null },
        effects: [
          { kind: "releaseKeys", deliver: false },
          { kind: "clearMessage" },
          { kind: "openModal", target: model.target!, summary },
        ],
      };
    }
    if (model.kind === "実行中")
      return toIdle(model, [{ kind: "finish", target: model.target!, worktree }]);
    return unchanged(model);
  },
  失敗が届く: (model, { status, message }) => failure(model, status, message),
  外から更新が届く: unchanged,
  ほかの画面へ移る: leaveScreen,
  履歴で戻る: leaveScreen,
  時間が過ぎる: unchanged,
  大きさが変わる: unchanged,
  画面が隠れる: unchanged,
  削除される: (model, { message }) => failure(model, 404, message),
};

function eventFor(name: EventName, model: Model, params: Params): EndFlowEvent<EndTarget> {
  switch (name) {
    case "開く":
      return { type: "open", target: otherTarget(model, params) };
    case "開き直す":
      return {
        type: "reopen",
        target: { ...params.target, id: model.target?.id ?? params.target.id },
      };
    case "閉じる":
      return { type: "cancel" };
    case "要求を送る":
      return { type: "confirm" };
    case "応答が届く":
      return model.kind === "実行中"
        ? { type: "finished", worktree: params.worktree }
        : { type: "checked", summary: params.summary, modalAvailable: params.modalAvailable };
    case "失敗が届く":
      return { type: "failed", status: params.status, message: params.message };
    case "削除される":
      return { type: "failed", status: 404, message: params.message };
    case "外から更新が届く":
      return { type: "external" };
    case "ほかの画面へ移る":
      return { type: "navigate" };
    case "履歴で戻る":
      return { type: "history" };
    case "時間が過ぎる":
      return { type: "tick" };
    case "大きさが変わる":
      return { type: "resize" };
    case "画面が隠れる":
      return { type: "hidden" };
  }
}

function realState(model: Model): EndFlowState<EndTarget> {
  switch (model.kind) {
    case "待機":
      return { kind: "idle", next: model.next };
    case "確かめ中":
      return { kind: "checking", target: model.target!, request: model.request!, next: model.next };
    case "確認中":
      return {
        kind: "confirming",
        target: model.target!,
        summary: model.summary!,
        next: model.next,
      };
    case "実行中":
      return {
        kind: "executing",
        target: model.target!,
        request: model.request!,
        next: model.next,
      };
  }
}

function modelOf(kind: Kind, target: EndTarget, summary: RemainingSummary): Model {
  switch (kind) {
    case "待機":
      return { kind, target: null, summary: null, request: null, next: 1 };
    case "確かめ中":
      return { kind, target, summary: null, request: 1, next: 2 };
    case "確認中":
      return { kind, target, summary, request: null, next: 2 };
    case "実行中":
      return { kind, target, summary: null, request: 1, next: 2 };
  }
}

const operationArb = fc.constantFrom<EndOperation>("complete", "withdraw");
const targetArb = fc.record({
  id: fc.constantFrom("c1", "c2"),
  title: fc.constantFrom("在庫の設計", "予約 API の壁打ち"),
  operation: operationArb,
});
const runStates = fc.constantFrom<RunState>(
  "idle",
  "working",
  "waiting_answer",
  "waiting_permission",
  "stopped",
  "failed",
);
const remainingKinds = ["ai", "uncommitted", "unpushed", "stock", "threads"] as const;
type RemainingKind = (typeof remainingKinds)[number];
const failedCheck = fc.record({
  ok: fc.constant(false as const),
  error: fc.constant("確かめられませんでした"),
});
const summaryOf = (kept: readonly RemainingKind[]): fc.Arbitrary<RemainingSummary> => {
  const has = (kind: RemainingKind) => kept.includes(kind);
  return fc.record({
    runState: has("ai")
      ? fc.constantFrom<RunState>("working", "waiting_answer", "waiting_permission")
      : fc.constantFrom<RunState>("idle", "stopped", "failed"),
    remaining: fc.record(
      {
        uncommitted: has("uncommitted")
          ? fc.oneof(
              fc.record({
                ok: fc.constant(true as const),
                items: fc.array(fc.constantFrom("src/a.ts", "src/b.ts"), {
                  minLength: 1,
                  maxLength: 2,
                }),
                more: fc.nat(1),
              }),
              failedCheck,
            )
          : fc.constant({ ok: true as const, items: [], more: 0 }),
        unpushed: has("unpushed")
          ? fc.oneof(
              fc.record({
                ok: fc.constant(true as const),
                count: fc.integer({ min: 1, max: 2 }),
                upstream: fc.boolean(),
              }),
              failedCheck,
            )
          : fc.record({
              ok: fc.constant(true as const),
              count: fc.constant(0),
              upstream: fc.boolean(),
            }),
        stock: has("stock")
          ? fc
              .record({ questions: fc.nat(1), instructions: fc.nat(1) })
              .filter(({ questions, instructions }) => questions + instructions > 0)
          : fc.constant({ questions: 0, instructions: 0 }),
        runningThreads: has("threads")
          ? fc.array(
              fc.record({
                id: fc.constant("t1"),
                title: fc.constant("スレッド"),
                runState: runStates,
              }),
              { minLength: 1, maxLength: 2 },
            )
          : fc.constant([]),
      },
      {
        requiredKeys: [
          "stock",
          "runningThreads",
          ...(has("uncommitted") ? (["uncommitted"] as const) : []),
          ...(has("unpushed") ? (["unpushed"] as const) : []),
        ],
      },
    ),
    git: fc.boolean(),
  });
};
const summaries: fc.Arbitrary<RemainingSummary> = fc
  .oneof(
    { arbitrary: fc.constant<RemainingKind[]>([]), weight: 1 },
    { arbitrary: fc.constantFrom(...remainingKinds).map((kind) => [kind]), weight: 3 },
    { arbitrary: fc.subarray([...remainingKinds]), weight: 1 },
  )
  .chain(summaryOf);
const worktreeArb: fc.Arbitrary<EndedWorktree | null> = fc.option(
  fc.record({
    name: fc.constantFrom("chat-1", "chat-2"),
    result: fc.constantFrom<EndedWorktree["result"]>("removed", "shared", "blocked", "unknown"),
    message: fc.option(fc.constant("未コミットの変更があるため消していません"), { nil: null }),
    keptBranch: fc.option(
      fc.record({
        name: fc.constant("chat-1"),
        message: fc.constantFrom(
          "マージされていない変更があるため残しました",
          "取り下げではブランチを残します",
        ),
      }),
      { nil: null },
    ),
  }),
  { nil: null },
);
const statusArb = fc.constantFrom<number | null>(null, 404, 409, 500);
const paramsArb = fc.record({
  target: targetArb,
  summary: summaries,
  modalAvailable: fc.boolean(),
  worktree: worktreeArb,
  status: statusArb,
  message: fc.constantFrom("ランナーにつながりません", "会話を終了できませんでした"),
});
const unreachable = new Set(["待機|開き直す"]);
const checkedBranches = ["残り無し", "残りあり", "モーダルを開けない"] as const;

function visitedPair(model: Model, name: EventName, { summary, modalAvailable }: Params): string {
  const pair = `${model.kind}|${name}`;
  if (pair !== "確かめ中|応答が届く") return pair;
  if (!hasRemaining(summary)) return `${pair}|残り無し`;
  return `${pair}|${modalAvailable ? "残りあり" : "モーダルを開けない"}`;
}

type Real = { state: EndFlowState<EndTarget> };

class EventCommand implements fc.Command<Model, Real> {
  private readonly name: EventName;
  private readonly params: Params;
  private readonly visited: Set<string>;
  constructor(name: EventName, params: Params, visited: Set<string>) {
    this.name = name;
    this.params = params;
    this.visited = visited;
  }
  check(model: Readonly<Model>): boolean {
    return !unreachable.has(`${model.kind}|${this.name}`);
  }
  run(model: Model, real: Real): void {
    const event = eventFor(this.name, model, this.params);
    const expected = table[this.name](model, this.params);
    const actual = stepEndFlow(real.state, event);
    expect(actual).toEqual({ state: realState(expected.model), effects: expected.effects });
    this.visited.add(visitedPair(model, this.name, this.params));
    Object.assign(model, expected.model);
    real.state = actual.state;
  }
  toString(): string {
    return `${this.name} ${JSON.stringify(this.params)}`;
  }
}

it("完了・取り下げの確認の遷移は、状態機械の表のすべての組で表の結果を返す", () => {
  const visited = new Set<string>();
  const commands = eventNames.map((name) =>
    paramsArb.map((value) => new EventCommand(name, value, visited)),
  );
  fc.assert(
    fc.property(
      fc.constantFrom(...kinds),
      paramsArb,
      fc.commands(commands, { maxCommands: 20 }),
      (kind, setup, sequence) => {
        const model = modelOf(kind, setup.target, setup.summary);
        fc.modelRun(() => ({ model, real: { state: realState(model) } }), sequence);
      },
    ),
    { numRuns: 2000 },
  );
  const pairs = kinds.flatMap((kind) =>
    eventNames.flatMap((name) =>
      kind === "確かめ中" && name === "応答が届く"
        ? checkedBranches.map((branch) => `${kind}|${name}|${branch}`)
        : [`${kind}|${name}`],
    ),
  );
  expect(pairs.filter((pair) => !visited.has(pair) && !unreachable.has(pair))).toEqual([]);
});
