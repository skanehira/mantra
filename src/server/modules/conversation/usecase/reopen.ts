import type { ConversationDependencies } from "../domain/ports";

function decidedStage(pullRequests: { state: string | null }[]): string {
  const counted = pullRequests.filter((pr) => pr.state !== "closed" && pr.state !== "not_found");
  if (counted.length === 0) return "reply";
  if (!counted.every((pr) => pr.state === "merged")) return "pr";
  return "merged";
}

export function reopen(
  id: string,
  deps: Pick<
    ConversationDependencies,
    "repository" | "reopened" | "changed" | "now" | "scheduleRetry"
  >,
): void {
  const { reopened, stageCleared, queueChanged } = deps.repository.transaction(() => {
    const result = deps.repository.reopen(id);
    const cleared: string[] = [];
    for (const target of result.reopened) {
      const last = deps.repository.stageEvents(target).at(-1)?.stage ?? null;
      const stage = decidedStage(deps.repository.pullRequestState(target));
      if (result.stageCleared.includes(target)) cleared.push(target);
      if ((last ?? "reply") === stage) continue;
      deps.repository.appendStageEvent(target, stage, "reopen", deps.now());
    }
    return { ...result, stageCleared: cleared };
  });
  if (reopened.length) deps.reopened(reopened);
  for (const id of reopened) deps.scheduleRetry?.(id);
  for (const cleared of stageCleared) deps.changed(cleared, ["stage"]);
  for (const other of queueChanged ?? []) deps.changed(other, ["merge"]);
}
