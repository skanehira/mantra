import { expect, it } from "vite-plus/test";
import { createRecentLog, recentLimit } from "./recent";

function memoryStorage(initial?: string) {
  const values = new Map<string, string>();
  if (initial !== undefined) values.set("sukuna:switcher:recent", initial);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    raw: () => values.get("sukuna:switcher:recent"),
  };
}

it("開き直した対象は前の記録を消し、新しい時刻で先頭に足す", () => {
  let now = 1;
  const storage = memoryStorage();
  const log = createRecentLog(storage, () => now++);
  log.record("conversation", "c");
  log.record("project", "p");
  log.record("conversation", "c");
  expect(log.read()).toEqual([
    { kind: "conversation", id: "c", at: 3 },
    { kind: "project", id: "p", at: 2 },
  ]);
});

it.each([
  [recentLimit - 1, recentLimit, "c0"],
  [recentLimit, recentLimit, "c1"],
])(
  "%i 件の記録に 1 件足すと %i 件に保ち、最も古いものから消して %s が最も古く残る",
  (before, after, oldest) => {
    let now = 0;
    const storage = memoryStorage();
    const log = createRecentLog(storage, () => now++);
    for (let index = 0; index < before; index++) log.record("conversation", `c${index}`);
    log.record("project", "p");
    const entries = log.read();
    expect([entries.length, entries.at(-1)?.id]).toEqual([after, oldest]);
  },
);

it("読めない記録や形の違う記録は無いものとして扱い、次に書くときに捨てる", () => {
  const storage = memoryStorage(
    JSON.stringify([
      { kind: "conversation", id: "c", at: 5 },
      { kind: "terminal", id: "t", at: 4 },
      { kind: "project", id: 3, at: 3 },
      "壊れた",
    ]),
  );
  const log = createRecentLog(storage, () => 9);
  const before = log.read();
  log.record("workspace", "w");
  expect([before, JSON.parse(storage.raw()!)]).toEqual([
    [{ kind: "conversation", id: "c", at: 5 }],
    [
      { kind: "workspace", id: "w", at: 9 },
      { kind: "conversation", id: "c", at: 5 },
    ],
  ]);
});

it("記録が JSON として読めなければ空として扱う", () => {
  expect(createRecentLog(memoryStorage("{"), () => 0).read()).toEqual([]);
});
