import type { TaskStatus } from "../../../../shared/schedule/task";

export const taskOperations = [
  "deliver_due",
  "run_now",
  "pause",
  "resume",
  "change_timing",
  "change_other",
  "delete",
] as const;
export type TaskOperation = (typeof taskOperations)[number];

export type TaskOperationOutcome =
  | { kind: "proceed"; nextStatus: TaskStatus }
  | { kind: "not_applicable" }
  | {
      kind: "error";
      code: "state_mismatch" | "no_next_occurrence" | "invalid_input";
      message: string;
    };

export type TaskOperationContext = {
  hasNextOccurrence?: boolean;
  hasLastError?: boolean;
};

const stateMismatch = (message: string): TaskOperationOutcome => ({
  kind: "error",
  code: "state_mismatch",
  message,
});

export function taskOperationOutcome(
  status: TaskStatus,
  operation: TaskOperation,
  context: TaskOperationContext = {},
): TaskOperationOutcome {
  if (operation === "delete") return { kind: "proceed", nextStatus: status };
  switch (status) {
    case "active":
      switch (operation) {
        case "deliver_due":
          return {
            kind: "proceed",
            nextStatus: context.hasNextOccurrence === false ? "ended" : "active",
          };
        case "run_now":
          return { kind: "proceed", nextStatus: "active" };
        case "pause":
          return { kind: "proceed", nextStatus: "paused" };
        case "resume":
          return stateMismatch("すでに有効です。");
        case "change_timing":
          if (context.hasNextOccurrence === false)
            return {
              kind: "error",
              code: "invalid_input",
              message: "新しい規則から次の実行時刻を求められません。時刻の指定を確認してください。",
            };
          return { kind: "proceed", nextStatus: "active" };
        case "change_other":
          return { kind: "proceed", nextStatus: "active" };
      }
      break;
    case "paused":
      switch (operation) {
        case "deliver_due":
          return { kind: "not_applicable" };
        case "run_now":
          return { kind: "proceed", nextStatus: "paused" };
        case "pause":
          return stateMismatch("すでに一時停止しています。");
        case "resume":
          if (context.hasLastError) return { kind: "proceed", nextStatus: "active" };
          if (context.hasNextOccurrence === false)
            return {
              kind: "error",
              code: "no_next_occurrence",
              message: "次に実行する時刻がありません。時刻を変えてから再開してください。",
            };
          return { kind: "proceed", nextStatus: "active" };
        case "change_timing":
          if (context.hasNextOccurrence === false)
            return {
              kind: "error",
              code: "invalid_input",
              message: "新しい規則から次の実行時刻を求められません。時刻の指定を確認してください。",
            };
          return { kind: "proceed", nextStatus: "paused" };
        case "change_other":
          return { kind: "proceed", nextStatus: "paused" };
      }
      break;
    case "ended":
      switch (operation) {
        case "deliver_due":
          return { kind: "not_applicable" };
        case "run_now":
          return { kind: "proceed", nextStatus: "ended" };
        case "pause":
          return stateMismatch("終了したタスクは一時停止できません。");
        case "resume":
          return stateMismatch("終了したタスクは再開できません。時刻を変えると有効に戻ります。");
        case "change_timing":
          if (context.hasNextOccurrence === false)
            return {
              kind: "error",
              code: "invalid_input",
              message: "新しい規則から次の実行時刻を求められません。時刻の指定を確認してください。",
            };
          return { kind: "proceed", nextStatus: "active" };
        case "change_other":
          return { kind: "proceed", nextStatus: "ended" };
      }
      break;
  }
  return { kind: "not_applicable" };
}

export function nextRunAfterDelivery(input: {
  ruleNext: number | null;
  deliveredAt: number;
  intervalMs: number;
}): { nextRunAt: number | null; ended: boolean } {
  if (input.ruleNext === null) return { nextRunAt: null, ended: true };
  const clamped = Math.max(input.ruleNext, input.deliveredAt + input.intervalMs);
  return { nextRunAt: clamped, ended: false };
}

export function runNowNextRunAt(input: {
  currentNextRunAt: number | null;
  ruleNext: number | null;
  deliveredAt: number;
  intervalMs: number;
}): number | null {
  if (input.currentNextRunAt === null) return null;
  if (input.ruleNext !== null && input.ruleNext < input.deliveredAt + input.intervalMs)
    return input.deliveredAt + input.intervalMs;
  return input.currentNextRunAt;
}
