import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import {
  improvementEvents,
  improvementRoundEvents,
  improvements,
  projects,
  settings,
} from "../../../../shared/db/schema";
import { readImprovementProgress } from "./improvement-progress-repository";

let home: string;
let opened: OpenedDatabase;

beforeEach(() => {
  home = createTempHome();
  opened = openMigratedDatabase(home);
});
afterEach(() => {
  opened.close();
  removeTempHome(home);
});

const state = (value: Record<string, unknown>) => {
  opened.db
    .insert(settings)
    .values({
      key: "improvement_state",
      value: {
        lastStartedAt: null,
        lastFinishedAt: null,
        lastKind: null,
        lastFullStartedAt: null,
        running: false,
        lastError: null,
        progress: null,
        criteriaCheckedAt: null,
        ...value,
      },
    })
    .run();
};

const roundEvent = (row: {
  id: string;
  at: number;
  step: "pick" | "summarize" | "propose";
  kind: typeof improvementRoundEvents.$inferInsert.kind;
  roundStartedAt?: number;
  refId?: string | null;
  subject?: string | null;
  detail?: string | null;
  count?: number | null;
  total?: number | null;
}) => {
  opened.db
    .insert(improvementRoundEvents)
    .values({ roundStartedAt: 1000, ...row })
    .run();
};

const improvement = (id: string, fields: Partial<typeof improvements.$inferInsert> = {}) => {
  opened.db
    .insert(improvements)
    .values({
      id,
      source: "lessons",
      target: "project",
      projectId: "p",
      repositoryPath: home,
      defaultBranch: "main",
      branch: "b",
      baseCommit: "base",
      headCommit: "head",
      title: `${id} の題`,
      body: "本文",
      loosensVerification: false,
      state: "open",
      createdAt: 1,
      updatedAt: 1,
      ...fields,
    })
    .run();
};

it("回が動いておらず最後の回も失敗していなければ、回を返さない", () => {
  state({ lastStartedAt: 1000, lastFinishedAt: 2000, lastKind: "daily", lastError: null });
  expect(readImprovementProgress(opened)).toEqual({
    round: null,
    proposalEvents: [],
    proposalEventsMore: false,
  });
});

it("動いている回の手順の状態と件数、できごとを新しい順に返す", () => {
  state({
    running: true,
    lastKind: "daily",
    lastStartedAt: 1000,
    progress: { step: "propose", done: 1, total: 3 },
  });
  roundEvent({ id: "e01", at: 1001, step: "pick", kind: "step_started", total: 2 });
  roundEvent({ id: "e02", at: 1002, step: "pick", kind: "step_finished", count: 2, total: 2 });
  roundEvent({
    id: "e03",
    at: 1003,
    step: "pick",
    kind: "picked",
    refId: "c1",
    subject: "在庫の会話",
    count: 2,
  });
  roundEvent({
    id: "e04",
    at: 1004,
    step: "pick",
    kind: "pick_failed",
    refId: "c2",
    subject: "",
    detail: "会話 1 本の抽出が 15 分以内に終わりませんでした。",
  });
  roundEvent({ id: "e05", at: 1005, step: "summarize", kind: "step_started", total: 1 });
  roundEvent({
    id: "e06",
    at: 1006,
    step: "summarize",
    kind: "step_finished",
    count: 1,
    total: 1,
  });
  roundEvent({
    id: "e07",
    at: 1007,
    step: "summarize",
    kind: "summarized",
    count: 1,
    total: 2,
  });
  roundEvent({ id: "e08", at: 1008, step: "propose", kind: "step_started", total: 3 });
  roundEvent({
    id: "e09",
    at: 1009,
    step: "propose",
    kind: "proposal_created",
    refId: "i1",
    subject: "案 1",
    count: 2,
  });
  roundEvent({
    id: "e10",
    at: 1010,
    step: "propose",
    kind: "proposal_attached",
    refId: "i2",
    subject: "案 2",
    count: 1,
  });
  roundEvent({
    id: "e11",
    at: 1011,
    step: "propose",
    kind: "lesson_skipped",
    refId: "l1",
    subject: "教訓の文",
    detail: "重複している(重複の相手: L0)",
  });
  roundEvent({
    id: "e12",
    at: 1012,
    step: "propose",
    kind: "proposal_failed",
    subject: "最初の教訓",
    count: 2,
    detail: "改善案を作れませんでした。",
  });
  roundEvent({
    id: "e13",
    at: 1013,
    step: "propose",
    kind: "criteria_changed",
    refId: "i3",
    subject: "基準の案",
  });
  roundEvent({ id: "e14b", at: 1014, step: "propose", kind: "criteria_unchanged" });
  roundEvent({
    id: "e14a",
    at: 1014,
    step: "propose",
    kind: "criteria_failed",
    detail: "基準を見直せませんでした。",
  });
  roundEvent({
    id: "old",
    at: 9999,
    step: "propose",
    kind: "criteria_unchanged",
    roundStartedAt: 999,
  });
  const progress = readImprovementProgress(opened);
  expect(progress.round).toEqual({
    kind: "daily",
    startedAt: 1000,
    finishedAt: null,
    running: true,
    error: null,
    steps: [
      { step: "pick", state: "done", done: 2, total: 2 },
      { step: "summarize", state: "done", done: 1, total: 1 },
      { step: "propose", state: "doing", done: 1, total: 3 },
    ],
    events: [
      { id: "e14b", kind: "criteria_unchanged", at: 1014 },
      {
        id: "e14a",
        kind: "criteria_failed",
        at: 1014,
        reason: "基準を見直せませんでした。",
      },
      {
        id: "e13",
        kind: "criteria_changed",
        at: 1013,
        improvementId: "i3",
        title: "基準の案",
      },
      {
        id: "e12",
        kind: "proposal_failed",
        at: 1012,
        lesson: "最初の教訓",
        lessons: 2,
        reason: "改善案を作れませんでした。",
      },
      {
        id: "e11",
        kind: "lesson_skipped",
        at: 1011,
        lessonId: "l1",
        statement: "教訓の文",
        reason: "重複している(重複の相手: L0)",
      },
      {
        id: "e10",
        kind: "proposal_attached",
        at: 1010,
        improvementId: "i2",
        title: "案 2",
        lessons: 1,
      },
      {
        id: "e09",
        kind: "proposal_created",
        at: 1009,
        improvementId: "i1",
        title: "案 1",
        lessons: 2,
      },
      { id: "e07", kind: "summarized", at: 1007, candidates: 2, lessons: 1 },
      {
        id: "e04",
        kind: "pick_failed",
        at: 1004,
        conversationId: "c2",
        title: null,
        reason: "会話 1 本の抽出が 15 分以内に終わりませんでした。",
      },
      {
        id: "e03",
        kind: "picked",
        at: 1003,
        conversationId: "c1",
        title: "在庫の会話",
        candidates: 2,
      },
    ],
  });
});

