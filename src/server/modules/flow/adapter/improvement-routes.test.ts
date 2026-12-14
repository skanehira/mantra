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
  improvements,
  lessonCandidates,
  lessons,
  projects,
  settings,
} from "../../../../shared/db/schema";
import { FakeGit } from "../../../../test/fake-git";
import { createImprovementReader } from "./improvement-read-repository";

let home: string;
let database: OpenedDatabase;
let git: FakeGit;
const forward = vi.fn(async () => Response.json({ state: "applying" }, { status: 202 }));
beforeEach(() => {
  home = createTempHome();
  database = openMigratedDatabase(home);
  git = new FakeGit();
  forward.mockClear();
});
afterEach(() => {
  database.close();
  removeTempHome(home);
});
function app() {
  const port = git.serverDesignPort();
  const diff: Parameters<typeof createImprovementReader>[1] = (cwd, base, head) =>
    port.diff(cwd, base, head);
  return createApp({
    build: "test",
    improvements: {
      read: createImprovementReader(() => database, diff),
      runner: () => ({ forward }),
    },
  });
}
async function request(path: string, init?: RequestInit) {
  const response = await app().request("/api" + path, init, incomingWith("127.0.0.1", 5000));
  return { status: response.status, body: await response.json() };
}

const row = {
  lessonId: "L",
  revertsId: null,
  kind: "add",
  target: "project",
  projectId: "p",
  repositoryPath: "",
  defaultBranch: "main",
  branch: "sukuna/improve-x",
  baseCommit: "",
  headCommit: "",
  title: "題",
  body: "本文",
  loosensVerification: false,
  justification: null,
  appliedCommit: null,
  appliedAt: null,
  strength: null,
  rejectReason: null,
  revisionNote: null,
  replacedBy: null,
  error: null,
  watchResult: null,
  updatedAt: 1,
} as const;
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
  for (const conversationId of ["A", "A", "B"])
    db.insert(lessonCandidates)
      .values({
        id: `${conversationId}-${Math.random()}`,
        conversationId,
        projectId: "p",
        conversationStartedAt: 1,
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
const item = (id: string, state: string, createdAt: number, extra = {}) => ({
  id,
  kind: "add",
  target: "project",
  project: { id: "p", name: "在庫" },
  title: "題",
  lessonStatement: "範囲を確かめる",
  evidenceCount: 2,
  loosensVerification: false,
  state,
  error: null,
  revertError: null,
  regenerating: false,
  createdAt,
  ...extra,
});

it("既定の一覧は、レビュー待ちと反映の失敗を先に作った時刻の新しい順で並べ、戻す案を作れなかった反映済みも含める", async () => {
  seed();
  const revertError = { judgedAt: 1, worsened: [], revertError: "当てられない", note: null };
  const values = [
    ["open-old", "open", 10, {}],
    ["applying", "applying", 40, {}],
    ["failed", "failed", 20, { error: "反映できませんでした: 衝突" }],
    ["applied", "applied", 50, {}],
    ["watched", "applied", 30, { watchResult: revertError }],
    ["rejected", "rejected", 60, {}],
  ] as const;
  for (const [id, state, createdAt, extra] of values)
    database.db
      .insert(improvements)
      .values({ ...row, id, state, createdAt, ...extra })
      .run();
  expect(await request("/improvements")).toEqual({
    status: 200,
    body: {
      improvements: [
        item("failed", "failed", 20, { error: "反映できませんでした: 衝突" }),
        item("open-old", "open", 10),
        item("applying", "applying", 40),
        item("watched", "applied", 30, { revertError: "当てられない" }),
      ],
    },
  });
  expect(
    (await request("/improvements?state=applied")).body.improvements.map(
      (i: { id: string }) => i.id,
    ),
  ).toEqual(["applied", "watched"]);
  expect(await request("/improvements?state=foo")).toEqual({
    status: 400,
    body: { error: { code: "invalid_input", message: "改善案の状態を確認してください。" } },
  });
});

it("改善案の詳細は、教訓と手元の clone の差分、戻す元を返し、反映済みは反映したコミットの差分を返す", async () => {
  seed();
  const base = git.init(home, { files: { "a.md": "一\n" } });
  const head = git.commitObject(base, "改善", { "a.md": "一\n二\n" });
  const applied = git.commitObject(head, "反映", { "b.md": "三\n" });
  const values = { ...row, repositoryPath: home, baseCommit: base, headCommit: head };
  database.db
    .insert(improvements)
    .values({ ...values, id: "i", state: "open", createdAt: 1 })
    .run();
  database.db
    .insert(improvements)
    .values({
      ...values,
      id: "r",
      kind: "revert",
      revertsId: "i",
      state: "applied",
      appliedCommit: applied,
      createdAt: 2,
    })
    .run();
  const detail = (await request("/improvements/i")).body;
  expect([detail.repository, detail.headCommit, detail.lesson.id, detail.files]).toEqual([
    "在庫",
    head,
    "L",
    [
      {
        path: "a.md",
        status: "modified",
        binary: false,
        hunks: [
          {
            oldStart: 1,
            oldLines: 1,
            newStart: 1,
            newLines: 2,
            lines: [
              { kind: "ctx", oldNo: 1, newNo: 1, text: "一" },
              { kind: "add", oldNo: null, newNo: 2, text: "二" },
            ],
          },
        ],
      },
    ],
  ]);
  const revert = (await request("/improvements/r")).body;
  expect([revert.reverts, revert.files.map((file: { path: string }) => file.path)]).toEqual([
    { id: "i", title: "題" },
    ["b.md"],
  ]);
  expect(await request("/improvements/none")).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "改善案が見つかりません。" } },
  });
});

it.each([
  ["harness", "owner/harness"],
  ["personal", "~/dotfiles"],
] as const)(
  "%s の改善案の詳細は、設定のリポジトリの書き方 %s を出す",
  async (target, repository) => {
    seed();
    database.db
      .insert(settings)
      .values([
        { key: "harness_repository", value: "owner/harness" },
        { key: "personal_repository", value: "~/dotfiles" },
      ])
      .run();
    database.db
      .insert(improvements)
      .values({ ...row, id: "h", target, projectId: null, state: "open", createdAt: 1 })
      .run();
    expect((await request("/improvements/h")).body.repository).toBe(repository);
  },
);

it("反映の要求は、改善案と本文をそのままランナーの口へ渡し、ランナーの応答を返す", async () => {
  expect(
    await request("/improvements/a%2Fb/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ headCommit: "abc" }),
    }),
  ).toEqual({ status: 202, body: { state: "applying" } });
  expect(forward.mock.calls).toEqual([
    ["POST", "/improvements/a%2Fb/apply", { headCommit: "abc" }],
  ]);
});

it.each([
  ["却下", "/improvements/i/reject", { reason: null }, { state: "rejected" }, 200],
  ["作り直し", "/improvements/i/regenerate", { note: "例を足して" }, {}, 202],
  ["今すぐまとめる", "/improvements/round", undefined, {}, 202],
] as const)(
  "%s の要求は、ランナーの口へ渡し、ランナーの応答をそのまま返す",
  async (_name, path, body, answer, status) => {
    forward.mockResolvedValueOnce(Response.json(answer, { status }));
    expect(
      await request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
    ).toEqual({ status, body: answer });
    expect(forward.mock.calls).toEqual([["POST", path, body]]);
  },
);
