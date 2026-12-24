import type { SectionKind } from "./list-sections";

export type SectionStore = {
  isOpen(screen: string, kind: SectionKind): boolean;
  setOpen(screen: string, kind: SectionKind, open: boolean): void;
};

type Stored = Partial<Record<SectionKind, boolean>>;

export function createSectionStore(storage: Pick<Storage, "getItem" | "setItem">): SectionStore {
  const key = (screen: string) => `mantra:phone:sections:${screen}`;
  const read = (screen: string): Stored => {
    try {
      const value: unknown = JSON.parse(storage.getItem(key(screen)) ?? "null");
      return value !== null && typeof value === "object" ? (value as Stored) : {};
    } catch {
      return {};
    }
  };
  return {
    isOpen: (screen, kind) => read(screen)[kind] !== false,
    setOpen: (screen, kind, open) => {
      const next: Stored = { ...read(screen), [kind]: open };
      try {
        storage.setItem(key(screen), JSON.stringify(next));
      } catch {}
    },
  };
}
