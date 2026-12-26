import { basename } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createApp } from "../../../app";
import { incomingWith } from "../../identity/test-support";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import {
  improvementApplyRuns,
  improvementComments,
  improvementFailureMessages,
  improvementItems,
  improvementLessons,
  improvements,
  lessonCandidates,
  lessons,
  projects,
  settings,
} from "../../../../shared/db/schema";
import type { DiffFile } from "../../../../shared/api/improvements";
import { readImprovementProgress } from "./improvement-progress-repository";
import { createImprovementReader } from "./improvement-read-repository";

let home: string;
let database: OpenedDatabase;
let diffCalls: { cwd: string; base: string; head: string }[];
let diffResult: DiffFile[] | null;
const forward = vi.fn(async () => Response.json({ state: "applying" }, { status: 202 }));

beforeEach(() => {
  home = createTempHome();
  database = openMigratedDatabase(home);
  diffCalls = [];
  diffResult = [];
  forward.mockClear();
});
afterEach(() => {
  database.close();
  removeTempHome(home);
});

function app() {
  return createApp({
    build: "test",
    improvements: {
      read: createImprovementReader(
        () => database,
        async (cwd, base, head) => {
          diffCalls.push({ cwd, base, head });
          return diffResult;
        },
      ),
      progress: () => readImprovementProgress(database),
      runner: () => ({ forward }),
    },
  });
}
async function request(path: string, init?: RequestInit) {
  const response = await app().request("/api" + path, init, incomingWith("127.0.0.1", 5000));
  return { status: response.status, body: await response.json() };
}
const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const row = () => ({
  source: "lessons" as const,
  target: "project" as const,
  projectId: "p",
  repositoryPath: home,
  defaultBranch: "main",
  branch: "mantra/improve-x",
  baseCommit: "base",
  headCommit: "head",
  title: "題",
  body: "本文",
  loosensVerification: false,
  justification: null,
  judgments: null,
  state: "open" as const,
  appliedCommit: null,
  appliedAt: null,
  createdAt: 1,
  updatedAt: 1,
});
const diffFile = (path: string): DiffFile => ({
  path,
  status: "modified",
  binary: false,
  hunks: [
    {
      oldStart: 58,
      oldLines: 1,
      newStart: 58,
      newLines: 2,
      lines: [
        { kind: "del", oldNo: 58, newNo: null, text: "古い" },
        { kind: "add", oldNo: null, newNo: 58, text: "新 1" },
        { kind: "add", oldNo: null, newNo: 59, text: "新 2" },
      ],
    },
  ],
});

