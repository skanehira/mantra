import { randomUUID } from "node:crypto";
import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { agentModelsPath } from "../../../../shared/ipc";
import type { OpenedDatabase } from "../../../../shared/db/open";
import type { Directories } from "../../../../shared/env";
import type { ApiProvider } from "../../../../shared/agent";
import { conversations, projects, settings } from "../../../../shared/db/schema";
import { restoreReceiptSchema } from "../../../../shared/settings/restore-schema";
import type { RunnerLink } from "../../../runner-link";
import type { RestoreSupervisor, SettingsDependencies } from "../domain/ports";
import { readKeymap } from "../usecase/get-settings";
import { keymapRevision } from "./keymap-revision";

import { defaultAgentKeys, defaultAgentRead } from "../../../../shared/settings/default-agent";
import { resolveDefaultAgent } from "../../../../shared/agent";
import { backupRetentionDaysKey } from "../../../../shared/settings/backup-retention";
import { createBackupStore } from "../../../../shared/settings/backup-store";
import { requestRestore } from "../usecase/request-restore";
import { createRestoreFiles } from "./restore-files";
import { boardColumnsSettingKey } from "../../../../shared/settings/board-columns";
import { autoUpdateIntervalSettingKey } from "../../../../shared/settings/auto-update";

const settingKeys = [
  "keymap",
  "backup_status",
  "backup_retention_days",
  "last_restore",
  "improvement_enabled",
  "personal_repository",
  "personal_paths",
  "improvement_state",
  "default_agent",
  "default_api_provider",
  "default_model",
  autoUpdateIntervalSettingKey,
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
  log?: (entry: { level: "warn"; component: string; message: string; error?: unknown }) => void,
): SettingsDependencies {
  const files = createRestoreFiles(directories, restore?.receiptWarning);
  const backups = createBackupStore(directories);
  return {
    requestRestore: (backupId) =>
      requestRestore(backupId, {
        ...files,
        supervisor: restore?.supervisor ?? { request: async () => "unavailable" as const },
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
    listBackups: async () => files.listBackups(),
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
    putBackupRetention: (days) => {
      database()
        .insert(settings)
        .values({ key: backupRetentionDaysKey, value: days })
        .onConflictDoUpdate({ target: settings.key, set: { value: days } })
        .run();
    },
    cleanupBackups: (days) => backups.withLock(10_000, () => backups.prune(days)),
    logBackupCleanupFailure: (error) =>
      log?.({
        level: "warn",
        component: "server.settings",
        message: "古いバックアップを片付けられませんでした。",
        error,
      }),
    putAutoUpdateInterval: (minutes) => {
      database()
        .insert(settings)
        .values({ key: autoUpdateIntervalSettingKey, value: minutes })
        .onConflictDoUpdate({ target: settings.key, set: { value: minutes } })
        .run();
    },
    inboxChanged: (projectIds) => flow?.inboxChanged(projectIds),
  };
}
