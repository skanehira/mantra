import {
  decideConversationStage,
  isCompletedStage,
  nextStageEvent,
  shouldWriteReportedStage,
  type ReportedConversationStage,
} from "../../../../shared/activity/stage";
import { farthestPullRequest } from "../../../../shared/pull-request/pr-stage";
import type {
  GhPullRequests,
  MergeApprovalWriter,
  PullRequestStore,
  StoredPullRequestRow,
} from "../domain/ports";

import type { StageApprovalInput, StageReportResult } from "../../../../shared/activity/stage";

export type WatchPullRequestsDependencies = {
  store: PullRequestStore;
  gh: GhPullRequests;
  mergeApprovals?: MergeApprovalWriter;
  prMerges?: {
    bindPullRequest(conversationId: string, url: string, number: number): void;
    process(conversationId: string, trigger: "check" | "turnEnded"): Promise<void>;
  };
  now(): number;
  changed(conversationId: string): void;
  completed?(conversationId: string): void;
  saveDoneWork?(conversationId: string): void;
  log(message: string, error?: unknown): void;
  intervalMs?: number;
};

export type DeveloperInputResult = {
  stageChanged: boolean;
  queueChanged: boolean;
  prMergeContinued: boolean;
  parentChangedId?: string | null;
  threadReopened?: boolean;
};

export type WatchPullRequests = {
  reportPullRequest(input: { conversationId: string; url: string; number: number }): void;
  reportConversationStage(input: {
    conversationId: string;
    stage: ReportedConversationStage;
    inputAfterSeq?: number;
    approval?: StageApprovalInput;
  }): StageReportResult;
  developerInputRecorded(conversationId: string, input?: { origin?: string }): DeveloperInputResult;
  scheduleInputRecorded(conversationId: string): { stageChanged: boolean; queueChanged: boolean };
  turnEnded(conversationId: string): Promise<void>;
  poll(): Promise<void>;
  start(): void;
  stop(): void;
  idle(): Promise<void>;
  recoverAfterMigration(scan: (conversationIds: readonly string[]) => Promise<void>): Promise<void>;
  branchScan(conversationId: string): Promise<void>;
};

export const PULL_REQUEST_POLL_INTERVAL_MS = 60_000;

type Snapshot = {
  stage: string;
  completed: boolean;
  farthest: string | null;
  prs: Map<string, StoredPullRequestRow>;
};

const noDeveloperInput: DeveloperInputResult = {
  stageChanged: false,
  queueChanged: false,
  prMergeContinued: false,
};
function resetStageOnInput(stage: string | null): boolean {
  return (
    stage === "done" || stage === "design_completed" || stage === "withdrawn" || stage === "pending"
  );
}

