import type { ImprovementInput } from "../../../../shared/settings/improvement";
import type {
  Agent,
  ApiProvider,
  DefaultAgentValues,
  ResolvedAgent,
} from "../../../../shared/agent";
import type { KeymapConfig } from "../../../../shared/settings/keymap-schema";
import type { BackupItem } from "../../../../shared/settings/settings-schema";
import type { Result } from "neverthrow";
import type { RestoreLookup } from "../../../../shared/settings/restore-schema";
import type { ColumnName } from "../../../../shared/inbox/schema";

export type RestoreSupervisor = {
  request(): Promise<"accepted" | "denied" | "unavailable">;
};

export type SettingsDependencies = {
  readValues(): Map<string, unknown>;
  countRunningAi(): number;
  listBackups(): Promise<BackupItem[]>;
  readVapidPublicKey(): Promise<string | null>;
  putKeymap(keymap: KeymapConfig, revision?: string): KeymapConfig | null;
  putBoardColumns(columns: ColumnName[]): void;
  changed(): void;
  putDefaultAgent(values: {
    agent: Agent;
    apiProvider: ApiProvider | null;
    model: string | null;
  }): void;
  registeredProjectIds(): string[];
  models(agent: Agent, apiProvider?: ApiProvider): Promise<Response>;
  defaultAgent(): ResolvedAgent;
  storedDefaultAgent(): DefaultAgentValues;
  storedProjectAgents(): (string | null)[];
  projectRegistered(id: string): boolean;
  putImprovement(input: ImprovementInput): void;
  putBackupRetention(days: number): void;
  cleanupBackups(days: number): Promise<void>;
  logBackupCleanupFailure(error: unknown): void;
  putAutoUpdateInterval(minutes: number): void;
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
