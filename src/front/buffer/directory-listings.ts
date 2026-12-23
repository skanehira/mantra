const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function matchDirectoryEntries<T extends { name: string }>(
  entries: readonly T[],
  prefix: string,
): T[] {
  const lower = prefix.toLowerCase();
  const shown = (name: string) => !name.startsWith(".") || prefix.startsWith(".");
  return entries
    .filter((entry) => entry.name.toLowerCase().startsWith(lower) && shown(entry.name))
    .toSorted(
      (a, b) => byText(a.name.toLowerCase(), b.name.toLowerCase()) || byText(a.name, b.name),
    );
}

export type DirectoryLookup<T> =
  | { kind: "loading" }
  | { kind: "ready"; listing: T }
  | { kind: "failed"; error: unknown };

export type DirectoryLookupFunction<T> = ((directory: string) => DirectoryLookup<T>) & {
  peek(directory: string): DirectoryLookup<T> | undefined;
};

export function createDirectoryListings<T>(
  read: (directory: string) => Promise<T>,
  changed: () => void,
): DirectoryLookupFunction<T> {
  const listings = new Map<string, DirectoryLookup<T>>();
  const load = (directory: string) => {
    listings.set(directory, { kind: "loading" });
    const settle = (next: DirectoryLookup<T>) => {
      listings.set(directory, next);
      changed();
      if (next.kind === "failed") listings.delete(directory);
    };
    read(directory).then(
      (listing) => settle({ kind: "ready", listing }),
      (error: unknown) => settle({ kind: "failed", error }),
    );
  };
  const lookup = ((directory: string) => {
    if (!listings.has(directory)) load(directory);
    return listings.get(directory)!;
  }) as DirectoryLookupFunction<T>;
  lookup.peek = (directory) => listings.get(directory);
  return lookup;
}
