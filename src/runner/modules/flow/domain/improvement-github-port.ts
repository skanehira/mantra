import type { Result } from "neverthrow";

export type ImprovementGitHubError = { message: string };
export type ImprovementPullRequest = { number: number; url: string };
export type ImprovementMergedPullRequest = {
  mergeCommit: string | null;
  headRefOid: string | null;
};
export type ImprovementPullRequestView = {
  state: "open" | "merged" | "closed";
  headRefOid: string | null;
  checks: "failed" | "running" | "passed" | "none";
  failedChecks: { name: string; link: string | null }[];
  mergeCommit: string | null;
};

export interface ImprovementGitHub {
  openPullRequest(
    repositoryPath: string,
    branch: string,
  ): Promise<Result<ImprovementPullRequest | null, ImprovementGitHubError>>;
  createPullRequest(
    repositoryPath: string,
    input: { base: string; head: string; title: string; body: string },
  ): Promise<Result<ImprovementPullRequest, ImprovementGitHubError>>;
  viewPullRequest(
    repositoryPath: string,
    pr: ImprovementPullRequest,
  ): Promise<Result<ImprovementPullRequestView, ImprovementGitHubError>>;
  mergePullRequest(
    repositoryPath: string,
    input: { pr: ImprovementPullRequest; head: string; subject: string; body: string },
  ): Promise<Result<void, ImprovementGitHubError>>;
  closePullRequest(
    repositoryPath: string,
    pr: ImprovementPullRequest,
  ): Promise<Result<void, ImprovementGitHubError>>;
  mergedPullRequest(
    repositoryPath: string,
    branch: string,
  ): Promise<Result<ImprovementMergedPullRequest | null, ImprovementGitHubError>>;
}