it("急ぎの回で拾う手順が無ければ、拾う手順は行わないとし、始まっていない手順は未着手とする", () => {
  state({
    running: true,
    lastKind: "urgent",
    lastStartedAt: 1000,
    progress: { step: "summarize", done: 0, total: 1 },
  });
  roundEvent({ id: "s1", at: 1001, step: "summarize", kind: "step_started", total: 1 });
  const round = readImprovementProgress(opened).round!;
  expect(round.steps).toEqual([
    { step: "pick", state: "skipped", done: 0, total: 0 },
    { step: "summarize", state: "doing", done: 0, total: 1 },
    { step: "propose", state: "pending", done: 0, total: 0 },
  ]);
});

it("やり直しの回でまとめ残しの候補が無ければ、拾う手順とまとめる手順を行わないとする", () => {
  state({
    running: true,
    lastKind: "retry",
    lastStartedAt: 1000,
    progress: { step: "propose", done: 0, total: 1 },
  });
  roundEvent({ id: "p1", at: 1001, step: "propose", kind: "step_started", total: 1 });
  const round = readImprovementProgress(opened).round!;
  expect(round.steps).toEqual([
    { step: "pick", state: "skipped", done: 0, total: 0 },
    { step: "summarize", state: "skipped", done: 0, total: 0 },
    { step: "propose", state: "doing", done: 0, total: 1 },
  ]);
});

it("やり直しの回でまとめ残しの候補をまとめているときは、拾う手順だけを行わないとする", () => {
  state({
    running: true,
    lastKind: "retry",
    lastStartedAt: 1000,
    progress: { step: "summarize", done: 0, total: 2 },
  });
  roundEvent({ id: "s1", at: 1001, step: "summarize", kind: "step_started", total: 2 });
  const round = readImprovementProgress(opened).round!;
  expect(round.steps).toEqual([
    { step: "pick", state: "skipped", done: 0, total: 0 },
    { step: "summarize", state: "doing", done: 0, total: 2 },
    { step: "propose", state: "pending", done: 0, total: 0 },
  ]);
});

