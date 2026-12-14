import { z } from "zod";

export const recentKinds = ["workspace", "project", "conversation", "issue"] as const;
export type RecentKind = (typeof recentKinds)[number];
const entrySchema = z.strictObject({
  kind: z.enum(recentKinds),
  id: z.string(),
  at: z.number(),
});
export type RecentEntry = z.infer<typeof entrySchema>;
export const recentLimit = 200;
const storageKey = "sukuna:switcher:recent";

export function createRecentLog(storage: Pick<Storage, "getItem" | "setItem">, now: () => number) {
  function read(): RecentEntry[] {
    let stored: unknown;
    try {
      stored = JSON.parse(storage.getItem(storageKey) ?? "[]");
    } catch {
      return [];
    }
    if (!Array.isArray(stored)) return [];
    return stored.flatMap((entry) => {
      const parsed = entrySchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    });
  }
  return {
    read,
    record(kind: RecentKind, id: string) {
      const kept = read().filter((entry) => entry.kind !== kind || entry.id !== id);
      const next = [{ kind, id, at: now() }, ...kept].slice(0, recentLimit);
      storage.setItem(storageKey, JSON.stringify(next));
    },
  };
}
export type RecentLog = ReturnType<typeof createRecentLog>;
