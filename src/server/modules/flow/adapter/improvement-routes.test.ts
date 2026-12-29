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
  conversations,
  improvementApplyRuns,
  improvementComments,
  improvementFailureMessages,
  improvementItems,
  improvementLessons,
  improvements,
  lessonCandidates,
  lessonFailures,
  lessons,
  lessonScans,
  projects,
  settings,
} from "../../../../shared/db/schema";
import type { DiffFile } from "../../../../shared/api/improvements";
import type { DiffFileLines } from "../../../../shared/workspace/git-cli";
import { readImprovementProgress } from "./improvement-progress-repository";
import { readUnconsumedConversationCount } from "./improvement-unconsumed-repository";
import { createImprovementReader } from "../../../../shared/improvements/read-repository";

let home: string;
let database: OpenedDatabase;
let diffCalls: { cwd: string; base: string; head: string }[];
let diffResult: DiffFile[] | null;
let fileCalls: { cwd: string; base: string; head: string; path: string }[];
let fileResult: DiffFileLines | null;
const forward = vi.fn(async () => Response.json({ state: "applying" }, { status: 202 }));

beforeEach(() => {
  home = createTempHome();
  database = openMigratedDatabase(home);
  diffCalls = [];
  diffResult = [];
  fileCalls = [];
  fileResult = null;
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
        async (cwd, base, head, path) => {
          fileCalls.push({ cwd, base, head, path });
          return fileResult;
        },
      ),
      progress: () => readImprovementProgress(database),
      unconsumed: () => readUnconsumedConversationCount(database.sqlite),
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
  rejectReason: null,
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

it("既定の一覧は、状態が open と adopted と applying の改善案を新しい順に返し、前回の反映も返す", async () => {
  seed();
  const now = 10;
  database.db
    .insert(improvements)
    .values([
      { ...row(), id: "open-old", state: "open", createdAt: 10 },
      { ...row(), id: "adopted", state: "adopted", createdAt: 35 },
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
    "adopted",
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
    closedAt: null,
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
    rejectReason: detail.rejectReason,
    diffHash: typeof detail.diffHash === "string" && detail.diffHash.length > 0,
    why: detail.why,
    cautions: detail.cautions,
    lessons: detail.lessons.map((lesson: { id: string; improvementKind: string }) => ({
      id: lesson.id,
      improvementKind: lesson.improvementKind,
    })),
    items: detail.items.map((item: Record<string, unknown>) => ({
      id: item.id,
      path: item.path,
      range: item.range,
      conflictResolved: item.conflictResolved,
      replying: item.replying,
      error: item.error,
      comments: item.comments,
      diff: item.diff,
    })),
  }).toEqual({
    id: "i",
    repository: "在庫",
    state: "open",
    rejectReason: null,
    diffHash: true,
    why: expect.stringContaining("範囲を確かめる"),
    cautions: [],
    lessons: [{ id: "L", improvementKind: "add" }],
    items: [
      {
        id: "item1",
        path: "a.md",
        range: { start: 58, end: 59 },
        conflictResolved: false,
        replying: false,
        error: null,
        comments: [
          {
            id: "c1",
            author: "developer",
            body: "質問です",
            quote: null,
            changedDiff: false,
            failed: false,
            createdAt: 2,
          },
        ],
        diff: diffFile("a.md"),
      },
    ],
  });
  expect(await request("/improvements/none")).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "改善案が見つかりません。" } },
  });
});