it("失敗して終わった回は、終えた件数が全件数より少ない手順を中断として返す", () => {
  state({
    running: false,
    lastKind: "daily",
    lastStartedAt: 1000,
    lastFinishedAt: 2000,
    lastError: "改善案を作れませんでした。",
  });
  roundEvent({ id: "p1", at: 1001, step: "pick", kind: "step_started", total: 2 });
  roundEvent({ id: "s1", at: 1002, step: "summarize", kind: "step_started", total: 2 });
  roundEvent({
    id: "s2",
    at: 1003,
    step: "summarize",
    kind: "step_finished",
    count: 1,
    total: 2,
  });
  roundEvent({
    id: "pf",
    at: 1004,
    step: "propose",
    kind: "proposal_failed",
    detail: "改善案を作れませんでした。",
  });
  expect(readImprovementProgress(opened).round).toEqual({
    kind: "daily",
    startedAt: 1000,
    finishedAt: 2000,
    running: false,
    error: "改善案を作れませんでした。",
    steps: [
      { step: "pick", state: "interrupted", done: 0, total: 2 },
      { step: "summarize", state: "interrupted", done: 1, total: 2 },
      { step: "propose", state: "pending", done: 0, total: 0 },
    ],
    events: [
      {
        id: "pf",
        kind: "proposal_failed",
        at: 1004,
        lesson: null,
        lessons: null,
        reason: "改善案を作れませんでした。",
      },
    ],
  });
});

it("改善案の動きは改善案の名前を組み立てて新しい順に返し、改善案の行が無いできごとは返さない", () => {
  opened.db
    .insert(projects)
    .values({ workspaceId: "w", id: "p", name: "在庫", path: home, defaultBranch: "main" })
    .run();
  opened.db.insert(settings).values({ key: "personal_repository", value: "me/notes" }).run();
  improvement("i-project", { target: "project", projectId: "p" });
  improvement("i-personal", { target: "personal", projectId: null, repositoryPath: null });
  improvement("i-harness", { target: "harness", projectId: null, repositoryPath: "/tmp/mantra" });
  improvement("i-criteria", {
    source: "criteria",
    target: "app",
    projectId: null,
    repositoryPath: "/tmp/mantra",
  });
  opened.db
    .insert(improvementEvents)
    .values([
      { id: "e01", improvementId: "i-project", at: 1, kind: "created", count: 2 },
      { id: "e02", improvementId: "i-criteria", at: 2, kind: "created", count: null },
      { id: "e03", improvementId: "i-project", at: 3, kind: "lessons_added", count: 1 },
      { id: "e04", improvementId: "i-project", at: 4, kind: "adopted" },
      { id: "e05", improvementId: "i-project", at: 5, kind: "unadopted" },
      {
        id: "e06",
        improvementId: "i-project",
        at: 6,
        kind: "rejected",
        detail: "要らない",
      },
      { id: "e07", improvementId: "i-personal", at: 7, kind: "apply_started", count: 2 },
      { id: "e08", improvementId: "i-harness", at: 8, kind: "apply_succeeded", count: 2 },
      {
        id: "e09",
        improvementId: "i-harness",
        at: 9,
        kind: "apply_failed",
        failures: [
          { repository: "mantra", path: "a.md", range: null, itemId: "x", reason: "失敗" },
        ],
      },
      { id: "e10", improvementId: "i-project", at: 10, kind: "conflict_resolved", path: "b.md" },
      { id: "e11", improvementId: "i-project", at: 11, kind: "diff_fixed", path: "c.md" },
    ])
    .run();
  opened.sqlite.pragma("foreign_keys = OFF");
  opened.db
    .insert(improvementEvents)
    .values({ id: "orphan", improvementId: "missing", at: 100, kind: "adopted" })
    .run();
  opened.sqlite.pragma("foreign_keys = ON");
  const progress = readImprovementProgress(opened);
  expect(progress.proposalEvents).toEqual([
    {
      id: "e11",
      at: 11,
      improvement: {
        id: "i-project",
        title: "i-project の題",
        source: "lessons",
        target: "project",
        project: { id: "p", name: "在庫" },
        repository: "在庫",
        state: "open",
      },
      event: { kind: "diff_fixed", path: "c.md" },
    },
    {
      id: "e10",
      at: 10,
      improvement: {
        id: "i-project",
        title: "i-project の題",
        source: "lessons",
        target: "project",
        project: { id: "p", name: "在庫" },
        repository: "在庫",
        state: "open",
      },
      event: { kind: "conflict_resolved", path: "b.md" },
    },
    {
      id: "e09",
      at: 9,
      improvement: {
        id: "i-harness",
        title: "i-harness の題",
        source: "lessons",
        target: "harness",
        project: null,
        repository: "mantra",
        state: "open",
      },
      event: {
        kind: "apply_failed",
        failures: [
          { repository: "mantra", path: "a.md", range: null, itemId: "x", reason: "失敗" },
        ],
      },
    },
    {
      id: "e08",
      at: 8,
      improvement: {
        id: "i-harness",
        title: "i-harness の題",
        source: "lessons",
        target: "harness",
        project: null,
        repository: "mantra",
        state: "open",
      },
      event: { kind: "apply_succeeded", count: 2 },
    },
    {
      id: "e07",
      at: 7,
      improvement: {
        id: "i-personal",
        title: "i-personal の題",
        source: "lessons",
        target: "personal",
        project: null,
        repository: "me/notes",
        state: "open",
      },
      event: { kind: "apply_started", count: 2 },
    },
    {
      id: "e06",
      at: 6,
      improvement: {
        id: "i-project",
        title: "i-project の題",
        source: "lessons",
        target: "project",
        project: { id: "p", name: "在庫" },
        repository: "在庫",
        state: "open",
      },
      event: { kind: "rejected", reason: "要らない" },
    },
    {
      id: "e05",
      at: 5,
      improvement: {
        id: "i-project",
        title: "i-project の題",
        source: "lessons",
        target: "project",
        project: { id: "p", name: "在庫" },
        repository: "在庫",
        state: "open",
      },
      event: { kind: "unadopted" },
    },
    {
      id: "e04",
      at: 4,
      improvement: {
        id: "i-project",
        title: "i-project の題",
        source: "lessons",
        target: "project",
        project: { id: "p", name: "在庫" },
        repository: "在庫",
        state: "open",
      },
      event: { kind: "adopted" },
    },
    {
      id: "e03",
      at: 3,
      improvement: {
        id: "i-project",
        title: "i-project の題",
        source: "lessons",
        target: "project",
        project: { id: "p", name: "在庫" },
        repository: "在庫",
        state: "open",
      },
      event: { kind: "lessons_added", lessons: 1 },
    },
    {
      id: "e02",
      at: 2,
      improvement: {
        id: "i-criteria",
        title: "i-criteria の題",
        source: "criteria",
        target: "app",
        project: null,
        repository: "mantra",
        state: "open",
      },
      event: { kind: "created", lessons: null },
    },
    {
      id: "e01",
      at: 1,
      improvement: {
        id: "i-project",
        title: "i-project の題",
        source: "lessons",
        target: "project",
        project: { id: "p", name: "在庫" },
        repository: "在庫",
        state: "open",
      },
      event: { kind: "created", lessons: 2 },
    },
  ]);
  expect(progress.proposalEventsMore).toBe(false);
});

