import type { HarnessView } from "../../../../shared/settings/harness";
import type { ImprovementInput } from "../../../../shared/settings/improvement";
import type { Agent, ApiProvider, ResolvedAgent } from "../../../../shared/agent";
import type { KeymapConfig } from "../../../../shared/settings/keymap-schema";
import type { unavailableRunnerError } from "../../../../shared/ipc";
import type { BackupItem, DshStatus } from "../../../../shared/settings/settings-schema";
import type { Result } from "neverthrow";
import type { RestoreLookup } from "../../../../shared/settings/restore-schema";

export type RestoreSupervisor = {
  request(): Promise<boolean>;
};

export type SettingsDependencies = {
  home(): string;
  stageDshPath(path: string | null): (saved: boolean) => void;
  dshStatus(): Promise<Result<DshStatus, typeof unavailableRunnerError>>;
  readValues(): Map<string, unknown>;
  countRunningAi(): number;
  listBackups(): Promise<BackupItem[]>;
  readVapidPublicKey(): Promise<string | null>;
  putKeymap(keymap: KeymapConfig, revision?: string): KeymapConfig | null;
  changed(): void;
  putFlowPaused(paused: boolean): void;
  putDefaultAgent(values: {
    agent: Agent;
    apiProvider: ApiProvider | null;
    model: string | null;
  }): void;
  registeredProjectIds(): string[];
  models(agent: Agent): Promise<Response>;
  putHarnessRepository(repository: string | null): void;
  defaultAgent(): ResolvedAgent;
  storedProjectAgents(): (Agent | null)[];
  projectRegistered(id: string): boolean;
  putImprovement(input: ImprovementInput): void;
  refreshHarness(): Promise<void>;
  refreshHarnessAndWait(
    repository: string,
  ): Promise<Result<HarnessView, "conflict" | "runner_unavailable" | "unsupported" | "internal">>;
  notifyFlow(): Promise<void>;
  inboxChanged(projectIds?: string[]): void;
  requestRestore?(
    backupId: string,
  ): Promise<
    Result<
      { restarting: true; requestId: string },
      { code: "not_found" | "conflict"; message: string }
    >
  >;
  restoreResult?(requestId: string): RestoreLookup | undefined;
};
