import type { ImprovementInput } from "../../shared/settings/improvement";
import type { DefaultAgentInput } from "../../shared/settings/default-agent";
import { z } from "zod";
import { defaultLeader } from "../../shared/settings/key-notation";
import {
  keymapSchema,
  type KeymapConfig,
  type KeymapEntry,
} from "../../shared/settings/keymap-schema";
import { settingsSchema, type Settings } from "../../shared/settings/settings-schema";
import type { KeymapPort } from "../buffer/keymap/registry";

type SettingsRead = Settings & { keymapRevision?: string };
type ReadPurpose = "open" | "save" | "restore" | "keymap" | "initial-keymap";
type SettingsApi = {
  load(): Promise<SettingsRead>;
  replace(entries: KeymapEntry[], revision?: string, leader?: string): Promise<KeymapConfig | null>;
  saveImprovement(input: ImprovementInput): Promise<void>;
  saveDefaultAgent(input: DefaultAgentInput): Promise<void>;
  saveBackup(input: { retentionDays: number }): Promise<{ retentionDays: number }>;
  saveAutoUpdate(input: { intervalMinutes: number }): Promise<void>;
};

const apiMessage = z.object({ error: z.object({ message: z.string() }) });

export function createSettingsApi(fetcher: typeof fetch): SettingsApi {
  async function body(response: Response, fallback: string) {
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) throw new Error(apiMessage.safeParse(data).data?.error.message ?? fallback);
    return data;
  }
  return {
    async load() {
      const response = await fetcher("/api/settings");
      const settings = settingsSchema.parse(await body(response, "設定を読み込めませんでした。"));
      const revision = response.headers.get("X-Keymap-Revision");
      return revision === null ? settings : { ...settings, keymapRevision: revision };
    },
    async replace(entries, revision, leader = defaultLeader) {
      const response = await fetcher("/api/settings/keymap", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          ...(revision === undefined ? {} : { "If-Match": revision }),
        },
        body: JSON.stringify({ leader, entries }),
      });
      if (revision !== undefined && response.status === 412) return null;
      return keymapSchema.parse(await body(response, "キーの割り当てを保存できませんでした。"));
    },
    async saveImprovement(input) {
      const response = await fetcher("/api/settings/improvement", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      await body(response, "改善の設定を保存できませんでした。");
    },
    async saveDefaultAgent(input) {
      const response = await fetcher("/api/settings/agent", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      await body(response, "全体の AI の設定を保存できませんでした。");
    },
    async saveBackup(input) {
      const response = await fetcher("/api/settings/backup", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      return z
        .object({ retentionDays: z.number().int().min(1).max(365) })
        .parse(await body(response, "保存する日数を保存できませんでした。"));
    },
    async saveAutoUpdate(input) {
      const response = await fetcher("/api/settings/auto-update", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      await body(response, "自動の更新の設定を保存できませんでした。");
    },
  };
}

export function createSettingsStore(
  api: SettingsApi,
  onReadError: (error: unknown) => void = () => {},
) {
  let current: Settings | null = null;
  let readRevision = 0;
  let savedKeymap: KeymapConfig | undefined;
  const readWaiters: {
    source: ReadPurpose;
    resolve: (result: Promise<SettingsRead>) => void;
  }[] = [];
  let backgroundPending = false;
  let pendingRead: Promise<SettingsRead> | undefined;
  let writes = 0;
  let refreshAfterWrite = false;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((listener) => listener());
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const readSettings = (
    source: "caller" | "background" | "internal" = "internal",
  ): Promise<SettingsRead> => {
    if (writes > 0) refreshAfterWrite = true;
    backgroundPending ||= source === "background";
    const request = api
      .load()
      .then((settings) => {
        if (pendingRead === request && writes === 0) {
          current = settings;
          ++readRevision;
          savedKeymap = settings.keymap;
          emit();
        }
        return settings;
      })
      .catch((error: unknown) => {
        if (pendingRead !== request || writes > 0) throw error;
        const needsSettingsError =
          backgroundPending || readWaiters.some((waiter) => waiter.source === "restore");
        const keymapWillNotify = readWaiters.some(
          (waiter) => waiter.source === "keymap" || waiter.source === "initial-keymap",
        );
        if (needsSettingsError && !keymapWillNotify && source !== "caller") onReadError(error);
        throw error;
      })
      .finally(() => {
        if (pendingRead !== request) return;
        pendingRead = undefined;
        if (writes === 0) {
          backgroundPending = false;
          for (const waiter of readWaiters.splice(0)) waiter.resolve(request);
        }
      });
    pendingRead = request;
    return request;
  };
  const refresh = () => (writes > 0 ? readLatest("open") : readSettings("caller"));
  const refreshInBackground = () => {
    if (writes > 0) refreshAfterWrite = true;
    else void readSettings("background").catch(() => {});
  };
  const readLatest = (source: ReadPurpose) => {
    const result = new Promise<SettingsRead>((resolve) => {
      readWaiters.push({ source, resolve });
    });
    if (writes > 0) refreshAfterWrite = true;
    else if (source !== "initial-keymap" || !pendingRead)
      void readSettings(source === "save" ? "background" : "internal").catch(() => {});
    return result;
  };
  const refreshAfterSave = async () => {
    await readLatest("save").catch(() => {});
  };
  const open = () => readLatest("open");
  const keymap = {
    load: async () => savedKeymap ?? (await readLatest("initial-keymap")).keymap,
    async loadLatest() {
      const settings = await readLatest("keymap");
      return settings.keymapRevision === undefined
        ? settings.keymap
        : { ...settings.keymap, revision: settings.keymapRevision };
    },
    subscribe,
    async replace(entries: KeymapEntry[], revision?: string, leader?: string) {
      refreshAfterWrite ||= pendingRead !== undefined;
      pendingRead = undefined;
      ++writes;
      try {
        const keymap =
          leader !== undefined
            ? await api.replace(entries, revision, leader)
            : revision === undefined
              ? await api.replace(entries)
              : await api.replace(entries, revision);
        if (keymap === null) return null;
        savedKeymap = keymap;
        if (current) current = { ...current, keymap };
        emit();
        return keymap;
      } finally {
        if (--writes === 0 && refreshAfterWrite) {
          refreshAfterWrite = false;
          refreshInBackground();
        }
      }
    },
  } satisfies KeymapPort;
  const saveImprovement = async (input: ImprovementInput) => {
    await api.saveImprovement(input);
    await refreshAfterSave();
  };
  const saveDefaultAgent = async (input: DefaultAgentInput) => {
    await api.saveDefaultAgent(input);
    await refreshAfterSave();
  };
  const saveBackup = async (retentionDays: number) => {
    await api.saveBackup({ retentionDays });
    await refreshAfterSave();
  };
  const saveAutoUpdate = async (input: { intervalMinutes: number }) => {
    await api.saveAutoUpdate(input);
    await refreshAfterSave();
  };
  return {
    snapshot: () => current,
    readRevision: () => readRevision,
    subscribe,
    open,
    refresh,
    refreshInBackground,
    refreshAfterSave,
    readForRestore: () => readLatest("restore"),
    keymap,
    saveImprovement,
    saveDefaultAgent,
    saveBackup,
    saveAutoUpdate,
  };
}

export type SettingsStore = ReturnType<typeof createSettingsStore>;
