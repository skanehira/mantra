import { z } from "zod";
import { formatTurnElapsed } from "../activity/stage";

export const mergePhases = ["preparing", "pushing", "closing_issues"] as const;
export type MergePhase = (typeof mergePhases)[number];
export const mergePhaseSchema = z.enum(mergePhases);
export const mergeStatusSchema = z.discriminatedUnion("state", [
  z.strictObject({
    state: z.literal("merging"),
    startedAt: z.number(),
    phase: mergePhaseSchema,
    issue: z.number().int().positive().nullable(),
  }),
  z.strictObject({ state: z.literal("failed"), error: z.string() }),
]);
export type MergeStatus = z.infer<typeof mergeStatusSchema>;

export const mergeInProgressMessage = "マージしています。終わるまで待ってください。";

export type MergeStatusRow = {
  mergingStartedAt: number | null;
  mergedAt: number | null;
  mergePhase: MergePhase | null;
  mergeIssue: number | null;
  mergeError: string | null;
};

export function mergeStatusFromRow(row: MergeStatusRow): MergeStatus | null {
  if (row.mergingStartedAt !== null)
    return {
      state: "merging",
      startedAt: row.mergingStartedAt,
      phase: row.mergePhase ?? "preparing",
      issue: row.mergePhase === "closing_issues" ? row.mergeIssue : null,
    };
  if (row.mergedAt === null && row.mergeError !== null && row.mergeError !== "")
    return { state: "failed", error: row.mergeError };
  return null;
}

export function mergePhaseText(phase: MergePhase, issue: number | null): string {
  if (phase === "preparing") return "既定ブランチに反映しています";
  if (phase === "pushing") return "origin へ push しています";
  return issue === null ? "issue を閉じています" : `issue #${issue} を閉じています`;
}

export function mergeElapsed(startedAt: number, now: number): string {
  return formatTurnElapsed(startedAt, { now: () => now });
}