export function createWatchPullRequests(deps: WatchPullRequestsDependencies): WatchPullRequests {
  const store = deps.store;
  const gh = deps.gh;
  const now = () => deps.now();
  const inFlight = new Map<string, Promise<void>>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  let queue: Promise<void> = Promise.resolve();

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task, task);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function recordStageIfChanged(
    conversationId: string,
    trigger: "report" | "pull_request" | "input",
    at: number,
  ): void {
    const conversation = store.conversation(conversationId);
    if (!conversation) return;
    const pullRequests = store.pullRequests(conversationId);
    const stageEvents = store.stageEvents(conversationId);
    const decided = decideConversationStage({ conversation, pullRequests });
    const event = nextStageEvent(stageEvents.at(-1)?.stage ?? null, decided.stage);
    if (event === null) return;
    store.appendStageEvent({ conversationId, stage: event, trigger, at });
  }

  function snapshot(conversationId: string): Snapshot {
    const conversation = store.conversation(conversationId);
    const pullRequests = store.pullRequests(conversationId);
    if (!conversation) return { stage: "", completed: false, farthest: null, prs: new Map() };
    const decided = decideConversationStage({ conversation, pullRequests });
    const farthest = farthestPullRequest(pullRequests);
    return {
      stage: decided.stage,
      completed: isCompletedStage(decided.stage),
      farthest: farthest === null ? null : `${farthest.number}:${farthest.stage}`,
      prs: new Map(pullRequests.map((pr) => [pr.url, pr])),
    };
  }

  function changedAfterWrite(
    conversationId: string,
    before: Snapshot,
    url: string,
    rowAdded: boolean,
  ): void {
    const after = snapshot(conversationId);
    const afterPr = after.prs.get(url);
    const beforePr = before.prs.get(url);
    const prChanged =
      beforePr !== undefined &&
      afterPr !== undefined &&
      url !== "" &&
      (beforePr.state !== afterPr.state ||
        beforePr.isDraft !== afterPr.isDraft ||
        beforePr.reviewDecision !== afterPr.reviewDecision ||
        beforePr.reviewRequested !== afterPr.reviewRequested ||
        beforePr.mergeable !== afterPr.mergeable ||
        beforePr.checks !== afterPr.checks ||
        beforePr.mergedAt !== afterPr.mergedAt ||
        beforePr.fetchError !== afterPr.fetchError ||
        beforePr.number !== afterPr.number);
    if (
      rowAdded ||
      (prChanged && (before.stage !== after.stage || before.farthest !== after.farthest))
    )
      deps.changed(conversationId);
  }

  async function readOne(conversationId: string, url: string, force = false): Promise<void> {
    const conversation = store.conversation(conversationId);
    if (!conversation || conversation.projectRemoved) return;
    const key = `${conversationId}\u0000${url}`;
    const running = inFlight.get(key);
    if (running) return running;
    const task = enqueue(async () => {
      const fresh = store.conversation(conversationId);
      if (!fresh || fresh.projectRemoved) return;
      const existing = store.pullRequests(conversationId).find((pr) => pr.url === url);
      if (!existing) return;
      if (!force && existing.state !== null && existing.state !== "open") return;
      const before = snapshot(conversationId);
      const viewed = await gh.view(url, fresh.projectPath);
      const at = now();
      store.transaction(() => {
        if (viewed.isOk()) {
          const view = viewed.value;
          store.savePullRequest({
            conversationId,
            url,
            values: {
              state: view.state,
              isDraft: view.isDraft,
              reviewDecision: view.reviewDecision,
              reviewRequested: view.reviewRequested,
              mergeable: view.mergeable,
              checks: view.checks,
              mergedAt: view.mergedAt,
              headCommit: view.headCommit,
              fetchedAt: at,
              fetchError: "",
              ...(view.state === "not_found" ? {} : { number: view.number }),
            },
          });
        } else {
          store.saveFetchError({
            conversationId,
            url,
            fetchError: viewed.error.message,
            fetchedAt: at,
          });
        }
        recordStageIfChanged(conversationId, "pull_request", at);
      });
      changedAfterWrite(conversationId, before, url, false);
      if (!before.completed && snapshot(conversationId).completed) deps.completed?.(conversationId);
    }).finally(() => {
      if (inFlight.get(key) === task) inFlight.delete(key);
    });
    inFlight.set(key, task);
    await task;
    await deps.prMerges?.process(conversationId, "check");
  }

  async function readOpenAndUnread(conversationId: string): Promise<void> {
    const rows = store
      .pullRequests(conversationId)
      .filter((pr) => pr.state === null || pr.state === "open");
    for (const row of rows) await readOne(conversationId, row.url);
  }

  async function findBranchPullRequests(conversationId: string): Promise<void> {
    const conversation = store.conversation(conversationId);
    if (!conversation || conversation.projectRemoved || conversation.kind !== "chat") return;
    if (conversation.worktreeId === null) return;
    const branch = store.worktreeBranch(conversation.worktreeId);
    if (branch === null || branch === conversation.projectDefaultBranch) return;
    const startedAt = store.conversationStartedAt(conversationId);
    const listed = await gh.listByHead(branch, conversation.projectPath);
    if (listed.isErr()) {
      deps.log("会話のブランチの PR を探せませんでした。", listed.error.message);
      return;
    }
    for (const candidate of listed.value) {
      if (candidate.createdAt <= startedAt) continue;
      const existing = store.pullRequests(conversationId).find((pr) => pr.url === candidate.url);
      if (existing) continue;
      const before = snapshot(conversationId);
      const at = now();
      store.transaction(() => {
        store.addPullRequest({
          conversationId,
          url: candidate.url,
          source: "branch",
          number: candidate.number,
          createdAt: at,
        });
        recordStageIfChanged(conversationId, "pull_request", at);
      });
      changedAfterWrite(conversationId, before, candidate.url, true);
      deps.prMerges?.bindPullRequest(conversationId, candidate.url, candidate.number);
      await readOne(conversationId, candidate.url);
    }
  }

  const api: WatchPullRequests = {
    reportPullRequest({ conversationId, url, number }) {
      const conversation = store.conversation(conversationId);
      if (!conversation) return;
      const existing = store.pullRequests(conversationId).find((pr) => pr.url === url);
      if (existing) {
        deps.prMerges?.bindPullRequest(conversationId, url, number);
        if (existing.state === "closed") void readOne(conversationId, url, true);
        return;
      }
      const before = snapshot(conversationId);
      const at = now();
      store.transaction(() => {
        store.addPullRequest({ conversationId, url, source: "reported", number, createdAt: at });
        recordStageIfChanged(conversationId, "pull_request", at);
      });
      changedAfterWrite(conversationId, before, url, true);
      deps.prMerges?.bindPullRequest(conversationId, url, number);
      void readOne(conversationId, url);
    },
    reportConversationStage({ conversationId, stage, inputAfterSeq, approval }) {
      const outcome = store.transaction((): { result: StageReportResult; completed: boolean } => {
        const conversation = store.conversation(conversationId);
        if (!conversation) return { result: "unchanged", completed: false };
        if (conversation.stage === "withdrawn") return { result: "withdrawn", completed: false };
        if (inputAfterSeq !== undefined && store.developerInputAfter(conversationId, inputAfterSeq))
          return { result: "input_arrived", completed: false };
        const pullRequests = store.pullRequests(conversationId);
        const beforeCompleted = isCompletedStage(
          decideConversationStage({ conversation, pullRequests }).stage,
        );
        const shouldWrite = shouldWriteReportedStage({
          current: {
            stage: conversation.stage,
            stageChangedAt: conversation.stageChangedAt,
            stageManual: conversation.stageManual,
          },
          reported: stage,
          pullRequests,
        });
        const at = now();
        const done = (result: StageReportResult) => {
          const after = store.conversation(conversationId);
          const afterCompleted =
            after !== null &&
            isCompletedStage(
              decideConversationStage({
                conversation: {
                  kind: after.kind,
                  stage: after.stage,
                  stageChangedAt: after.stageChangedAt,
                  stageManual: after.stageManual,
                },
                pullRequests: store.pullRequests(conversationId),
              }).stage,
            );
          return { result, completed: !beforeCompleted && afterCompleted };
        };
        if (stage === "merge_approval" && approval) {
          if (approval.autoMerge) {
            const queue = deps.mergeApprovals?.queueRow(conversationId);
            if (!queue || queue.resolvingSince === null) return done("auto_merge_unavailable");
          }
          deps.mergeApprovals?.saveApproval({
            conversationId,
            worktreeId: approval.worktreeId,
            branch: approval.branch,
            commit: approval.commit,
            issues: approval.issues,
            createdAt: at,
          });
          if (approval.autoMerge) {
            const queue = deps.mergeApprovals!.queueRow(conversationId)!;
            if (queue.autoMerges >= 2) {
              deps.mergeApprovals!.deleteQueue(conversationId);
              if (shouldWrite) {
                store.saveConversationStage(conversationId, stage, at);
                recordStageIfChanged(conversationId, "report", at);
              }
              return done("auto_merge_limit");
            }
            deps.mergeApprovals!.enqueue({
              conversationId,
              at,
              autoMerges: queue.autoMerges + 1,
            });
            if (shouldWrite) {
              store.saveConversationStage(conversationId, stage, at);
              recordStageIfChanged(conversationId, "report", at);
            }
            return done("auto_merged");
          }
          deps.mergeApprovals?.deleteQueue(conversationId);
        } else if (stage !== "merge_approval") {
          if (!deps.mergeApprovals?.hasPrMergeRow(conversationId))
            deps.mergeApprovals?.deleteUnmerged(conversationId);
          if (stage !== "implement") deps.mergeApprovals?.deleteQueue(conversationId);
        }
        if (!shouldWrite) return done("unchanged");
        store.saveConversationStage(conversationId, stage, at);
        recordStageIfChanged(conversationId, "report", at);
        return done("recorded");
      });
      if (outcome.completed) deps.completed?.(conversationId);
      if (!outcome.completed || deps.completed === undefined) deps.saveDoneWork?.(conversationId);
      return outcome.result;
    },
    developerInputRecorded(conversationId, input) {
      return store.transaction((): DeveloperInputResult => {
        const at = now();
        const prMerge = store.prMergeRow(conversationId);
        if (prMerge) {
          if (store.openPullRequestCount(conversationId) > 0) {
            store.continuePrMerge(conversationId, at);
            return { stageChanged: false, queueChanged: false, prMergeContinued: true };
          }
          store.deletePrMerge(conversationId);
        }
        const conversation = store.conversation(conversationId);
        if (!conversation) return noDeveloperInput;
        const threadReopened =
          conversation.kind === "thread" &&
          conversation.closedAt !== null &&
          store.clearThreadClosedAt(conversationId);
        let stageChanged = false;
        if (resetStageOnInput(conversation.stage)) {
          store.saveConversationStage(conversationId, "reply", at);
          store.clearCleanupRequest(conversationId);
          store.deleteUnmergedApproval(conversationId);
          stageChanged = true;
        } else if (conversation.stage === "merge_approval") {
          store.saveConversationStage(conversationId, "implement", at);
          store.deleteUnmergedApproval(conversationId);
          stageChanged = true;
        }
        const queueChanged = store.deleteQueue(conversationId);
        if (stageChanged) recordStageIfChanged(conversationId, "input", at);
        let parentChangedId: string | null = null;
        if (
          conversation.kind === "thread" &&
          conversation.parentConversationId &&
          input?.origin !== "stock"
        ) {
          const parent = store.conversation(conversation.parentConversationId);
          if (
            parent &&
            (parent.stage === "done" ||
              parent.stage === "design_completed" ||
              parent.stage === "withdrawn")
          ) {
            store.saveConversationStage(parent.id, "reply", at);
            store.clearCleanupRequest(parent.id);
            store.deleteUnmergedApproval(parent.id);
            store.deletePrMerge(parent.id);
            recordStageIfChanged(parent.id, "input", at);
            parentChangedId = parent.id;
          }
        }
        return {
          stageChanged,
          queueChanged,
          prMergeContinued: false,
          parentChangedId,
          threadReopened,
        };
      });
    },
    scheduleInputRecorded(conversationId) {
      return store.transaction(() => {
        const at = now();
        const prMerge = store.prMergeRow(conversationId);
        if (prMerge && store.openPullRequestCount(conversationId) > 0)
          return { stageChanged: false, queueChanged: false };
        if (prMerge) store.deletePrMerge(conversationId);
        const conversation = store.conversation(conversationId);
        if (!conversation) return { stageChanged: false, queueChanged: false };
        let stageChanged = false;
        if (resetStageOnInput(conversation.stage)) {
          store.saveConversationStage(conversationId, "reply", at);
          store.clearCleanupRequest(conversationId);
          store.deleteUnmergedApproval(conversationId);
          stageChanged = true;
        } else if (conversation.stage === "merge_approval") {
          store.saveConversationStage(conversationId, "implement", at);
          store.deleteUnmergedApproval(conversationId);
          stageChanged = true;
        }
        const queueChanged = store.deleteQueue(conversationId);
        if (stageChanged) recordStageIfChanged(conversationId, "input", at);
        return { stageChanged, queueChanged };
      });
    },
    async turnEnded(conversationId) {
      await findBranchPullRequests(conversationId);
      await readOpenAndUnread(conversationId);
      await deps.prMerges?.process(conversationId, "turnEnded");
    },
    async poll() {
      const due = store.duePullRequests();
      const conversations = new Set<string>();
      for (const { conversationId, url } of due) {
        conversations.add(conversationId);
        await readOne(conversationId, url);
      }
      for (const id of store.prMergeConversationIds()) conversations.add(id);
      for (const id of conversations) await deps.prMerges?.process(id, "check");
    },
    start() {
      stopped = false;
      if (timer !== null) return;
      timer = setInterval(() => {
        if (stopped) return;
        void api.poll().catch((error: unknown) => deps.log("PR の確認に失敗しました。", error));
      }, deps.intervalMs ?? PULL_REQUEST_POLL_INTERVAL_MS);
      timer.unref?.();
    },
    stop() {
      stopped = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
    },
    async idle() {
      await queue;
    },
    async recoverAfterMigration(scan) {
      if (store.migrationBranchScanDone()) return;
      await scan(store.openChatConversationIds());
      store.markMigrationBranchScanDone();
    },
    async branchScan(conversationId) {
      await findBranchPullRequests(conversationId);
    },
  };
  return api;
}
