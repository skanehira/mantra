import {
  decideConversationStage,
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

export type StageApprovalInput = {
  worktreeId: string;
  branch: string;
  commit: string;
  issues: number[];
};

export type WatchPullRequestsDependencies = {
  store: PullRequestStore;
  gh: GhPullRequests;
  mergeApprovals?: MergeApprovalWriter;
  now(): number;
  changed(conversationId: string): void;
  log(message: string, error?: unknown): void;
  intervalMs?: number;
};

export type StageReportResult = "recorded" | "unchanged" | "input_arrived";

export type WatchPullRequests = {
  reportPullRequest(input: { conversationId: string; url: string; number: number }): void;
  reportConversationStage(input: {
    conversationId: string;
    stage: ReportedConversationStage;
    inputAfterSeq?: number;
    approval?: StageApprovalInput;
  }): StageReportResult;
  developerInputRecorded(conversationId: string): boolean;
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
  farthest: string | null;
  prs: Map<string, StoredPullRequestRow>;
};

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
    const decided = decideConversationStage({ conversation, pullRequests, stageEvents });
    const event = nextStageEvent(stageEvents.at(-1)?.stage ?? null, decided.stage);
    if (event === null) return;
    store.appendStageEvent({ conversationId, stage: event, trigger, at });
  }

  function snapshot(conversationId: string): Snapshot {
    const conversation = store.conversation(conversationId);
    const pullRequests = store.pullRequests(conversationId);
    const stageEvents = store.stageEvents(conversationId);
    if (!conversation) return { stage: "", farthest: null, prs: new Map() };
    const decided = decideConversationStage({ conversation, pullRequests, stageEvents });
    const farthest = farthestPullRequest(pullRequests);
    return {
      stage: decided.stage,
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
    }).finally(() => {
      if (inFlight.get(key) === task) inFlight.delete(key);
    });
    inFlight.set(key, task);
    return task;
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
      await readOne(conversationId, candidate.url);
    }
  }

  const api: WatchPullRequests = {
    reportPullRequest({ conversationId, url, number }) {
      const conversation = store.conversation(conversationId);
      if (!conversation) return;
      const existing = store.pullRequests(conversationId).find((pr) => pr.url === url);
      if (existing) {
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
      void readOne(conversationId, url);
    },
    reportConversationStage({ conversationId, stage, inputAfterSeq, approval }) {
      return store.transaction((): StageReportResult => {
        const conversation = store.conversation(conversationId);
        if (!conversation) return "unchanged";
        if (inputAfterSeq !== undefined && store.developerInputAfter(conversationId, inputAfterSeq))
          return "input_arrived";
        const shouldWrite = shouldWriteReportedStage({
          current: {
            stage: conversation.stage,
            closedAt: conversation.closedAt,
            stageChangedAt: conversation.stageChangedAt,
            stageManual: conversation.stageManual,
          },
          reported: stage,
          pullRequests: store.pullRequests(conversationId),
        });
        const at = now();
        if (stage === "merge_approval" && approval)
          deps.mergeApprovals?.saveApproval({
            conversationId,
            worktreeId: approval.worktreeId,
            branch: approval.branch,
            commit: approval.commit,
            issues: approval.issues,
            createdAt: at,
          });
        else if (stage !== "merge_approval") deps.mergeApprovals?.deleteUnmerged(conversationId);
        if (!shouldWrite) return "unchanged";
        store.saveConversationStage(conversationId, stage, at);
        recordStageIfChanged(conversationId, "report", at);
        return "recorded";
      });
    },
    developerInputRecorded(conversationId) {
      return store.transaction(() => {
        const at = now();
        if (!store.revertFinishedStage(conversationId, at)) return false;
        recordStageIfChanged(conversationId, "input", at);
        return true;
      });
    },
    async turnEnded(conversationId) {
      await findBranchPullRequests(conversationId);
      await readOpenAndUnread(conversationId);
    },
    async poll() {
      const due = store.duePullRequests();
      for (const { conversationId, url } of due) await readOne(conversationId, url);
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
