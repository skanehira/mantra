import type { HarnessView } from "../../../../shared/settings/harness";
import type { ImprovementInput } from "../../../../shared/settings/improvement";
import type { SkillDirectoryRead } from "./skill-candidates";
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
  request(): Promise<boolean>;
};

export type SkillDirectoryReader = {
  readdir(path: string): Promise<{ name: string }[]>;
  stat(path: string): Promise<{ isDirectory(): boolean; isFile(): boolean }>;
};

export type ReadWait = (ms: number, signal: AbortSignal) => Promise<void>;

export type SkillFiles = {
  readLocation(path: string): Promise<SkillDirectoryRead | null>;
  isDirectory(path: string): Promise<boolean>;
};

export type SettingsDependencies = {
  home(): string;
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
  putHarnessRepository(repository: string | null): void;
  defaultAgent(): ResolvedAgent;
  storedDefaultAgent(): DefaultAgentValues;
  storedProjectAgents(): (string | null)[];
  projectRegistered(id: string): boolean;
  putImprovement(input: ImprovementInput): void;
  putImplementationSkill(skill: string | null): void;
  projectPath(id: string): string | null;
  claudeConfigDir: string | null;
  codexHome: string | null;
  skillFiles: SkillFiles;
  refreshHarness(): Promise<void>;
  refreshHarnessAndWait(
    repository: string,
  ): Promise<Result<HarnessView, "conflict" | "runner_unavailable" | "unsupported" | "internal">>;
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
