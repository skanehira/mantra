import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { createApp } from "../../../app";
import { incomingWith } from "../../identity/test-support";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  type OpenedDatabase,
} from "../../../../shared/db/test-helpers";
import { eq } from "drizzle-orm";
import {
  improvements,
  issues,
  lessonCandidates,
  lessons,
  projects,
} from "../../../../shared/db/schema";
import { newIssue } from "../../../../shared/issue/rules";
import { createLessonReader } from "./lesson-read-repository";

let home: string;
let database: OpenedDatabase;
beforeEach(() => {
  home = createTempHome();
  database = openMigratedDatabase(home);
});
afterEach(() => {
  database.close();
  removeTempHome(home);
});
async function get(query = "") {
  const app = createApp({ build: "test", lessons: createLessonReader(() => database) });
  const response = await app.request(
    "/api/lessons" + query,
    undefined,
    incomingWith("127.0.0.1", 5000),
  );
  return { status: response.status, body: await response.json() };
}

it.each([
  [
    "?status=ready,unknown",
    400,
    { code: "invalid_input", message: "教訓の状態または反映先を確認してください。" },
  ],
  [
    "?target=foo",
    400,
    { code: "invalid_input", message: "教訓の状態または反映先を確認してください。" },
  ],
  [
    "?project=unknown",
    404,
    { code: "not_found", message: "プロジェクトが見つかりません。指定を確認してください。" },
  ],
] as const)("教訓の絞り込み %s を拒む", async (query, status, error) => {
  expect(await get(query)).toEqual({ status, body: { error } });
});

function seedLessons() {
  const { db } = database;
  const project = { id: "p", name: "在庫" };
  db.insert(projects)
    .values({ workspaceId: "w", ...project, path: home, defaultBranch: "main", removedAt: 1 })
    .run();
  const fields = {
    statement: "範囲を確認する",
    appliesWhen: "着手時",
    kind: "scope",
    ruleStatus: "absent",
    direction: "short",
    firstFailedStage: "design",
    target: "project",
  } as const;
  const common = { strength: "none", appliedAt: null, dismissedAt: null } as const;
  const row = { ...fields, createdAt: 1, updatedAt: 2 };
  db.insert(lessons)
    .values([
      { ...row, id: "a", projectId: "p" },
      { ...row, id: "b", target: "harness" },
    ])
    .run();
  const ev = {
    id: "old",
    conversationTitle: "過去の会話",
    conversationId: "c",
    occurredAt: 1,
    seqFrom: 1,
    seqTo: 2,
    note: "範囲を誤った",
    agent: null,
    harness: null,
    flagged: false,
  };
  const latest = {
    ...ev,
    id: "new",
    conversationId: "d",
    occurredAt: 3,
    harness: { name: "h", version: null, commit: "v" },
    agent: { provider: "codex", model: "M", effort: "high" },
  } as const;
  const middle = { ...ev, id: "middle", occurredAt: 2 };
  const saved = {
    ...fields,
    projectId: "p",
    conversationStartedAt: 0,
    createdAt: 5,
    urgency: "normal",
  } as const;
  db.insert(lessonCandidates)
    .values([
      { ...saved, ...latest, lessonId: "a" },
      { ...saved, ...middle, lessonId: "b" },
      { ...saved, ...ev, lessonId: "a" },
    ])
    .run();
  const a = { ...fields, ...common, id: "a", project, status: "ready", evidence: [ev, latest] };
  const b = {
    ...fields,
    ...common,
    id: "b",
    project: null,
    target: "harness",
    status: "collecting",
    evidence: [middle],
  };
  return { a, b };
}

it("教訓は最新の根拠順、根拠は古い順に並べ、削除済み会話の写しも含めて状態・反映先・プロジェクトで絞れる", async () => {
  const { a, b } = seedLessons();
  const { sqlite } = database;
  expect(await get()).toEqual({ status: 200, body: { lessons: [a, b] } });
  expect(await get("?status=applied,ready")).toEqual({ status: 200, body: { lessons: [a] } });
  expect(await get("?project=p")).toEqual({ status: 200, body: { lessons: [a] } });
  expect(await get("?target=harness")).toEqual({ status: 200, body: { lessons: [b] } });
  sqlite.exec(
    `INSERT INTO improvements (id,lesson_id,kind,target,repository_path,default_branch,branch,base_commit,head_commit,title,body,loosens_verification,state,created_at,updated_at)
     VALUES ('ib','b','add','harness','/r','main','x','1','2','t','b',0,'open',1,1),('ia','a','add','project','/r','main','x','1','2','t','b',0,'rejected',1,1)`,
  );
  expect(await get("?status=proposed")).toEqual({
    status: 200,
    body: { lessons: [{ ...b, status: "proposed" }] },
  });
});

it("issue の下書きの改善案で作った issue のプロジェクトの登録を解除していたら、教訓を却下済みにし、改善案の反映の時刻を却下の時刻にする", async () => {
  const { b } = seedLessons();
  const { db } = database;
  db.insert(projects)
    .values({ workspaceId: "w", id: "q", name: "sukuna", path: `${home}/q`, defaultBranch: "main" })
    .run();
  db.insert(issues)
    .values(newIssue("I", "q", 7, 1, false))
    .run();
  db.insert(improvements)
    .values({
      id: "d",
      lessonId: "b",
      kind: "add",
      target: "sukuna",
      title: "t",
      body: "b",
      loosensVerification: false,
      state: "applied",
      appliedAt: 7,
      issueId: "I",
      createdAt: 1,
      updatedAt: 7,
    })
    .run();
  expect(await get("?target=harness")).toEqual({
    status: 200,
    body: { lessons: [{ ...b, status: "proposed" }] },
  });
  db.update(projects).set({ removedAt: 8 }).where(eq(projects.id, "q")).run();
  expect(await get("?target=harness")).toEqual({
    status: 200,
    body: { lessons: [{ ...b, status: "dismissed", dismissedAt: 7 }] },
  });
});

it("保存済みの根拠に空の仮題が残っていたら、その題名だけ null で返す", async () => {
  const { a } = seedLessons();
  database.sqlite.exec("UPDATE lesson_candidates SET conversation_title='' WHERE id='old'");
  const [old, latest] = a.evidence;
  expect(await get("?project=p")).toEqual({
    status: 200,
    body: { lessons: [{ ...a, evidence: [{ ...old, conversationTitle: null }, latest] }] },
  });
});

const readFailure = {
  status: 500,
  body: {
    error: { code: "internal", message: "教訓を読み込めませんでした。もう一度お試しください。" },
  },
};

it("プロジェクトの確認中に読み取りが失敗したら、内部の例外を含めず再試行を案内する", async () => {
  database.sqlite.exec("DROP TABLE projects");
  expect(await get("?project=p")).toEqual(readFailure);
});

it.each([
  ["agent", '{"provider":"codex"}'],
  ["harness", '{"name":"harness"}'],
] as const)(
  "保存済みの根拠の %s が欠けていたら不完全な一覧を返さず読み取り失敗として扱う",
  async (column, invalid) => {
    seedLessons();
    database.sqlite
      .prepare("UPDATE lesson_candidates SET " + column + "=? WHERE id='new'")
      .run(invalid);
    expect(await get()).toEqual(readFailure);
  },
);
