import { fc, test } from "@fast-check/vitest";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect } from "vite-plus/test";
import type { DiffFile } from "../../../../shared/api/improvements";
import { improvementItems, improvements } from "../../../../shared/db/schema";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import { createImprovementReader } from "./improvement-read-repository";

let home: string;
let opened: OpenedDatabase;
beforeAll(() => {
  home = createTempHome();
  opened = openMigratedDatabase(home);
});
afterAll(() => {
  opened?.close();
  if (home) removeTempHome(home);
});

const paths = ["a.md", "b.md", "c.md", "d.md"] as const;
const diffFile = (path: string): DiffFile => ({
  path,
  status: "modified",
  binary: false,
  hunks: [
    {
      oldStart: 1,
      oldLines: 1,
      newStart: 1,
      newLines: 2,
      lines: [
        { kind: "del", oldNo: 1, newNo: null, text: "古い" },
        { kind: "add", oldNo: null, newNo: 1, text: "新しい" },
      ],
    },
  ],
});
const itemPaths = fc.uniqueArray(fc.constantFrom(...paths), { maxLength: paths.length });
const diffPaths = fc.uniqueArray(fc.constantFrom(...paths), { maxLength: paths.length });
const state = fc.constantFrom("open" as const, "applied" as const);

test.prop([state, itemPaths, diffPaths], { numRuns: 100 })(
  "一覧の変更の単位は、差分のファイルのうち保存された変更の単位だけを、そのファイルの差分とともに返す",
  async (state, itemPaths, diffPaths) => {
    const id = "prop-imp";
    opened.db.delete(improvements).where(eq(improvements.id, id)).run();
    opened.db
      .insert(improvements)
      .values({
        id,
        source: "lessons",
        target: "harness",
        projectId: null,
        repositoryPath: home,
        defaultBranch: "main",
        branch: "mantra/improve-prop",
        baseCommit: "base",
        headCommit: "head",
        title: "題",
        body: "本文",
        loosensVerification: false,
        justification: null,
        judgments: null,
        state,
        rejectReason: null,
        appliedCommit: state === "applied" ? "applied" : null,
        appliedAt: state === "applied" ? 1 : null,
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
    for (const [index, path] of itemPaths.entries())
      opened.db
        .insert(improvementItems)
        .values({
          id: `item-${index}`,
          improvementId: id,
          path,
          replyingSince: null,
          conflictResolved: false,
          error: null,
          createdAt: 1,
          updatedAt: 1,
        })
        .run();
    const files = diffPaths.map(diffFile);
    const reader = createImprovementReader(
      () => opened,
      async () => files,
      async () => null,
    );
    const found = (await reader.list([state])).find((entry) => entry.id === id)!;
    const expectedPaths = [...itemPaths].filter((path) => diffPaths.includes(path)).sort();
    expect(found.items.map((item) => ({ path: item.path, diff: item.diff }))).toEqual(
      expectedPaths.map((path) => ({ path, diff: diffFile(path) })),
    );
  },
);
