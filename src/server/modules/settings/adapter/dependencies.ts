import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { err, ok } from "neverthrow";
import { harnessRefreshErrors, agentModelsPath } from "../../../../shared/ipc";
import { harnessRefreshResponse, harnessTimeoutMs } from "../../../../shared/settings/harness";
import type { OpenedDatabase } from "../../../../shared/db/open";
import type { Directories } from "../../../../shared/env";
import type { ApiProvider } from "../../../../shared/agent";
import { conversations, projects, settings } from "../../../../shared/db/schema";
import { restoreReceiptSchema } from "../../../../shared/settings/restore-schema";
import type { BackupItem } from "../../../../shared/settings/settings-schema";
import type { RunnerLink } from "../../../runner-link";
import type {
  ReadWait,
  RestoreSupervisor,
  SettingsDependencies,
  SkillDirectoryReader,
} from "../domain/ports";
import { readKeymap } from "../usecase/get-settings";
import { keymapRevision } from "./keymap-revision";
import { createSkillCandidateFiles } from "./skill-candidate-files";
import { implementationSkillKey } from "../../../../shared/settings/implementation-skill";

import { defaultAgentKeys, defaultAgentRead } from "../../../../shared/settings/default-agent";
import { resolveDefaultAgent } from "../../../../shared/agent";
import { backupFileId, isCompressedBackup } from "../../../../shared/settings/backup-paths";
import { requestRestore } from "../usecase/request-restore";
import { createRestoreFiles } from "./restore-files";
import { boardColumnsSettingKey } from "../../../../shared/settings/board-columns";

const settingKeys = [
  "keymap",
  "backup_status",
  "last_restore",
  "harness_repository",
  "harness_state",
  "improvement_enabled",
  "personal_repository",
  "personal_paths",
  "improvement_state",
  "default_agent",
  "default_api_provider",
  "default_model",
  implementationSkillKey,
];
const publicKeySchema = z.object({ publicKey: z.string().min(1) });

