import type { UpdateResult } from "../../../../shared/settings/update-result";

export type SelfUpdateGit = {
  defaultBranch(repository: string): Promise<string>;
  currentBranch(repository: string): Promise<string | null>;
  hasTrackedChanges(repository: string): Promise<boolean>;
  fetchOrigin(repository: string, branch: string): Promise<boolean>;
  tip(repository: string, ref: string): Promise<string | null>;
  isAncestor(repository: string, ancestor: string, descendant: string): Promise<boolean>;
  dependencyDefinitionChanged(repository: string, from: string, target: string): Promise<boolean>;
  verifySwitchable(
    repository: string,
    branch: string,
    target: string,
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
};

export type SelfUpdateWorktree = {
  cleanupLeftover(repository: string): Promise<void>;
  prepare(input: {
    repository: string;
    from: string;
    target: string;
    dependenciesChanged: boolean;
    signal: AbortSignal;
  }): Promise<{ ok: true } | { ok: false; reason: string }>;
  cleanup(repository: string): Promise<void>;
};

export type SelfUpdateResponse = "accepted" | "denied" | "unavailable";

export type SelfUpdateSupervisor = {
  request(input: { from: string; target: string }): Promise<SelfUpdateResponse>;
};

export type UpdateResultStore = {
  read(): UpdateResult | undefined;
  write(result: UpdateResult): void;
  clear(): void;
};