describe("改善案の動きの件数の上限", () => {
  beforeEach(() => {
    improvement("i");
    opened.db
      .insert(improvementEvents)
      .values([
        { id: "e1", improvementId: "i", at: 1, kind: "adopted" },
        { id: "e2", improvementId: "i", at: 2, kind: "adopted" },
        { id: "e3", improvementId: "i", at: 3, kind: "adopted" },
      ])
      .run();
  });

  it("上限と同じ件数なら、古い動きがあることを示さずにすべて返す", () => {
    const progress = readImprovementProgress(opened, 3);
    expect(progress.proposalEvents.map((event) => event.id)).toEqual(["e3", "e2", "e1"]);
    expect(progress.proposalEventsMore).toBe(false);
  });

  it("上限より 1 件多いと、上限の件数だけ返して古い動きがあることを示す", () => {
    const progress = readImprovementProgress(opened, 2);
    expect(progress.proposalEvents.map((event) => event.id)).toEqual(["e3", "e2"]);
    expect(progress.proposalEventsMore).toBe(true);
  });
});

it("古い種類の改善案のできごとも新しい種類として返し、上限の件数に数える", () => {
  improvement("i");
  opened.sqlite
    .prepare(
      "INSERT INTO improvement_events (id, improvement_id, at, kind, path, detail, count, failures) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)",
    )
    .run("e1", "i", 1, "item_adopted", null, null);
  opened.sqlite
    .prepare(
      "INSERT INTO improvement_events (id, improvement_id, at, kind, path, detail, count, failures) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)",
    )
    .run("e2", "i", 2, "item_unadopted", null, null);
  opened.sqlite
    .prepare(
      "INSERT INTO improvement_events (id, improvement_id, at, kind, path, detail, count, failures) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)",
    )
    .run("e3", "i", 3, "item_rejected", "a.md", "理由");
  const limited = readImprovementProgress(opened, 2);
  expect(limited.proposalEvents.map((event) => [event.id, event.event])).toEqual([
    ["e3", { kind: "rejected", reason: "理由" }],
    ["e2", { kind: "unadopted" }],
  ]);
  expect(limited.proposalEventsMore).toBe(true);
  const all = readImprovementProgress(opened, 3);
  expect(all.proposalEvents.map((event) => [event.id, event.event.kind])).toEqual([
    ["e3", "rejected"],
    ["e2", "unadopted"],
    ["e1", "adopted"],
  ]);
  expect(all.proposalEventsMore).toBe(false);
});
