import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { err, ok } from "neverthrow";
import { dshStatusSchema, noDsh } from "../../../../shared/settings/settings-schema";
import {
  unavailableRunnerError,
  dshStatusPath,
  harnessRefreshErrors,
  agentModelsPath,
} from "../../../../shared/ipc";
import { harnessRefreshResponse, harnessTimeoutMs } from "../../../../shared/settings/harness";
import type { OpenedDatabase } from "../../../../shared/db/open";
import type { Directories } from "../../../../shared/env";
import { conversations, projects, settings } from "../../../../shared/db/schema";
import { restoreReceiptSchema } from "../../../../shared/settings/restore-schema";
import type { BackupItem } from "../../../../shared/settings/settings-schema";
import type { RunnerLink } from "../../../runner-link";
import type { RestoreSupervisor, SettingsDependencies } from "../domain/ports";
import { readKeymap } from "../usecase/get-settings";
import { keymapRevision } from "./keymap-revision";

import { defaultAgentKeys, defaultAgentRead } from "../../../../shared/settings/default-agent";
import { resolveDefaultAgent } from "../../../../shared/agent";
import { backupFileId } from "../../../../shared/settings/backup-paths";
import { requestRestore } from "../usecase/request-restore";
import { createRestoreFiles } from "./restore-files";

const settingKeys = [
  "keymap",
  "flow_paused",
  "backup_status",
  "last_restore",
  "harness_repository",
  "harness_state",
  "improvement_enabled",
  "personal_repository",
  "personal_paths",
  "sukuna_project",
  "improvement_state",
  "default_agent",
  "default_api_provider",
  "default_model",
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
): SettingsDependencies {
  const pendingPaths: { previous: string | null }[] = [];
  function dshPath() {
    const value = database()
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.key, "dsh.path"))
      .get()?.value;
    return typeof value === "string" ? value : null;
  }
  function putDshPath(value: string | null) {
    if (value === null) database().delete(settings).where(eq(settings.key, "dsh.path")).run();
    else
      database()
        .insert(settings)
        .values({ key: "dsh.path", value })
        .onConflictDoUpdate({ target: settings.key, set: { value } })
        .run();
  }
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
    home: homedir,
    stageDshPath(value) {
      const change = { previous: dshPath() };
      putDshPath(value);
      pendingPaths.push(change);
      return (saved) => {
        const index = pendingPaths.indexOf(change);
        if (index < 0) return;
        if (saved) {
          pendingPaths.splice(0, index + 1);
          return;
        }
        pendingPaths.splice(index, 1);
        const next = pendingPaths[index];
        if (next) next.previous = change.previous;
        else if (dshPath() === value) putDshPath(change.previous);
      };
    },
    async dshStatus() {
      const path = dshPath();
      if (!path) return ok(noDsh);
      const response = await flow
        ?.runner()
        .forward("GET", dshStatusPath)
        .catch(() => undefined);
      if (!response?.ok) return err(unavailableRunnerError);
      const parsed = dshStatusSchema.safeParse(await response.json().catch(() => null));
      return parsed.success && parsed.data.path === path
        ? ok(parsed.data)
        : err(unavailableRunnerError);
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
    readVapidPublicKey: () => readVapidPublicKey(join(directories.data, "vapid.json")),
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
    putFlowPaused: (value) => {
      database()
        .insert(settings)
        .values({ key: "flow_paused", value })
        .onConflictDoUpdate({ target: settings.key, set: { value } })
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
    async models(agent) {
      const response = await flow
        ?.runner()
        .forward("GET", agentModelsPath(agent))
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
        if (input.sukunaProject === null)
          db.delete(settings).where(eq(settings.key, "sukuna_project")).run();
        else values.push(["sukuna_project", input.sukunaProject]);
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
    async notifyFlow() {
      await flow
        ?.runner()
        .forward("POST", "/flow/notify", {})
        .catch(() => {});
    },
    inboxChanged: (projectIds) => flow?.inboxChanged(projectIds),
  };
}

async function listBackups(directory: string): Promise<BackupItem[]> {
  const files = (await optionalFile(() => readdir(directory, { withFileTypes: true }))) ?? [];
  const items = await Promise.all(
    files
      .filter((file) => file.isFile())
      .map(async ({ name }) => {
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

async function readVapidPublicKey(path: string): Promise<string | null> {
  const raw = await optionalFile(() => readFile(path, "utf8"));
  if (raw === null) return null;
  return publicKeySchema.parse(JSON.parse(raw)).publicKey;
}

async function optionalFile<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}