it("検証を緩める変更の説明は cautions にだけ入れ、変更の背景 (why) には入れない", async () => {
  seed();
  diffResult = [diffFile("a.md")];
  database.db
    .insert(improvements)
    .values({
      ...row(),
      id: "loose",
      loosensVerification: true,
      justification: "この規則は判断を変えていない",
      createdAt: 1,
    })
    .run();
  const detail = (await request("/improvements/loose")).body;
  expect(detail.why).not.toContain("検証を緩める変更");
  expect(detail.cautions).toEqual([
    [
      "検証を緩める変更を含む",
      "レビューの観点か機械の検査を、消すか弱める変更です。差分で消える行を確かめてください。AI が示した根拠: この規則は判断を変えていない",
    ],
  ]);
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

it("差分に無いファイルの変更の単位は一覧に返さない", async () => {
  seed();
  diffResult = [diffFile("a.md")];
  database.db
    .insert(improvements)
    .values({ ...row(), id: "i", createdAt: 1 })
    .run();
  database.db
    .insert(improvementItems)
    .values([
      {
        id: "item1",
        improvementId: "i",
        path: "a.md",
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "item2",
        improvementId: "i",
        path: "b.md",
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    .run();
  const list = (await request("/improvements")).body.improvements as {
    id: string;
    items: { id: string; path: string; diff: DiffFile }[];
  }[];
  expect(
    list.map(({ id, items }) => ({
      id,
      items: items.map((item) => ({ id: item.id, path: item.path, diff: item.diff })),
    })),
  ).toEqual([{ id: "i", items: [{ id: "item1", path: "a.md", diff: diffFile("a.md") }] }]);
});

it("ランナーの口へ渡す操作は、入力を確かめてからランナーへ渡し、応答をそのまま返す", async () => {
  expect(
    await request(
      "/improvements/apply",
      json({ improvements: [{ improvementId: "i", diffHash: "h" }], retryRunId: "r" }),
    ),
  ).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvements/apply", {
    improvements: [{ improvementId: "i", diffHash: "h" }],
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
  expect(await request("/improvements/i%2F1/adopt", json({ adopted: true }))).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvements/i%2F1/adopt", {
    adopted: true,
  });
  expect(await request("/improvements/i/reject", json({ reason: "理由" }))).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvements/i/reject", {
    reason: "理由",
  });
  expect(await request("/improvement-items/i/comments", json({ body: "本文" }))).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvement-items/i/comments", {
    body: "本文",
    quote: null,
  });
  const quote = {
    source: "file",
    path: "a.md",
    start: 3,
    end: 2,
    lines: ["一行目", ""],
  };
  expect(await request("/improvement-items/i/comments", json({ body: "本文", quote }))).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvement-items/i/comments", {
    body: "本文",
    quote,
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
    { improvements: [] },
    "反映する改善案と差分のハッシュを指定してください。",
  ],
  [
    "/improvements/apply",
    { improvements: [{ improvementId: "i" }] },
    "反映する改善案と差分のハッシュを指定してください。",
  ],
  ["/improvements/i/adopt", { adopted: "yes" }, "採用するかどうかを真偽で指定してください。"],
  ["/improvements/i/reject", { reason: "" }, "却下の理由を書いてください。"],
  ["/improvements/i/reject", { reason: "  " }, "却下の理由を書いてください。"],
  [
    "/improvements/i/reject",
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
  expect(await request("/improvements/i/adopt", json({ adopted: true }))).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "AI が返信しています。終わるまで待ってください" } },
  });
});

it("反映の回を閉じる要求は、本文なしでランナーへ中継し、成功・409・404 の応答をそのまま返す", async () => {
  forward.mockResolvedValueOnce(Response.json({ closedAt: 123 }, { status: 200 }));
  expect(await request("/improvements/apply/r%2F1/close", { method: "POST" })).toEqual({
    status: 200,
    body: { closedAt: 123 },
  });
  expect(forward).toHaveBeenLastCalledWith("POST", "/improvements/apply/r%2F1/close", undefined);
  forward.mockResolvedValueOnce(
    Response.json(
      { error: { code: "conflict", message: "反映しています。終わるまで待ってください" } },
      { status: 409 },
    ),
  );
  expect(await request("/improvements/apply/r1/close", { method: "POST" })).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "反映しています。終わるまで待ってください" } },
  });
  forward.mockResolvedValueOnce(
    Response.json(
      { error: { code: "not_found", message: "反映の回が見つかりません。" } },
      { status: 404 },
    ),
  );
  expect(await request("/improvements/apply/missing/close", { method: "POST" })).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "反映の回が見つかりません。" } },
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

