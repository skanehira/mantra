import { fc, test } from "@fast-check/vitest";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect } from "vite-plus/test";
import { improvementItems, improvements } from "../db/schema";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../db/test-helpers";
import { diffFilesFromItems } from "./diff-content";
import { diffHashFromItems } from "./item-diff";
import { createImprovementReader } from "./read-repository";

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
const itemPaths = fc.uniqueArray(fc.constantFrom(...paths), { maxLength: paths.length });
const state = fc.constantFrom("open" as const, "applied" as const);

test.prop([state, itemPaths], { numRuns: 100 })(
  "一覧の変更の単位は、保存した変更前と変更後の内容から差分と diffHash を組み立てて返す",
  async (state, pathsToShow) => {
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
    const diffs = pathsToShow.map((path) => ({
      path,
      before: `古い ${path}\n`,
      after: `新しい ${path}\n`,
    }));
    for (const [index, diff] of diffs.entries())
      opened.db
        .insert(improvementItems)
        .values({
          id: `item-${index}`,
          improvementId: id,
          path: diff.path,
          before: diff.before,
          after: diff.after,
          replyingSince: null,
          conflictResolved: false,
          error: null,
          createdAt: 1,
          updatedAt: 1,
        })
        .run();
    const reader = createImprovementReader(() => opened);
    const found = (await reader.list([state])).find((entry) => entry.id === id)!;
    expect(found.items.map((item) => ({ path: item.path, diff: item.diff }))).toEqual(
      diffFilesFromItems(diffs)
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        .map((file) => ({ path: file.path, diff: file })),
    );
    expect(found.diffHash).toBe(diffHashFromItems(diffs));
  },
);
