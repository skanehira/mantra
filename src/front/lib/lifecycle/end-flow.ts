import type { RunState } from "../../../shared/events";
import type { EndedWorktree, RemainingSummary } from "../../../shared/lifecycle";

export type EndOperation = "complete" | "withdraw";
export type EndTarget = { id: string; title: string; operation: EndOperation };
export type EndFlowState<T extends EndTarget> =
  | { kind: "idle"; next: number }
  | { kind: "checking"; target: T; request: number; next: number }
  | { kind: "confirming"; target: T; summary: RemainingSummary; next: number }
  | { kind: "executing"; target: T; request: number; next: number };
export type EndFlowEvent<T extends EndTarget> =
  | { type: "open"; target: T }
  | { type: "reopen"; target: T }
  | { type: "cancel" }
  | { type: "confirm" }
  | { type: "checked"; summary: RemainingSummary; modalAvailable: boolean }
  | { type: "finished"; worktree: EndedWorktree | null }
  | { type: "failed"; status: number | null; message: string }
  | { type: "external" | "navigate" | "history" | "tick" | "resize" | "hidden" };
export type EndFlowEffect<T extends EndTarget> =
  | { kind: "check"; id: string; request: number }
  | {
      kind: "end";
      id: string;
      operation: EndOperation;
      stopIfWorking: boolean;
      request: number;
    }
  | { kind: "holdKeys" }
  | { kind: "releaseKeys"; deliver: boolean }
  | { kind: "openModal"; target: T; summary: RemainingSummary }
  | { kind: "closeModal"; restore: boolean }
  | { kind: "notify"; message: string; level: "info" | "error" }
  | { kind: "clearMessage" }
  | { kind: "finish"; target: T; worktree: EndedWorktree | null };
export type EndFlowStep<T extends EndTarget> = {
  state: EndFlowState<T>;
  effects: EndFlowEffect<T>[];
};

export const checkingMessage = "残っているものを確かめています (Esc でやめる)";
export const completeMessage = "会話を完了にしています";
export const withdrawMessage = "会話を取り下げています";
const keptMessage = "残っているものがあるので、完了にも取り下げもしませんでした";
const conflictMessage =
  "会話の状態が変わったので、完了にも取り下げもしませんでした。もう一度操作すると、残りを確かめ直します";
const missingMessage = "会話が見つかりません。ほかのタブで削除されたかもしれません";

export const initialEndFlow: EndFlowState<never> = { kind: "idle", next: 1 };

export function isAiWorking(runState: RunState): boolean {
  return (
    runState === "working" || runState === "waiting_answer" || runState === "waiting_permission"
  );
}

export function hasRemaining({ runState, remaining }: RemainingSummary): boolean {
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

export function executingMessage(operation: EndOperation): string {
  return operation === "complete" ? completeMessage : withdrawMessage;
}

export function endFailureMessage(status: number | null, message: string): string {
  if (status === 404) return missingMessage;
  return status === 409 ? conflictMessage : message;
}

const idle = (next: number): EndFlowState<never> => ({ kind: "idle", next });
const notify = <T extends EndTarget>(
  message: string,
  level: "info" | "error" = "info",
): EndFlowEffect<T> => ({ kind: "notify", message, level });

function startCheck<T extends EndTarget>(next: number, target: T): EndFlowStep<T> {
  return {
    state: { kind: "checking", target, request: next, next: next + 1 },
    effects: [
      { kind: "check", id: target.id, request: next },
      { kind: "holdKeys" },
      notify(checkingMessage),
    ],
  };
}

function sendEnd<T extends EndTarget>(
  next: number,
  target: T,
  stopIfWorking: boolean,
  before: EndFlowEffect<T>[],
  after: EndFlowEffect<T>[],
): EndFlowStep<T> {
  return {
    state: { kind: "executing", target, request: next, next: next + 1 },
    effects: [
      ...before,
      {
        kind: "end",
        id: target.id,
        operation: target.operation,
        stopIfWorking,
        request: next,
      },
      notify(executingMessage(target.operation)),
      ...after,
    ],
  };
}

function leaveScreen<T extends EndTarget>(state: EndFlowState<T>): EndFlowStep<T> {
  switch (state.kind) {
    case "checking":
      return {
        state: idle(state.next),
        effects: [{ kind: "releaseKeys", deliver: false }, { kind: "clearMessage" }],
      };
    case "confirming":
      return { state: idle(state.next), effects: [{ kind: "closeModal", restore: false }] };
    case "executing":
      return { state: idle(state.next), effects: [{ kind: "clearMessage" }] };
    case "idle":
      return { state, effects: [] };
  }
}

function receiveChecked<T extends EndTarget>(
  state: Extract<EndFlowState<T>, { kind: "checking" }>,
  summary: RemainingSummary,
  modalAvailable: boolean,
): EndFlowStep<T> {
  if (!hasRemaining(summary))
    return sendEnd(state.next, state.target, false, [], [{ kind: "releaseKeys", deliver: true }]);
  if (!modalAvailable)
    return {
      state: idle(state.next),
      effects: [{ kind: "releaseKeys", deliver: false }, notify(keptMessage)],
    };
  return {
    state: { kind: "confirming", target: state.target, summary, next: state.next },
    effects: [
      { kind: "releaseKeys", deliver: false },
      { kind: "clearMessage" },
      { kind: "openModal", target: state.target, summary },
    ],
  };
}

export function stepEndFlow<T extends EndTarget>(
  state: EndFlowState<T>,
  event: EndFlowEvent<T>,
): EndFlowStep<T> {
  const same = { state, effects: [] };
  switch (event.type) {
    case "open":
      if (state.kind === "idle") return startCheck(state.next, event.target);
      if (state.kind !== "executing") return same;
      if (state.target.id === event.target.id)
        return { state, effects: [notify(executingMessage(state.target.operation))] };
      return startCheck(state.next, event.target);
    case "reopen":
      if (state.kind !== "executing") return same;
      return { state, effects: [notify(executingMessage(state.target.operation))] };
    case "cancel":
      if (state.kind === "checking")
        return {
          state: idle(state.next),
          effects: [{ kind: "releaseKeys", deliver: false }, { kind: "clearMessage" }],
        };
      if (state.kind === "confirming")
        return { state: idle(state.next), effects: [{ kind: "closeModal", restore: true }] };
      return same;
    case "confirm":
      if (state.kind !== "confirming") return same;
      return sendEnd(
        state.next,
        state.target,
        isAiWorking(state.summary.runState),
        [{ kind: "closeModal", restore: true }],
        [],
      );
    case "checked":
      return state.kind === "checking"
        ? receiveChecked(state, event.summary, event.modalAvailable)
        : same;
    case "finished":
      if (state.kind !== "executing") return same;
      return {
        state: idle(state.next),
        effects: [
          {
            kind: "finish",
            target: state.target,
            worktree: event.worktree,
          },
        ],
      };
    case "failed":
      if (state.kind === "checking")
        return {
          state: idle(state.next),
          effects: [
            { kind: "releaseKeys", deliver: false },
            notify(event.status === 404 ? missingMessage : event.message, "error"),
          ],
        };
      if (state.kind === "executing")
        return {
          state: idle(state.next),
          effects: [notify(endFailureMessage(event.status, event.message), "error")],
        };
      return same;
    case "navigate":
    case "history":
      return leaveScreen(state);
    default:
      return same;
  }
}