export function createSettingsDependencies(
  database: () => OpenedDatabase["db"],
  directories: Directories,
  changed: () => void,
  restore?: {
    supervisor: RestoreSupervisor;
    now: () => number;
    receiptWarning?: (error: unknown) => void;
  },
  flow?: { runner(): Pick<RunnerLink, "forward">; inboxChanged(projectIds?: string[]): void },
  options: {
    home?: string;
    claudeConfigDir?: string | null;
    codexHome?: string | null;
    directories?: SkillDirectoryReader;
    wait?: ReadWait;
    skillLocationLimit?: number;
  } = {},
): SettingsDependencies {
  const files = createRestoreFiles(directories, restore?.receiptWarning);
  return {
    requestRestore: (backupId) =>
      requestRestore(backupId, {
        ...files,
        supervisor: restore?.supervisor ?? { request: async () => false },
        now: restore?.now ?? Date.now,
        id: randomUUID,
      }),
    restoreResult: (id) => {
      const result = files.lookup(id);
      if (result) return result;
      const row = database()
        .select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, "last_restore"))
        .get();
      const saved = restoreReceiptSchema.safeParse(row?.value).data;
      return saved?.requestId === id ? saved : undefined;
    },
    home: options.home !== undefined ? () => options.home! : homedir,
    claudeConfigDir: options.claudeConfigDir ?? null,
    codexHome: options.codexHome ?? null,
    skillFiles: createSkillCandidateFiles({
      directories: options.directories,
      wait: options.wait,
      limit: options.skillLocationLimit,
    }),
    projectPath: (id) =>
      database()
        .select({ path: projects.path })
        .from(projects)
        .where(and(eq(projects.id, id), isNull(projects.removedAt)))
        .get()?.path ?? null,
    putImplementationSkill: (skill) => {
      if (skill === null) {
        database().delete(settings).where(eq(settings.key, implementationSkillKey)).run();
        return;
      }
      database()
        .insert(settings)
        .values({ key: implementationSkillKey, value: skill })
        .onConflictDoUpdate({ target: settings.key, set: { value: skill } })
        .run();
    },
    readValues: () =>
      new Map(
        database()
          .select()
          .from(settings)
          .where(inArray(settings.key, settingKeys))
          .all()
          .map(({ key, value }) => [key, value]),
      ),
    countRunningAi: () =>
      database()
        .select({ total: count() })
        .from(projects)
        .innerJoin(conversations, eq(conversations.projectId, projects.id))
        .where(
          and(
            isNull(projects.removedAt),
            inArray(conversations.runState, ["working", "waiting_answer", "waiting_permission"]),
          ),
        )
        .get()?.total ?? 0,
    listBackups: () => listBackups(join(directories.data, "backups")),
    readVapidPublicKey: async () => {
      const row = database()
        .select({ value: settings.value })
        .from(settings)
        .where(eq(settings.key, "vapid_key"))
        .get();
      if (!row) return null;
      return publicKeySchema.parse(row.value).publicKey;
    },
    putKeymap: (input, revision) =>
      database().transaction(
        (db) => {
          const saved = db
            .select({ value: settings.value })
            .from(settings)
            .where(eq(settings.key, "keymap"))
            .get()?.value;
          const current = readKeymap(saved);
          if (revision !== undefined && keymapRevision(current) !== revision) return null;
          const value = { ...input, leader: input.leader ?? current.leader };
          db.insert(settings)
            .values({ key: "keymap", value })
            .onConflictDoUpdate({ target: settings.key, set: { value } })
            .run();
          return value;
        },
        { behavior: "immediate" },
      ),
    changed,
    putBoardColumns: (columns) => {
      database()
        .insert(settings)
        .values({ key: boardColumnsSettingKey, value: columns })
        .onConflictDoUpdate({ target: settings.key, set: { value: columns } })
        .run();
    },
    putDefaultAgent: ({ agent, apiProvider, model }) =>
      database().transaction((db) => {
        for (const [key, value] of [
          [defaultAgentKeys.agent, agent],
          [defaultAgentKeys.apiProvider, apiProvider],
          [defaultAgentKeys.model, model],
        ] as const)
          db.run(
            sql`INSERT INTO settings (key, value) VALUES (${key}, ${JSON.stringify(value)}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          );
      }),
    registeredProjectIds: () =>
      database()
        .select({ id: projects.id })
        .from(projects)
        .where(isNull(projects.removedAt))
        .all()
        .map((row) => row.id),
    async models(agent, apiProvider?: ApiProvider) {
      const response = await flow
        ?.runner()
        .forward("GET", agentModelsPath(agent, apiProvider))
        .catch(() => undefined);
      return response ?? new Response(null, { status: 503 });
    },
    projectRegistered: (id) =>
      !!database()
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.id, id), isNull(projects.removedAt)))
        .get(),
    storedProjectAgents: () =>
      database()
        .select({ agent: projects.agent })
        .from(projects)
        .where(isNull(projects.removedAt))
        .all()
        .map((row) => row.agent),
    storedDefaultAgent: () => {
      const values = new Map(
        database()
          .select()
          .from(settings)
          .where(inArray(settings.key, Object.values(defaultAgentKeys)))
          .all()
          .map(({ key, value }) => [key, value]),
      );
      const storedAgents = database()
        .select({ agent: projects.agent })
        .from(projects)
        .where(isNull(projects.removedAt))
        .all()
        .map((row) => row.agent);
      return defaultAgentRead(values, storedAgents);
    },
    defaultAgent: () => {
      const values = new Map(
        database()
          .select()
          .from(settings)
          .where(inArray(settings.key, Object.values(defaultAgentKeys)))
          .all()
          .map(({ key, value }) => [key, value]),
      );
      const storedAgents = database()
        .select({ agent: projects.agent })
        .from(projects)
        .where(isNull(projects.removedAt))
        .all()
        .map((row) => row.agent);
      return resolveDefaultAgent(defaultAgentRead(values, storedAgents));
    },
    putImprovement: (input) =>
      database().transaction((db) => {
        const values: [string, unknown][] = [
          ["improvement_enabled", input.enabled],
          ["personal_repository", input.personalRepository.trim()],
          ["personal_paths", input.personalPaths.trim()],
        ];
        for (const [key, value] of values)
          db.insert(settings)
            .values({ key, value })
            .onConflictDoUpdate({ target: settings.key, set: { value } })
            .run();
      }),
    putHarnessRepository: (value) => {
      if (value === null) {
        database().delete(settings).where(eq(settings.key, "harness_repository")).run();
        return;
      }
      database()
        .insert(settings)
        .values({ key: "harness_repository", value })
        .onConflictDoUpdate({ target: settings.key, set: { value } })
        .run();
    },
    async refreshHarness() {
      await flow
        ?.runner()
        .forward("POST", "/harness/refresh")
        .catch(() => {});
    },
    async refreshHarnessAndWait(repository) {
      const missingRouteMessage = harnessRefreshErrors.unsupported.message;
      const response = await flow
        ?.runner()
        .forward(
          "POST",
          "/harness/refresh-and-wait",
          { repository },
          { timeoutMs: harnessTimeoutMs, missingRouteMessage },
        )
        .catch(() => null);
      if (!response) return err("runner_unavailable");
      if (response.status === 404) return err("unsupported");
      if (response.status === 409) return err("conflict");
      const body: unknown = await response.json().catch(() => null);
      if (response.status === 503) {
        const unsupported = z.object({
          error: z.object({ message: z.literal(missingRouteMessage) }),
        });
        return err(unsupported.safeParse(body).success ? "unsupported" : "runner_unavailable");
      }
      const parsed = harnessRefreshResponse.safeParse(body);
      return response.status === 200 && parsed.success ? ok(parsed.data.harness) : err("internal");
    },
    inboxChanged: (projectIds) => flow?.inboxChanged(projectIds),
  };
}

async function listBackups(directory: string): Promise<BackupItem[]> {
  const files = (await optionalFile(() => readdir(directory, { withFileTypes: true }))) ?? [];
  const byId = new Map<string, string>();
  for (const file of files) {
    if (!file.isFile()) continue;
    const backup = backupFileId(file.name);
    if (!backup) continue;
    const key = `${backup.kind}:${backup.id}`;
    const current = byId.get(key);
    if (!current || isCompressedBackup(file.name)) byId.set(key, file.name);
  }
  const items = await Promise.all(
    [...byId.values()].map(async (name) => {
      const backup = backupFileId(name);
      if (!backup) return null;
      const file = await optionalFile(() => lstat(join(directory, name)));
      if (!file?.isFile()) return null;
      return {
        ...backup,
        createdAt: Math.trunc(file.mtimeMs),
        sizeBytes: file.size,
      } satisfies BackupItem;
    }),
  );
  return items
    .filter((item) => item !== null)
    .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));
}

async function optionalFile<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}
