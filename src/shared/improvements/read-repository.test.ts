import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { DiffFile, Improvement, ImprovementLesson } from "../api/improvements";
import {
  improvementComments,
  improvementItems,
  improvementLessons,
  improvements,
  lessonCandidates,
  lessons,
  settings,
} from "../db/schema";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../db/test-helpers";
import { readLessons } from "../lessons/lesson-read-repository";
import { createImprovementReader } from "./read-repository";

const lessonCount = 200;
const openImprovementCount = 20;
const lessonsPerOpenImprovement = 10;

let home: string;
let opened: OpenedDatabase;

function hashOf(items: { path: string; deleted: string[]; added: string[] }[]): string {
  const canonical = [...items]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((item) => ({ path: item.path, deleted: item.deleted, added: item.added }));
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

function lessonRow(index: number) {
  return {
    kind: "misunderstood" as const,
    statement: `教訓 ${index}`,
    appliesWhen: `場面 ${index}`,
    ruleStatus: "absent" as const,
    direction: "short" as const,
    firstFailedStage: "implementation" as const,
    target: "harness" as const,
  };
}

function expectedLesson(index: number): ImprovementLesson {
  return {
    id: `lesson-${index}`,
    ...lessonRow(index),
    project: null,
    status: "proposed",
    strength: "none",
    appliedAt: null,
    dismissedAt: null,
    evidence: [
      {
        id: `cand-${index}`,
        conversationId: `conv-${index}`,
        conversationTitle: `会話 ${index}`,
        seqFrom: 1,
        seqTo: 2,
        occurredAt: 2000 + index,
        flagged: false,
        note: `根拠 ${index}`,
        agent: null,
      },
    ],
    improvementKind: "add",
  };
}

function expectedWhy(lessonIndices: readonly number[]): string {
  return lessonIndices
    .map(
      (index) =>
        `- **教訓 ${index}**\n  当てはまる場面: 場面 ${index}\n  根拠 (会話 ${index}): 根拠 ${index}`,
    )
    .join("\n\n");
}

function openItemDiff(index: number): DiffFile {
  return {
    path: `src/file-${index}.ts`,
    status: "modified",
    binary: false,
    hunks: [
      {
        oldStart: 1,
        oldLines: 1,
        newStart: 1,
        newLines: 1,
        lines: [
          { kind: "del", oldNo: 1, newNo: null, text: "old" },
          { kind: "add", oldNo: null, newNo: 1, text: "new" },
        ],
      },
    ],
  };
}

function expectedOpenImprovement(index: number): Improvement {
  const lessonIndices = Array.from(
    { length: lessonsPerOpenImprovement },
    (_, offset) => index * lessonsPerOpenImprovement + offset,
  );
  return {
    id: `open-${index}`,
    source: "lessons",
    target: "harness",
    project: null,
    title: `改善 ${index}`,
    body: `本文 ${index}`,
    justification: null,
    repository: `repo-${index}`,
    repositoryPath: `/repos/repo-${index}`,
    defaultBranch: "main",
    diffHash: hashOf([{ path: `src/file-${index}.ts`, deleted: ["old\n"], added: ["new\n"] }]),
    state: "open",
    rejectReason: null,
    loosensVerification: false,
    why: expectedWhy(lessonIndices),
    cautions: [],
    createdAt: 1000 + index,
    appliedCommit: null,
    lessons: lessonIndices.map(expectedLesson),
    judgments: [],
    items: [
      {
        id: `item-open-${index}`,
        path: `src/file-${index}.ts`,
        conflictResolved: false,
        replying: false,
        error: null,
        range: { start: 1, end: 1 },
        diff: openItemDiff(index),
        comments: [
          {
            id: `comment-open-${index}`,
            author: "developer",
            body: `コメント ${index}`,
            quote: null,
            changedDiff: false,
            failed: false,
            createdAt: 3000 + index,
          },
        ],
      },
    ],
  };
}

const adoptedItemDiff: DiffFile = {
  path: "a.txt",
  status: "added",
  binary: false,
  hunks: [
    {
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: 1,
      lines: [{ kind: "add", oldNo: null, newNo: 1, text: "hello" }],
    },
  ],
};

const expectedAdoptedImprovement: Improvement = {
  id: "adopted-1",
  source: "lessons",
  target: "personal",
  project: null,
  title: "採用済み",
  body: "採用の本文",
  justification: "根拠の文",
  repository: "personal-repo",
  repositoryPath: "",
  defaultBranch: "",
  diffHash: hashOf([{ path: "a.txt", deleted: [], added: ["hello\n"] }]),
  state: "adopted",
  rejectReason: null,
  loosensVerification: true,
  why: expectedWhy([0, 1]),
  cautions: [
    [
      "検証を緩める変更を含む",
      "レビューの観点か機械の検査を、消すか弱める変更です。差分で消える行を確かめてください。AI が示した根拠: 根拠の文",
    ],
  ],
  createdAt: 900,
  appliedCommit: null,
  lessons: [expectedLesson(0), expectedLesson(1)],
  judgments: [
    { improvementId: "adopted-1", title: "新しい却下", reason: "新しい理由", rejectedAt: 200 },
    { improvementId: "adopted-1", title: "古い却下", reason: "古い理由", rejectedAt: 100 },
  ],
  items: [
    {
      id: "adopted-item",
      path: "a.txt",
      conflictResolved: false,
      replying: false,
      error: null,
      range: { start: 1, end: 1 },
      diff: adoptedItemDiff,
      comments: [
        {
          id: "adopted-comment",
          author: "ai",
          body: "コメント本文",
          quote: { source: "background", lines: ["引用"] },
          changedDiff: true,
          failed: false,
          createdAt: 5000,
        },
      ],
    },
  ],
};

beforeAll(() => {
  home = createTempHome();
  opened = openMigratedDatabase(home);
  const { db } = opened;
  db.transaction((tx) => {
    tx.insert(settings).values({ key: "personal_repository", value: "personal-repo" }).run();
    tx.insert(lessons)
      .values(
        Array.from({ length: lessonCount }, (_, index) => ({
          id: `lesson-${index}`,
          projectId: null,
          ...lessonRow(index),
          strength: "none" as const,
          appliedAt: null,
          dismissedAt: null,
          mergedInto: null,
          createdAt: 4000 + index,
          updatedAt: 4000 + index,
        })),
      )
      .run();
    tx.insert(lessonCandidates)
      .values(
        Array.from({ length: lessonCount }, (_, index) => ({
          id: `cand-${index}`,
          conversationId: `conv-${index}`,
          projectId: "p",
          conversationStartedAt: 1500,
          conversationTitle: `会話 ${index}`,
          seqFrom: 1,
          seqTo: 2,
          occurredAt: 2000 + index,
          ...lessonRow(index),
          flagged: false,
          urgency: "normal" as const,
          note: `根拠 ${index}`,
          agent: null,
          lessonId: `lesson-${index}`,
          discardReason: null,
          createdAt: 2500,
        })),
      )
      .run();
    tx.insert(improvements)
      .values([
        ...Array.from({ length: openImprovementCount }, (_, index) => ({
          id: `open-${index}`,
          source: "lessons" as const,
          target: "harness" as const,
          projectId: null,
          repositoryPath: `/repos/repo-${index}`,
          defaultBranch: "main",
          title: `改善 ${index}`,
          body: `本文 ${index}`,
          loosensVerification: false,
          justification: null,
          judgments: null,
          state: "open" as const,
          rejectReason: null,
          appliedCommit: null,
          appliedAt: null,
          createdAt: 1000 + index,
          updatedAt: 1000 + index,
        })),
        {
          id: "adopted-1",
          source: "lessons" as const,
          target: "personal" as const,
          projectId: null,
          repositoryPath: null,
          defaultBranch: null,
          title: "採用済み",
          body: "採用の本文",
          loosensVerification: true,
          justification: "根拠の文",
          judgments: [
            { improvementId: "adopted-1", title: "古い却下", reason: "古い理由", rejectedAt: 100 },
            {
              improvementId: "adopted-1",
              title: "新しい却下",
              reason: "新しい理由",
              rejectedAt: 200,
            },
          ],
          state: "adopted" as const,
          rejectReason: null,
          appliedCommit: null,
          appliedAt: null,
          createdAt: 900,
          updatedAt: 900,
        },
      ])
      .run();
    tx.insert(improvementItems)
      .values([
        ...Array.from({ length: openImprovementCount }, (_, index) => ({
          id: `item-open-${index}`,
          improvementId: `open-${index}`,
          path: `src/file-${index}.ts`,
          before: "old\n",
          after: "new\n",
          replyingSince: null,
          conflictResolved: false,
          error: null,
          session: null,
          createdAt: 1000 + index,
          updatedAt: 1000 + index,
        })),
        {
          id: "adopted-item",
          improvementId: "adopted-1",
          path: "a.txt",
          before: null,
          after: "hello\n",
          replyingSince: null,
          conflictResolved: false,
          error: null,
          session: null,
          createdAt: 900,
          updatedAt: 900,
        },
      ])
      .run();
    tx.insert(improvementComments)
      .values([
        ...Array.from({ length: openImprovementCount }, (_, index) => ({
          id: `comment-open-${index}`,
          itemId: `item-open-${index}`,
          author: "developer" as const,
          body: `コメント ${index}`,
          quote: null,
          changedDiff: false,
          failed: false,
          createdAt: 3000 + index,
        })),
        {
          id: "adopted-comment",
          itemId: "adopted-item",
          author: "ai" as const,
          body: "コメント本文",
          quote: { source: "background" as const, lines: ["引用"] },
          changedDiff: true,
          failed: false,
          createdAt: 5000,
        },
      ])
      .run();
    tx.insert(improvementLessons)
      .values([
        ...Array.from({ length: openImprovementCount }, (_, index) =>
          Array.from({ length: lessonsPerOpenImprovement }, (_, offset) => ({
            improvementId: `open-${index}`,
            lessonId: `lesson-${index * lessonsPerOpenImprovement + offset}`,
          })),
        ).flat(),
        { improvementId: "adopted-1", lessonId: "lesson-0" },
        { improvementId: "adopted-1", lessonId: "lesson-1" },
      ])
      .run();
  });
});

afterAll(() => {
  opened?.close();
  if (home) removeTempHome(home);
});

function countingReader() {
  let calls = 0;
  const reader = createImprovementReader(() => opened, {
    readLessons: (database) => {
      calls += 1;
      return readLessons(database);
    },
  });
  return {
    reader,
    calls: () => calls,
    reset: () => {
      calls = 0;
    },
  };
}

describe("改善案の一覧の読み出し", () => {
  it("改善案が 20 件のとき、readLessons を 1 回だけ呼び、一覧の内容が期待する値と一致する", async () => {
    const counting = countingReader();
    const list = await counting.reader.list(["open"]);
    expect(counting.calls()).toBe(1);
    expect(list).toEqual(
      Array.from({ length: openImprovementCount }, (_, index) =>
        expectedOpenImprovement(openImprovementCount - 1 - index),
      ),
    );
  });

  it("改善案が 1 件のとき、readLessons を 1 回だけ呼び、一覧の内容が期待する値と一致する", async () => {
    const counting = countingReader();
    const list = await counting.reader.list(["adopted"]);
    expect(counting.calls()).toBe(1);
    expect(list).toEqual([expectedAdoptedImprovement]);
  });

  it("改善案が 0 件のとき、readLessons を呼ばず、一覧は空になる", async () => {
    const counting = countingReader();
    const list = await counting.reader.list(["rejected"]);
    expect(counting.calls()).toBe(0);
    expect(list).toEqual([]);
  });
});