function seedItem() {
  seed();
  diffResult = [diffFile("a.md")];
  database.db
    .insert(improvements)
    .values({ ...row(), id: "i", createdAt: 1 })
    .run();
  database.db
    .insert(improvementItems)
    .values({
      id: "item1",
      improvementId: "i",
      path: "a.md",
      replyingSince: null,
      conflictResolved: false,
      error: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
}

it("変更の単位のファイル全体は、行の印と行番号付きで返し、削除したファイルは削除の行で返す", async () => {
  seedItem();
  fileResult = {
    path: "a.md",
    status: "modified",
    binary: false,
    lines: [
      { kind: "ctx", lineNo: 1, text: "見出し" },
      { kind: "del", lineNo: 2, text: "古い" },
      { kind: "add", lineNo: 2, text: "新しい" },
    ],
  };
  const response = await request("/improvement-items/item1/file");
  expect(response).toEqual({
    status: 200,
    body: {
      path: "a.md",
      binary: false,
      tooLarge: false,
      lines: [
        { kind: "ctx", lineNo: 1, text: "見出し" },
        { kind: "del", lineNo: 2, text: "古い" },
        { kind: "add", lineNo: 2, text: "新しい" },
      ],
    },
  });
  expect(fileCalls).toEqual([{ cwd: home, base: "base", head: "head", path: "a.md" }]);
  fileResult = {
    path: "a.md",
    status: "deleted",
    binary: false,
    lines: [{ kind: "del", lineNo: 1, text: "消した" }],
  };
  expect((await request("/improvement-items/item1/file")).body).toEqual({
    path: "a.md",
    binary: false,
    tooLarge: false,
    lines: [{ kind: "del", lineNo: 1, text: "消した" }],
  });
});

it("ファイル全体は 5,000 行ちょうどなら行を返し、5,001 行とバイナリは行を空にして印を立て、404 と 500 を返す", async () => {
  seedItem();
  const lines = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      kind: "ctx" as const,
      lineNo: index + 1,
      text: `行 ${index + 1}`,
    }));
  fileResult = { path: "a.md", status: "modified", binary: false, lines: lines(5000) };
  const exact = await request("/improvement-items/item1/file");
  expect(exact.status).toBe(200);
  expect(exact.body.lines).toHaveLength(5000);
  expect(exact.body.tooLarge).toBe(false);
  fileResult = { path: "a.md", status: "modified", binary: false, lines: lines(5001) };
  expect((await request("/improvement-items/item1/file")).body).toEqual({
    path: "a.md",
    binary: false,
    tooLarge: true,
    lines: [],
  });
  fileResult = { path: "a.md", status: "modified", binary: true, lines: [] };
  expect((await request("/improvement-items/item1/file")).body).toEqual({
    path: "a.md",
    binary: true,
    tooLarge: false,
    lines: [],
  });
  fileResult = null;
  expect(await request("/improvement-items/item1/file")).toEqual({
    status: 500,
    body: { error: { code: "internal", message: "ファイル全体を読み込めませんでした" } },
  });
  expect(await request("/improvement-items/missing/file")).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "変更の単位が見つかりません。" } },
  });
});

it("コメントの引用は 200 行・合計 20,000 文字ちょうどを受け付け、超えるものと形の合わないものを 400 で断る", async () => {
  const lines200 = Array.from({ length: 200 }, () => "あ");
  const chars20000 = ["あ".repeat(20000)];
  const valid = [
    { source: "background", lines: lines200 },
    { source: "background", lines: chars20000 },
    { source: "diff", path: "a.md", start: 3, end: 1, lines: ["a", ""] },
    { source: "file", path: "a.md", start: 1, end: 1, lines: ["a"] },
  ];
  for (const quote of valid) {
    expect(await request("/improvement-items/i/comments", json({ body: "本文", quote }))).toEqual({
      status: 202,
      body: { state: "applying" },
    });
  }
  const invalid: [unknown, string][] = [
    [
      { source: "background", lines: Array.from({ length: 201 }, () => "あ") },
      "引用は 200 行、20,000 文字までにしてください",
    ],
    [
      { source: "background", lines: ["あ".repeat(20001)] },
      "引用は 200 行、20,000 文字までにしてください",
    ],
    [{ source: "other", lines: ["a"] }, "引用の形を確認してください。"],
    [{ source: "background", path: "a.md", lines: ["a"] }, "引用の形を確認してください。"],
    [{ source: "diff", lines: ["a"] }, "引用の形を確認してください。"],
    [
      { source: "diff", path: "a.md", start: 0, end: 1, lines: ["a"] },
      "引用の形を確認してください。",
    ],
    [{ source: "background", lines: [] }, "引用の形を確認してください。"],
    [{ source: "background", lines: [1] }, "引用の形を確認してください。"],
  ];
  for (const [quote, message] of invalid) {
    forward.mockClear();
    expect(await request("/improvement-items/i/comments", json({ body: "本文", quote }))).toEqual({
      status: 400,
      body: { error: { code: "invalid_input", message } },
    });
    expect(forward).not.toHaveBeenCalled();
  }
});

it("保存したコメントの引用を改善案の詳細に返す", async () => {
  seedItem();
  const quote = { source: "background" as const, lines: ["背景の行"] };
  database.db
    .insert(improvementComments)
    .values({
      id: "c1",
      itemId: "item1",
      author: "developer",
      body: "質問です",
      quote,
      changedDiff: false,
      failed: false,
      createdAt: 2,
    })
    .run();
  const detail = (await request("/improvements/i")).body;
  expect(detail.items[0].comments).toEqual([
    {
      id: "c1",
      author: "developer",
      body: "質問です",
      quote,
      changedDiff: false,
      failed: false,
      createdAt: 2,
    },
  ]);
});