function seed() {
  const { db } = database;
  db.insert(projects)
    .values({ workspaceId: "w", id: "p", name: "在庫", path: home, defaultBranch: "main" })
    .run();
  db.insert(lessons)
    .values({
      id: "L",
      projectId: "p",
      kind: "scope",
      statement: "範囲を確かめる",
      appliesWhen: "着手するとき",
      ruleStatus: "absent",
      direction: "short",
      firstFailedStage: "design",
      target: "project",
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  for (const conversationId of ["A", "B"])
    db.insert(lessonCandidates)
      .values({
        id: `c-${conversationId}`,
        conversationId,
        projectId: "p",
        conversationStartedAt: 1,
        conversationTitle: `${conversationId} の会話`,
        seqFrom: 1,
        seqTo: 2,
        occurredAt: 2,
        kind: "scope",
        statement: "範囲を確かめる",
        appliesWhen: "着手するとき",
        ruleStatus: "absent",
        direction: "short",
        firstFailedStage: "design",
        target: "project",
        flagged: false,
        urgency: "normal",
        note: "範囲がずれた",
        lessonId: "L",
        createdAt: 2,
      })
      .run();
}

it("既定の一覧は、状態が open と applying の改善案を新しい順に返し、前回の反映も返す", async () => {
  seed();
  const now = 10;
  database.db
    .insert(improvements)
    .values([
      { ...row(), id: "open-old", state: "open", createdAt: 10 },
      { ...row(), id: "applying", state: "applying", createdAt: 40 },
      { ...row(), id: "applied", state: "applied", createdAt: 50 },
      { ...row(), id: "rejected", state: "rejected", createdAt: 60 },
      { ...row(), id: "open-new", state: "open", createdAt: 30 },
    ])
    .run();
  database.db
    .insert(improvementApplyRuns)
    .values({
      id: "r1",
      threadId: "r1",
      state: "failed",
      itemIds: ["i1"],
      failures: [
        {
          repository: "在庫",
          path: "a.md",
          range: { start: 1, end: 2 },
          itemId: "i1",
          reason: "push を拒まれました",
        },
      ],
      appliedCount: 0,
      createdAt: 20,
      finishedAt: 21,
    })
    .run();
  database.db
    .insert(improvementFailureMessages)
    .values({
      id: "m1",
      threadId: "r1",
      author: "developer",
      body: "直して",
      changedDiff: false,
      failed: false,
      createdAt: 22,
    })
    .run();
  const response = await request("/improvements");
  expect(response.status).toBe(200);
  expect((response.body.improvements as { id: string }[]).map((item) => item.id)).toEqual([
    "applying",
    "open-new",
    "open-old",
  ]);
  expect(response.body.lastApply).toEqual({
    id: "r1",
    state: "failed",
    appliedCount: 0,
    failures: [
      {
        repository: "在庫",
        path: "a.md",
        range: { start: 1, end: 2 },
        itemId: "i1",
        reason: "push を拒まれました",
      },
    ],
    messages: [
      {
        id: "m1",
        author: "developer",
        body: "直して",
        changedDiff: false,
        failed: false,
        createdAt: 22,
      },
    ],
    replying: false,
    createdAt: 20,
    finishedAt: 21,
  });
  expect(
    ((await request("/improvements?state=applied")).body.improvements as { id: string }[]).map(
      (item) => item.id,
    ),
  ).toEqual(["applied"]);
  expect(await request("/improvements?state=foo")).toEqual({
    status: 400,
    body: { error: { code: "invalid_input", message: "改善案の状態を確認してください。" } },
  });
  void now;
});

it("改善案の詳細は、教訓・変更の単位・差分・行範囲・変更背景・コメントを返す", async () => {
  seed();
  diffResult = [diffFile("a.md")];
  database.db
    .insert(improvements)
    .values({ ...row(), id: "i", createdAt: 1 })
    .run();
  database.db.insert(improvementLessons).values({ improvementId: "i", lessonId: "L" }).run();
  database.db
    .insert(improvementItems)
    .values({
      id: "item1",
      improvementId: "i",
      path: "a.md",
      state: "open",
      rejectReason: null,
      replyingSince: null,
      conflictResolved: false,
      error: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  database.db
    .insert(improvementComments)
    .values({
      id: "c1",
      itemId: "item1",
      author: "developer",
      body: "質問です",
      changedDiff: false,
      failed: false,
      createdAt: 2,
    })
    .run();
  const detail = (await request("/improvements/i")).body;
  expect(diffCalls).toEqual([{ cwd: home, base: "base", head: "head" }]);
  expect({
    id: detail.id,
    repository: detail.repository,
    state: detail.state,
    lessons: detail.lessons.map((lesson: { id: string; improvementKind: string }) => ({
      id: lesson.id,
      improvementKind: lesson.improvementKind,
    })),
    items: detail.items.map((item: Record<string, unknown>) => ({
      id: item.id,
      path: item.path,
      state: item.state,
      range: item.range,
      comments: item.comments,
      why: item.why,
      cautions: item.cautions,
      diff: item.diff,
    })),
  }).toEqual({
    id: "i",
    repository: "在庫",
    state: "open",
    lessons: [{ id: "L", improvementKind: "add" }],
    items: [
      {
        id: "item1",
        path: "a.md",
        state: "open",
        range: { start: 58, end: 59 },
        comments: [
          {
            id: "c1",
            author: "developer",
            body: "質問です",
            changedDiff: false,
            failed: false,
            createdAt: 2,
          },
        ],
        why: expect.stringContaining("範囲を確かめる"),
        cautions: [],
        diff: diffFile("a.md"),
      },
    ],
  });
  expect(await request("/improvements/none")).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "改善案が見つかりません。" } },
  });
});

it("進捗の取得は /improvements/:id より先に当たり、回も動きも無ければ空で返す", async () => {
  expect(await request("/improvements/progress")).toEqual({
    status: 200,
    body: { round: null, proposalEvents: [], proposalEventsMore: false },
  });
});

it("ハーネスの改善案は、アプリのリポジトリのディレクトリの名前をリポジトリとして返す", async () => {
  seed();
  database.db
    .insert(improvements)
    .values({ ...row(), id: "h", target: "harness", projectId: null, createdAt: 1 })
    .run();
  expect((await request("/improvements/h")).body.repository).toBe(basename(home));
});

it("個人の指示の改善案は、設定のリポジトリの書き方をリポジトリとして返す", async () => {
  seed();
  database.db.insert(settings).values({ key: "personal_repository", value: "~/dotfiles" }).run();
  database.db
    .insert(improvements)
    .values({ ...row(), id: "h", target: "personal", projectId: null, createdAt: 1 })
    .run();
  expect((await request("/improvements/h")).body.repository).toBe("~/dotfiles");
});

