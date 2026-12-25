export const pullRequestStates = ["open", "merged", "closed", "not_found"] as const;
export type PullRequestState = (typeof pullRequestStates)[number];
export const pullRequestChecksValues = ["none", "running", "failed", "passed"] as const;
export type PullRequestChecks = (typeof pullRequestChecksValues)[number];
export type PullRequestSource = "reported" | "branch";

export type PullRequestMergeable = "mergeable" | "conflicting" | "unknown";
export type StoredPullRequest = {
  url: string;
  number: number;
  state: PullRequestState | null;
  isDraft: boolean;
  reviewDecision: string;
  reviewRequested: boolean;
  mergeable: PullRequestMergeable | null;
  checks: PullRequestChecks | null;
  mergedAt: number | null;
  headCommit: string | null;
  fetchError: string;
};

export type PullRequestProgress = {
  stage: PullRequestStageKey | "unreadable" | "confirming" | "excluded";
  label: string;
  order: number | null;
  number: number;
};

export type PullRequestStageKey =
  | "merged"
  | "draft"
  | "conflict"
  | "checks_failed"
  | "checks_running"
  | "changes_requested"
  | "review_requested"
  | "review_required"
  | "merge_wait";

type Decide = {
  stage: PullRequestProgress["stage"];
  label: string;
  order: number | null;
};

const unreadable: Decide = { stage: "unreadable", label: "PR を読めません", order: 0 };
const confirming: Decide = { stage: "confirming", label: "確認中", order: 3 };
const excluded: Decide = { stage: "excluded", label: "", order: null };
const merged: Decide = { stage: "merged", label: "merge 済み", order: 9 };
const draft: Decide = { stage: "draft", label: "draft", order: 1 };
const conflict: Decide = { stage: "conflict", label: "コンフリクト", order: 2 };
const checksFailed: Decide = { stage: "checks_failed", label: "CI の失敗", order: 3 };
const checksRunning: Decide = { stage: "checks_running", label: "CI の実行中", order: 4 };
const changesRequested: Decide = {
  stage: "changes_requested",
  label: "変更の依頼あり",
  order: 5,
};
const reviewRequested: Decide = { stage: "review_requested", label: "レビュー依頼中", order: 7 };
const reviewRequired: Decide = {
  stage: "review_required",
  label: "レビューの依頼が要る",
  order: 6,
};
const mergeWait: Decide = { stage: "merge_wait", label: "merge 待ち", order: 8 };

export function decidePullRequestStage(pr: StoredPullRequest): Decide {
  if (pr.state === null && pr.fetchError !== "") return unreadable;
  if (pr.state === null) return confirming;
  if (pr.state === "closed" || pr.state === "not_found") return excluded;
  if (pr.state === "merged") return merged;
  if (pr.isDraft) return draft;
  if (pr.mergeable === "conflicting") return conflict;
  if (pr.checks === "failed") return checksFailed;
  if (pr.checks === "running") return checksRunning;
  if (pr.reviewDecision === "CHANGES_REQUESTED") return changesRequested;
  if (pr.reviewRequested) return reviewRequested;
  if (pr.reviewDecision === "REVIEW_REQUIRED") return reviewRequired;
  return mergeWait;
}

export function pullRequestProgress(pr: StoredPullRequest): PullRequestProgress {
  const decided = decidePullRequestStage(pr);
  return { ...decided, number: pr.number };
}

export function isCountedPullRequest(pr: Pick<StoredPullRequest, "state">): boolean {
  return pr.state !== "closed" && pr.state !== "not_found";
}

export type FarthestPullRequest = PullRequestProgress & { count: number };

export function farthestPullRequest(prs: readonly StoredPullRequest[]): FarthestPullRequest | null {
  const counted = prs.filter(isCountedPullRequest).map(pullRequestProgress);
  if (counted.length === 0) return null;
  const best = counted.reduce((a, b) => {
    const aOrder = a.order ?? Number.MAX_SAFE_INTEGER;
    const bOrder = b.order ?? Number.MAX_SAFE_INTEGER;
    if (bOrder < aOrder) return b;
    if (bOrder > aOrder) return a;
    return b.number < a.number ? b : a;
  });
  return { ...best, count: counted.length };
}

export function pullRequestStageLine(prs: readonly StoredPullRequest[]): string | null {
  const farthest = farthestPullRequest(prs);
  if (farthest === null) return null;
  return farthest.count === 1
    ? `PR #${farthest.number} · ${farthest.label}`
    : `PR ${farthest.count} 件 · ${farthest.label} (#${farthest.number})`;
}

export type CheckRow =
  | {
      kind: "CheckRun";
      workflowName?: string | null;
      name?: string | null;
      status?: string | null;
      conclusion?: string | null;
      startedAt?: string | null;
    }
  | {
      kind: "StatusContext";
      context?: string | null;
      state?: string | null;
      startedAt?: string | null;
      createdAt?: string | null;
    };

const ZERO_TIME = "0001-01-01T00:00:00Z";

function checkKey(row: CheckRow): string {
  return row.kind === "CheckRun"
    ? `CheckRun:${row.workflowName ?? ""}\u0000${row.name ?? ""}`
    : `StatusContext:${row.context ?? ""}`;
}

function startedTime(row: CheckRow): string | null {
  const value = row.startedAt;
  if (value === undefined || value === null || value === "" || value === ZERO_TIME) return null;
  return value;
}

function isNewer(candidate: CheckRow, kept: CheckRow): boolean {
  const a = startedTime(candidate);
  const b = startedTime(kept);
  if (a === null) return b !== null;
  if (b === null) return false;
  return Date.parse(a) >= Date.parse(b);
}

export function selectLatestChecks(rows: readonly CheckRow[]): CheckRow[] {
  const kept = new Map<string, CheckRow>();
  for (const row of rows) {
    const key = checkKey(row);
    const current = kept.get(key);
    if (current === undefined || isNewer(row, current)) kept.set(key, row);
  }
  return [...kept.values()];
}

export function decideChecks(rows: readonly CheckRow[]): PullRequestChecks {
  if (rows.length === 0) return "none";
  const latest = selectLatestChecks(rows);
  const pending = latest.some((row) =>
    row.kind === "CheckRun"
      ? row.status !== "COMPLETED"
      : row.state === "PENDING" || row.state === "EXPECTED",
  );
  if (pending) return "running";
  const failed = latest.some((row) =>
    row.kind === "CheckRun"
      ? ["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(
          row.conclusion ?? "",
        )
      : row.state === "FAILURE" || row.state === "ERROR",
  );
  if (failed) return "failed";
  return "passed";
}