it("まだ消費していない会話は、閉じていて消費済みになっていない会話とスレッドを 1 件ずつ数え、見送りにした会話と解除したプロジェクトの会話も数え、閉じていない会話と消費済みの会話は数えない", async () => {
  const { db } = database;
  db.insert(projects)
    .values([
      { workspaceId: "w", id: "p", name: "在庫", path: home, defaultBranch: "main" },
      {
        id: "removed",
        name: "解除済み",
        path: `${home}-removed`,
        defaultBranch: "main",
        removedAt: 5,
      },
    ])
    .run();
  const base = { projectId: "p", cwd: home };
  const removedBase = { projectId: "removed", cwd: home };
  const ended = { stage: "done", stageChangedAt: 1, stageManual: true } as const;
  db.insert(conversations)
    .values([
      { ...base, ...ended, id: "not-extracted", kind: "chat", lastSeq: 2 },
      { ...base, ...ended, id: "unconsumed-lesson", kind: "chat", lastSeq: 2 },
      { ...base, ...ended, id: "consumed", kind: "chat", lastSeq: 2 },
      { ...base, id: "open", kind: "chat", closedAt: null, lastSeq: 2 },
      { ...base, ...ended, id: "parent", kind: "chat", lastSeq: 0 },
      {
        ...base,
        id: "thread",
        kind: "thread",
        parentConversationId: "parent",
        closedAt: null,
        lastSeq: 1,
      },
      { ...base, ...ended, id: "gave-up", kind: "chat", lastSeq: 2 },
      { ...removedBase, ...ended, id: "removed-unconsumed", kind: "chat", lastSeq: 2 },
      { ...removedBase, ...ended, id: "removed-consumed", kind: "chat", lastSeq: 2 },
    ])
    .run();
  db.insert(lessonFailures)
    .values({
      conversationId: "gave-up",
      failures: 3,
      gaveUpAt: 5,
      lastKind: "execution",
      lastDetail: "失敗",
      lastAttempts: 1,
      lastDurationMs: 1,
      lastSeq: 2,
      lastFailedAt: 5,
    })
    .run();
  db.insert(lessonScans)
    .values([
      { conversationId: "unconsumed-lesson", throughSeq: 2, scannedAt: 1 },
      { conversationId: "consumed", throughSeq: 2, scannedAt: 1 },
      { conversationId: "open", throughSeq: 2, scannedAt: 1 },
      { conversationId: "removed-unconsumed", throughSeq: 2, scannedAt: 1 },
      { conversationId: "removed-consumed", throughSeq: 2, scannedAt: 1 },
    ])
    .run();
  const lessonFields = {
    projectId: "p",
    kind: "scope" as const,
    appliesWhen: "着手するとき",
    ruleStatus: "absent" as const,
    direction: "short" as const,
    firstFailedStage: "design" as const,
    target: "project" as const,
    createdAt: 1,
    updatedAt: 1,
  };
  db.insert(lessons)
    .values([
      { ...lessonFields, id: "L-ready", statement: "未反映の教訓" },
      { ...lessonFields, id: "L-applied", statement: "反映済みの教訓", appliedAt: 5 },
    ])
    .run();
  const candidateFields = {
    projectId: "p",
    conversationStartedAt: 1,
    conversationTitle: "会話",
    seqFrom: 1,
    seqTo: 2,
    occurredAt: 2,
    kind: "scope" as const,
    appliesWhen: "着手するとき",
    ruleStatus: "absent" as const,
    direction: "short" as const,
    firstFailedStage: "design" as const,
    target: "project" as const,
    urgency: "normal" as const,
    note: "根拠",
    createdAt: 2,
  };
  db.insert(lessonCandidates)
    .values([
      {
        ...candidateFields,
        id: "c-unconsumed",
        conversationId: "unconsumed-lesson",
        statement: "未反映の教訓",
        flagged: true,
        lessonId: "L-ready",
      },
      {
        ...candidateFields,
        id: "c-consumed",
        conversationId: "consumed",
        statement: "反映済みの教訓",
        flagged: false,
        lessonId: "L-applied",
      },
      {
        ...candidateFields,
        projectId: "removed",
        id: "c-removed-unconsumed",
        conversationId: "removed-unconsumed",
        statement: "解除したプロジェクトの未反映の教訓",
        flagged: false,
        lessonId: "L-ready",
      },
      {
        ...candidateFields,
        projectId: "removed",
        id: "c-removed-consumed",
        conversationId: "removed-consumed",
        statement: "解除したプロジェクトの反映済みの教訓",
        flagged: false,
        lessonId: "L-applied",
      },
    ])
    .run();
  expect(await request("/improvements/unconsumed-conversations")).toEqual({
    status: 200,
    body: { count: 5 },
  });
});