it("反映済みの改善案は、反映したコミットの親との差分を変更の単位に入れる", async () => {
  seed();
  diffResult = [diffFile("b.md")];
  database.db
    .insert(improvements)
    .values({ ...row(), id: "done", state: "applied", appliedCommit: "applied", createdAt: 1 })
    .run();
  database.db
    .insert(improvementItems)
    .values({
      id: "item1",
      improvementId: "done",
      path: "b.md",
      state: "applied",
      rejectReason: null,
      replyingSince: null,
      conflictResolved: false,
      error: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  const detail = (await request("/improvements/done")).body;
  expect(diffCalls).toEqual([{ cwd: home, base: "applied^", head: "applied" }]);
  expect(detail.appliedCommit).toBe("applied");
  expect(detail.items[0].diff.path).toBe("b.md");
});

it("ランナーの口へ渡す操作は、入力を確かめてからランナーへ渡し、応答をそのまま返す", async () => {
  expect(
    await request(
      "/improvements/apply",
      json({ items: [{ itemId: "i", headCommit: "h" }], retryRunId: "r" }),
    ),
  ).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvements/apply", {
    items: [{ itemId: "i", headCommit: "h" }],
    retryRunId: "r",
  });
  expect(await request("/improvements/round", json({}))).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvements/round", undefined);
  expect(await request("/improvements/round", { method: "POST" })).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvements/round", undefined);
  expect(await request("/improvements/round", json({ pickLimit: 3 }))).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvements/round", { pickLimit: 3 });
  expect(await request("/improvements/round/retry", { method: "POST" })).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvements/round/retry", undefined);
  expect(await request("/improvements/round/retry", json({}))).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvements/round/retry", undefined);
  expect(await request("/improvement-items/i%2F1/adopt", json({ adopted: true }))).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvement-items/i%2F1/adopt", {
    adopted: true,
  });
  expect(await request("/improvement-items/i/reject", json({ reason: "理由" }))).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvement-items/i/reject", {
    reason: "理由",
  });
  expect(await request("/improvement-items/i/comments", json({ body: "本文" }))).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvement-items/i/comments", {
    body: "本文",
  });
  expect(await request("/improvements/apply/r%2F1/messages", json({ body: "直して" }))).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvements/apply/r%2F1/messages", {
    body: "直して",
  });
});

it.each([
  [
    "/improvements/apply",
    { items: [] },
    "反映する変更の単位と改善案の commit を指定してください。",
  ],
  [
    "/improvements/apply",
    { items: [{ itemId: "i" }] },
    "反映する変更の単位と改善案の commit を指定してください。",
  ],
  ["/improvement-items/i/adopt", { adopted: "yes" }, "採用するかどうかを真偽で指定してください。"],
  ["/improvement-items/i/reject", { reason: "" }, "却下の理由を書いてください。"],
  ["/improvement-items/i/reject", { reason: "  " }, "却下の理由を書いてください。"],
  [
    "/improvement-items/i/reject",
    { reason: "あ".repeat(501) },
    "却下の理由は 500 文字までにしてください。",
  ],
  ["/improvement-items/i/comments", { body: "" }, "コメントを書いてください。"],
  [
    "/improvement-items/i/comments",
    { body: "あ".repeat(2001) },
    "コメントは 2,000 文字までにしてください。",
  ],
  ["/improvements/apply/r/messages", { body: "" }, "メッセージを書いてください。"],
  ["/improvements/round", { pickLimit: 0 }, "拾う会話の件数は 1 以上の整数で指定してください"],
  ["/improvements/round", { pickLimit: 1.5 }, "拾う会話の件数は 1 以上の整数で指定してください"],
  ["/improvements/round", { pickLimit: "3" }, "拾う会話の件数は 1 以上の整数で指定してください"],
  [
    "/improvements/round",
    { pickLimit: 2, extra: true },
    "拾う会話の件数は 1 以上の整数で指定してください",
  ],
  [
    "/improvements/round/retry",
    { extra: true },
    "やり直しの回の要求は本文を空にするか `{}` にしてください",
  ],
  ["/improvements/round/retry", [], "やり直しの回の要求は本文を空にするか `{}` にしてください"],
] as const)("%s の入力 %j は 400 で断り、ランナーへ渡さない", async (path, body, message) => {
  expect(await request(path, json(body))).toEqual({
    status: 400,
    body: { error: { code: "invalid_input", message } },
  });
  expect(forward).not.toHaveBeenCalled();
});

it("ランナーの 409 と 404 は、そのまま画面に返す", async () => {
  forward.mockResolvedValueOnce(
    Response.json(
      { error: { code: "conflict", message: "AI が返信しています。終わるまで待ってください" } },
      { status: 409 },
    ),
  );
  expect(await request("/improvement-items/i/adopt", json({ adopted: true }))).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "AI が返信しています。終わるまで待ってください" } },
  });
});

it("失敗を AI と直す会話のスレッドが返信中なら、最新の反映の回の lastApply.replying を真にする", async () => {
  seed();
  database.db
    .insert(improvementApplyRuns)
    .values([
      {
        id: "r1",
        threadId: "r1",
        state: "failed",
        itemIds: [],
        failures: [],
        appliedCount: 0,
        replyingSince: 23,
        createdAt: 20,
        finishedAt: 21,
      },
      {
        id: "r2",
        threadId: "r1",
        state: "failed",
        itemIds: [],
        failures: [],
        appliedCount: 0,
        replyingSince: null,
        createdAt: 30,
        finishedAt: 31,
      },
    ])
    .run();
  const response = await request("/improvements");
  expect(response.body.lastApply).toMatchObject({ id: "r2", replying: true });
});
