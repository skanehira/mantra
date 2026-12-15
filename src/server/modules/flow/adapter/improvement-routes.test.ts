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
  issues,
  lessonCandidates,
  lessons,
  projects,
  settings,
} from "../../../../shared/db/schema";
import { FakeGit } from "../../../../test/fake-git";
import { createImprovementReader } from "./improvement-read-repository";
import { newIssue } from "../../../../shared/issue/rules";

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
  repository: "在庫",
  defaultBranch: "main",
  headCommit: "",
  lessonStatement: "範囲を確かめる",
  stage: null,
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
  "%s の改善案の一覧と詳細は、設定のリポジトリの書き方 %s を出す",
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
    expect([
      (await request("/improvements/h")).body.repository,
      (await request("/improvements")).body.improvements[0].repository,
    ]).toEqual([repository, repository]);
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
  ["作り直し", "/improvements/i/regenerate", { note: "例を足して" }, {}, 202],
  ["今すぐまとめる", "/improvements/round", undefined, {}, 202],
  [
    "まとめた反映",
    "/improvements/apply",
    { items: [{ id: "i", headCommit: "abc" }] },
    { state: "applying" },
    202,
  ],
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

it("却下の要求は、理由を確かめてからランナーの口へ渡し、ランナーの応答をそのまま返す", async () => {
  seed();
  database.db
    .insert(improvements)
    .values({ ...row, id: "i", kind: "add", state: "open", createdAt: 1 })
    .run();
  const answer = { error: { code: "conflict", message: "作り直しの途中です。" } };
  forward.mockResolvedValueOnce(Response.json(answer, { status: 409 }));
  expect(
    await request("/improvements/i/reject", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "置き場所が違う" }),
    }),
  ).toEqual({ status: 409, body: answer });
  expect(forward.mock.calls).toEqual([
    ["POST", "/improvements/i/reject", { reason: "置き場所が違う" }],
  ]);
});

it.each([
  ["add", { reason: "置き場所が違う" }, 200, { reason: "置き場所が違う" }],
  ["add", { reason: null }, 400, null],
  ["add", { reason: "あ".repeat(501) }, 400, null],
  ["revert", { reason: null }, 200, { reason: null }],
  ["criteria", { reason: "  " }, 200, { reason: null }],
] as const)(
  "%s の改善案の却下の理由 %j は、ステータス %i で、ランナーの口へ %j を渡す",
  async (kind, body, status, forwarded) => {
    seed();
    database.db
      .insert(improvements)
      .values({ ...row, id: "i", kind, state: "open", createdAt: 1 })
      .run();
    if (forwarded)
      forward.mockResolvedValueOnce(Response.json({ state: "rejected" }, { status: 200 }));
    const response = await request("/improvements/i/reject", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect([response.status, forward.mock.calls]).toEqual([
      status,
      forwarded ? [["POST", "/improvements/i/reject", forwarded]] : [],
    ]);
  },
);

it("無い改善案の却下は、理由を確かめる前に 404 を返す", async () => {
  expect(
    await request("/improvements/none/reject", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: null }),
    }),
  ).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "改善案が見つかりません。" } },
  });
});

it("基準を直す案の詳細は、教訓を null にし、使った判断の記録を新しい順に返し、件数と sukuna のプロジェクトを出す", async () => {
  seed();
  database.db
    .insert(projects)
    .values({ workspaceId: "w", id: "s", name: "sukuna", path: `${home}/s`, defaultBranch: "main" })
    .run();
  database.db.insert(settings).values({ key: "sukuna_project", value: "s" }).run();
  const sukuna = {
    ...row,
    lessonId: null,
    target: "sukuna",
    projectId: null,
    repositoryPath: null,
    defaultBranch: null,
    branch: null,
    baseCommit: null,
    headCommit: null,
  } as const;
  database.db
    .insert(improvements)
    .values([
      {
        ...sukuna,
        id: "c",
        kind: "criteria",
        stage: "propose",
        issueKind: "enhancement",
        issueBody: "## いま困っていること",
        state: "open",
        createdAt: 9,
      },
      {
        ...row,
        id: "old",
        state: "rejected",
        rejectedBy: "developer",
        rejectReason: "置き場所が違う",
        criteriaId: "c",
        createdAt: 1,
        updatedAt: 2,
      },
      {
        ...row,
        id: "new",
        state: "superseded",
        revisionNote: "1 か所にまとめる",
        criteriaId: "c",
        createdAt: 1,
        updatedAt: 3,
      },
      {
        ...row,
        id: "excluded",
        state: "rejected",
        rejectedBy: "ai",
        rejectCategory: "rule_exists",
        rejectReason: "同じ規則がもうある",
        criteriaId: "c",
        createdAt: 1,
        updatedAt: 4,
      },
    ])
    .run();
  const { body } = await request("/improvements/c");
  expect([
    body.lesson,
    body.lessonStatement,
    body.stage,
    body.evidenceCount,
    body.repository,
    body.sukunaProject,
    body.issueDraft,
    body.files,
    body.judgments,
  ]).toEqual([
    null,
    null,
    "propose",
    3,
    "sukuna",
    { id: "s", name: "sukuna" },
    { kind: "enhancement", body: "## いま困っていること" },
    [],
    [
      {
        improvementId: "excluded",
        title: "題",
        kind: "excluded",
        category: "rule_exists",
        note: "同じ規則がもうある",
      },
      {
        improvementId: "new",
        title: "題",
        kind: "regenerated",
        category: null,
        note: "1 か所にまとめる",
      },
      {
        improvementId: "old",
        title: "題",
        kind: "rejected",
        category: null,
        note: "置き場所が違う",
      },
    ],
  ]);
});

it("重複で除外した改善案の詳細は、差分を求めずに、除外の理由と重複の相手を返す", async () => {
  seed();
  database.db
    .insert(improvements)
    .values([
      { ...row, id: "p", state: "open", title: "相手", createdAt: 1 },
      {
        ...row,
        id: "x",
        repositoryPath: null,
        defaultBranch: null,
        branch: null,
        baseCommit: null,
        headCommit: null,
        state: "rejected",
        rejectedBy: "ai",
        rejectCategory: "duplicate",
        rejectReason: "同じ(重複の相手: p)",
        createdAt: 2,
      },
    ])
    .run();
  const { body } = await request("/improvements/x");
  expect([body.files, body.rejectedBy, body.rejectCategory, body.duplicateOf]).toEqual([
    [],
    "ai",
    "duplicate",
    { id: "p", title: "相手" },
  ]);
});

it("反映した issue の下書きの改善案の詳細は、作った issue の ID・プロジェクト・番号を返す", async () => {
  seed();
  database.db
    .insert(issues)
    .values({ ...newIssue("I", "p", 7, 1, false), state: "triage" })
    .run();
  database.db
    .insert(improvements)
    .values({
      ...row,
      id: "d",
      target: "sukuna",
      projectId: null,
      repositoryPath: null,
      defaultBranch: null,
      branch: null,
      baseCommit: null,
      headCommit: null,
      issueKind: "bug",
      issueBody: "本文",
      issueId: "I",
      state: "applied",
      createdAt: 1,
    })
    .run();
  const { body } = await request("/improvements/d");
  expect([body.createdIssue, body.sukunaProject, body.repository]).toEqual([
    { id: "I", projectId: "p", number: 7 },
    null,
    null,
  ]);
});
