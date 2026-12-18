import { completion } from "../../../test/completion";
import { eq } from "drizzle-orm";
import { err, ok } from "neverthrow";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { flowFixture } from "../../../test/fixture/flow-fixture";
import {
  improvements,
  lessonCandidates,
  lessons,
  projects,
  settings,
} from "../../../shared/db/schema";
import { createImprovementReader } from "../../../server/modules/flow/adapter/improvement-read-repository";

const proposal = {
  title: "設計の規約に索引の確認を足す",
  body: "検索を足す設計で索引を確かめる手順を足す。",
  loosensVerification: false,
  justification: null,
  edits: [
    { path: "docs/rule.md", op: "replace", old: "- 既存\n", new: "- 既存\n- 索引を確かめる\n" },
  ],
};
const f = flowFixture({
  rules: [],
  fallback: [{ hold: true }],
  completions: [
    { purpose: "improvement_files", match: ".", text: JSON.stringify(["docs/rule.md"]) },
    { purpose: "improvement_edits", match: ".", text: JSON.stringify(proposal) },
    { purpose: "harness_diff", match: ".", text: '["credentials_clear","project_clear"]' },
    {
      purpose: "lesson_consolidate",
      match: ".",
      text: JSON.stringify([
        {
          op: "create",
          candidates: ["urgent-1"],
          kind: "skipped_procedure",
          statement: "設計の前に既存の部品を確かめる",
          appliesWhen: "設計を始めるとき",
          ruleStatus: "absent",
          direction: "short",
          firstFailedStage: "design",
          target: "project",
        },
      ]),
    },
  ],
});
const original = "# 規約\n- 既存\n";

function setting(key: string, value: unknown) {
  f.db
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } })
    .run();
}
function prepare(path = f.home) {
  f.git.init(path, { files: { "docs/rule.md": original } });
  f.git.addRemote(path);
  setting("improvement_state", {
    lastStartedAt: null,
    lastFinishedAt: null,
    lastKind: null,
    lastFullStartedAt: f.runner.runtime.options.clock.now(),
    running: false,
    lastError: null,
  });
}
function evidence(lessonId: string | null, conversationId: string, occurredAt: number, extra = {}) {
  f.db
    .insert(lessonCandidates)
    .values({
      id: `${lessonId ?? "pending"}-${conversationId}`,
      conversationId,
      projectId: "p",
      conversationStartedAt: occurredAt - 1,
      conversationTitle: conversationId,
      seqFrom: 1,
      seqTo: 2,
      occurredAt,
      kind: "missing_viewpoint",
      statement: "検索を足す設計では索引を確かめる",
      appliesWhen: "検索を足すとき",
      ruleStatus: "absent",
      direction: "short",
      firstFailedStage: "design",
      target: "project",
      flagged: false,
      urgency: "normal",
      note: "索引が無かった",
      lessonId,
      createdAt: occurredAt,
      ...extra,
    })
    .run();
}
function lesson(id = "L", target: "project" | "harness" = "project") {
  f.db
    .insert(lessons)
    .values({
      id,
      projectId: target === "project" ? "p" : null,
      kind: "missing_viewpoint",
      statement: "検索を足す設計では索引を確かめる",
      appliesWhen: "検索を足すとき",
      ruleStatus: "absent",
      direction: "short",
      firstFailedStage: "design",
      target,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  evidence(id, "A", 10);
  evidence(id, "B", 20);
}
const rows = () => f.db.select().from(improvements).orderBy(improvements.createdAt).all();
const lessonRow = (id = "L") => f.db.select().from(lessons).where(eq(lessons.id, id)).get()!;
async function nextDaily() {
  const four = new Date(f.runner.runtime.options.clock.now());
  four.setHours(4, 0, 0, 0);
  if (four.getTime() <= f.runner.runtime.options.clock.now()) four.setDate(four.getDate() + 1);
  await f.advanceTo(four.getTime());
  await f.runner.lessons.idle();
  return four.getTime();
}
async function round() {
  f.runner.lessons.start();
  return nextDaily();
}
const post = (path: string, body?: unknown) => f.link.forward("POST", path, body);
function hold(purpose: string) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const complete = f.agent.complete.bind(f.agent);
  const spy = vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === purpose) await released;
    return complete(params);
  });
  return { spy, release };
}
async function respond(path: string, body?: unknown) {
  const response = await post(path, body);
  return { status: response.status, body: await response.json() };
}

it("（US-089）改善案の対象になった教訓があると、次の毎日の回で、既定ブランチを元にした差分と理由を持つ改善案ができ、改善の AI の大きいモデルで作る", async () => {
  prepare();
  lesson();
  const complete = vi.spyOn(f.agent, "complete");
  const at = await round();
  const base = f.git.remoteHeadOf(f.home, "main")!;
  const [row] = rows();
  expect(row).toEqual({
    id: expect.any(String),
    lessonId: "L",
    kind: "add",
    target: "project",
    projectId: "p",
    repositoryPath: f.home,
    defaultBranch: "main",
    branch: `sukuna/improve-${row!.id}`,
    baseCommit: base,
    headCommit: expect.any(String),
    title: proposal.title,
    body: proposal.body,
    loosensVerification: false,
    justification: null,
    stage: null,
    state: "open",
    appliedCommit: null,
    appliedAt: null,
    strength: null,
    rejectReason: null,
    rejectCategory: null,
    rejectedBy: null,
    checked: true,
    revisionNote: null,
    replacedBy: null,
    error: null,
    regeneratingSince: null,
    createdAt: at,
    updatedAt: at,
  });
  const head = f.git.commits.get(row!.headCommit!)!;
  expect([head.parents, head.files["docs/rule.md"], head.message]).toEqual([
    [base],
    "# 規約\n- 既存\n- 索引を確かめる\n",
    `${proposal.title}\n\n${proposal.body}\n\nLesson: L\n`,
  ]);
  expect(f.git.branchHead(f.home, row!.branch!)).toBe(row!.headCommit);
  expect(f.git.worktreePaths(f.home)).toEqual([f.home]);
  expect(complete.mock.calls.map(([p]) => [p.purpose, p.agent, p.model])).toEqual([
    ["improvement_files", "claude", "large"],
    ["improvement_edits", "claude", "large"],
  ]);
  await f.waitNotice(() =>
    f.notices.some((notice) => notice.kind === "improvement" && notice.improvement_id === row!.id),
  );
});

it("全体設定が Ollama Cloud のとき、改善案の作成とレビュー待ちの見直しはその接続先とモデルを使う", async () => {
  prepare();
  setting("default_agent", "claude");
  setting("default_api_provider", "ollama-cloud");
  setting("default_model", "deepseek-v4.1-flash:1214");
  const complete = f.agent.complete.bind(f.agent);
  const calls: [string, string, string | null, string | null][] = [];
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    calls.push([params.purpose, params.agent, params.apiProvider, params.selectedModel]);
    if (params.purpose === "improvement_check")
      return ok(completion(JSON.stringify({ keep: true })));
    return complete(params);
  });
  lesson("L");
  lesson("M");
  await round();
  f.db.update(improvements).set({ checked: false }).run();
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(calls).toEqual([
    ["improvement_files", "claude", "ollama-cloud", "deepseek-v4.1-flash:1214"],
    ["improvement_edits", "claude", "ollama-cloud", "deepseek-v4.1-flash:1214"],
    ["improvement_files", "claude", "ollama-cloud", "deepseek-v4.1-flash:1214"],
    ["improvement_edits", "claude", "ollama-cloud", "deepseek-v4.1-flash:1214"],
    ["improvement_check", "claude", "ollama-cloud", "deepseek-v4.1-flash:1214"],
    ["improvement_check", "claude", "ollama-cloud", "deepseek-v4.1-flash:1214"],
  ]);
});

it("（US-089）改善案を却下すると、却下の後に別々の会話の根拠が 2 件そろうまで、その教訓の改善案を作らない", async () => {
  prepare();
  lesson();
  await round();
  const [first] = rows();
  expect(await respond(`/improvements/${first!.id}/reject`, { reason: "要らない" })).toEqual({
    status: 200,
    body: { state: "rejected" },
  });
  const dismissed = f.runner.runtime.options.clock.now();
  expect([lessonRow().dismissedAt, rows()[0]!.rejectReason]).toEqual([dismissed, "要らない"]);
  evidence("L", "C", dismissed + 1);
  await nextDaily();
  expect(rows()).toHaveLength(1);
  evidence("L", "D", dismissed + 2);
  await nextDaily();
  expect(rows().map((row) => row.state)).toEqual(["rejected", "open"]);
});

it("（US-089）直す点を書いて作り直すと、元の改善案は作り直し済みになり、同じ教訓の新しい改善案ができる", async () => {
  prepare();
  lesson();
  await round();
  const [first] = rows();
  const { spy: complete, release } = hold("improvement_edits");
  expect(await respond(`/improvements/${first!.id}/regenerate`, { note: "例を足して" })).toEqual({
    status: 202,
    body: {},
  });
  expect(
    await respond(`/improvements/${first!.id}/apply`, { headCommit: first!.headCommit }),
  ).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "作り直しています。できるまで待ってください" } },
  });
  release();
  await f.runner.improvements.idle();
  const [previous, next] = rows();
  expect([previous!.state, previous!.replacedBy, previous!.revisionNote]).toEqual([
    "superseded",
    next!.id,
    "例を足して",
  ]);
  expect([next!.state, next!.lessonId, next!.kind]).toEqual(["open", "L", "add"]);
  const edits = complete.mock.calls.find(([p]) => p.purpose === "improvement_edits")![0].prompt;
  expect(edits.split("開発者の指示\n")[1]?.split("\n")[0]).toBe("例を足して");
});

it("（US-089）作り直しを始めると一覧でその改善案が作り直し中になり、作り直しを終えるかランナーを起動し直すと作り直し中でなくなる", async () => {
  prepare();
  lesson();
  await round();
  const [first] = rows();
  const listed = (states?: ("open" | "superseded")[]) =>
    createImprovementReader(
      () => f.opened,
      async () => [],
    )
      .list(states)
      .map((item) => [item.id, item.state, item.regenerating]);
  const noticed = (id: string) =>
    f.waitNotice(() =>
      f.notices.some((notice) => notice.kind === "improvement" && notice.improvement_id === id),
    );
  await noticed(first!.id);
  const { release } = hold("improvement_edits");
  f.notices.length = 0;
  await post(`/improvements/${first!.id}/regenerate`, { note: "例を足して" });
  await noticed(first!.id);
  expect(listed()).toEqual([[first!.id, "open", true]]);
  f.notices.length = 0;
  release();
  await f.runner.improvements.idle();
  await noticed(first!.id);
  const second = rows()[1]!;
  expect(listed(["open", "superseded"])).toEqual([
    [second.id, "open", false],
    [first!.id, "superseded", false],
  ]);

  vi.spyOn(f.runner.runtime.options.agent, "complete").mockResolvedValue(
    err({ message: "失敗", kind: "execution" }),
  );
  await post(`/improvements/${second.id}/regenerate`, { note: "もう一度" });
  await f.runner.improvements.idle();
  expect(listed()).toEqual([[second.id, "open", false]]);

  f.db.update(improvements).set({ regeneratingSince: 5 }).run();
  await f.restart();
  f.notices.length = 0;
  await f.runner.improvements.recover();
  await noticed(second.id);
  expect(listed()).toEqual([[second.id, "open", false]]);
});

it("作り直しの始まりを保存できなかった改善案は、作り直しの途中として扱わず、却下できる", async () => {
  prepare();
  lesson();
  await round();
  const [first] = rows();
  f.opened.sqlite.exec(
    "CREATE TRIGGER fail_regenerating BEFORE UPDATE ON improvements BEGIN SELECT RAISE(ABORT, 'disk full'); END",
  );
  const failed = await respond(`/improvements/${first!.id}/regenerate`, { note: "例を足して" });
  f.opened.sqlite.exec("DROP TRIGGER fail_regenerating");
  const rejected = await respond(`/improvements/${first!.id}/reject`, { reason: "要らない" });
  expect([failed, rejected]).toEqual([
    {
      status: 500,
      body: {
        error: {
          code: "internal",
          message: "操作に失敗しました。もう一度操作してください。",
        },
      },
    },
    { status: 200, body: { state: "rejected" } },
  ]);
});

it("（US-089）既定ブランチが改善案の後に進んでいても、ぶつからなければ取り込んで push し、ぶつかれば失敗の理由が出る", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const tip = f.git.commitOnRemote(f.home, "main", "別の変更", { "other.md": "別\n" });
  expect(await respond(`/improvements/${row!.id}/apply`, { headCommit: row!.headCommit })).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  await f.runner.improvements.idle();
  const applied = rows()[0]!;
  const pushed = f.git.commits.get(f.git.remoteHeadOf(f.home, "main")!)!;
  expect([applied.state, applied.appliedCommit, pushed.parents, pushed.files]).toEqual([
    "applied",
    pushed.sha,
    [tip],
    { "docs/rule.md": "# 規約\n- 既存\n- 索引を確かめる\n", "other.md": "別\n" },
  ]);
  expect([lessonRow().appliedAt, lessonRow().strength]).toEqual([applied.appliedAt, "text"]);
  expect(f.git.branchHead(f.home, row!.branch!)).toBeNull();

  lesson("M");
  f.db.update(lessons).set({ kind: "scope" }).where(eq(lessons.id, "M")).run();
  await nextDaily();
  const conflicting = rows().find((item) => item.lessonId === "M")!;
  f.git.commitOnRemote(f.home, "main", "同じ行", {
    "docs/rule.md": "# 規約\n- 既存\n- 索引を確かめる\n- 別の行\n",
  });
  await post(`/improvements/${conflicting.id}/apply`, { headCommit: conflicting.headCommit });
  await f.runner.improvements.idle();
  expect(rows().find((item) => item.id === conflicting.id)!.error).toBe(
    "反映できませんでした: 既定ブランチの変更とぶつかりました。直す点を書いて作り直すと、最新の内容で作り直します",
  );
});

it("直す先がハーネスなら、反映の差分を検査してから push し、手元の clone を進めて新しい版を取り込む", async () => {
  const harness = join(f.home, "harness");
  prepare(harness);
  setting("harness_repository", harness);
  lesson("H", "harness");
  await round();
  const [row] = rows();
  const refresh = vi.spyOn(f.runner.harness, "refresh");
  const complete = vi.spyOn(f.agent, "complete");
  await post(`/improvements/${row!.id}/apply`, { headCommit: row!.headCommit });
  await f.runner.improvements.idle();
  expect([rows()[0]!.state, rows()[0]!.error]).toEqual(["applied", null]);
  expect([
    complete.mock.calls.map(([p]) => p.purpose),
    f.git.remoteHeadOf(harness, "main"),
    f.git.branchHead(harness, "main"),
    refresh.mock.calls.length,
  ]).toEqual([["harness_diff"], row!.headCommit, row!.headCommit, 1]);
});

it("全体設定が Ollama Cloud のとき、反映前の差分検査も全体の接続先とモデルを使う", async () => {
  const harness = join(f.home, "harness");
  prepare(harness);
  setting("harness_repository", harness);
  setting("default_agent", "claude");
  setting("default_api_provider", "ollama-cloud");
  setting("default_model", "deepseek-v4.1-flash:1214");
  lesson("H", "harness");
  await round();
  const [row] = rows();
  const complete = f.agent.complete.bind(f.agent);
  const calls: [string, string, string | null, string | null][] = [];
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    calls.push([params.purpose, params.agent, params.apiProvider, params.selectedModel]);
    return complete(params);
  });
  await post(`/improvements/${row!.id}/apply`, { headCommit: row!.headCommit });
  await f.runner.improvements.idle();
  expect(calls).toEqual([["harness_diff", "claude", "ollama-cloud", "deepseek-v4.1-flash:1214"]]);
});

it("作業場所を作れなかった教訓は飛ばし、回の失敗の理由に書く", async () => {
  prepare();
  lesson();
  f.git.failNext("improvement.addWorkspace", "fatal: invalid reference: main");
  await round();
  const state = f.db.select().from(settings).where(eq(settings.key, "improvement_state")).get()!;
  expect([rows(), (state.value as { lastError: string }).lastError]).toEqual([
    [],
    "作業場所を作れませんでした: fatal: invalid reference: main",
  ]);
});

it("ハーネスのリポジトリを clone できなかった教訓は飛ばし、回の失敗の理由に書く", async () => {
  prepare();
  setting("harness_repository", "owner/missing");
  lesson("H", "harness");
  await round();
  const state = f.db.select().from(settings).where(eq(settings.key, "improvement_state")).get()!;
  expect([rows(), (state.value as { lastError: string }).lastError]).toEqual([
    [],
    "作業場所を作れませんでした: fatal: repository 'owner/missing' does not exist",
  ]);
});

it("ハーネスのリポジトリが空なら、直す先がハーネスの教訓の改善案を作らず、回の失敗の理由にも書かない", async () => {
  prepare();
  lesson("H", "harness");
  await round();
  const state = f.db.select().from(settings).where(eq(settings.key, "improvement_state")).get()!;
  expect([rows(), (state.value as { lastError: string | null }).lastError]).toEqual([[], null]);
});

it("差分の検査に 2 回とも通らなかった教訓は、改善案のブランチを直す先のリポジトリに残さない", async () => {
  prepare();
  lesson();
  const complete = f.agent.complete.bind(f.agent);
  const broken = { ...proposal, edits: [{ ...proposal.edits[0], old: "- 無い行\n" }] };
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) =>
    params.purpose === "improvement_edits"
      ? ok(completion(JSON.stringify(broken)))
      : complete(params),
  );
  await round();
  expect([rows(), f.git.branches(f.home)]).toEqual([[], ["main"]]);
});

it("1 件の教訓の改善案で例外が起きても、回は失敗を書いて次の教訓の改善案を作る", async () => {
  prepare();
  lesson();
  lesson("M");
  f.db.update(lessons).set({ kind: "scope" }).where(eq(lessons.id, "M")).run();
  let thrown = false;
  f.git.before("improvement.commit", () => {
    if (thrown) return;
    thrown = true;
    throw new Error("EISDIR");
  });
  await round();
  const state = f.db.select().from(settings).where(eq(settings.key, "improvement_state")).get()!;
  expect([rows().length, (state.value as { lastError: string }).lastError]).toEqual([
    1,
    "改善案を作れませんでした。",
  ]);
});

it("（US-089）設定の画面で改善を止めると、次の毎日の回は改善案を作らない", async () => {
  prepare();
  lesson();
  setting("improvement_enabled", false);
  const complete = vi.spyOn(f.agent, "complete");
  await round();
  expect([rows(), complete.mock.calls]).toEqual([[], []]);
});

it("（US-089）今すぐまとめるを押すと、毎日の回を待たずに手動の回が始まり、回が動いているあいだと止めているあいだは断る", async () => {
  prepare();
  lesson();
  f.runner.lessons.start();
  const { release } = hold("improvement_files");
  expect(await respond("/improvements/round")).toEqual({ status: 202, body: {} });
  expect(await respond("/improvements/round")).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "回が動いています。終わってから、もう一度始めてください",
      },
    },
  });
  release();
  await f.runner.lessons.idle();
  const state = f.db.select().from(settings).where(eq(settings.key, "improvement_state")).get()!;
  expect([(state.value as { lastKind: string }).lastKind, rows().length]).toEqual(["manual", 1]);
  setting("improvement_enabled", false);
  expect(await respond("/improvements/round")).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "改善を止めています。設定の画面で動かしてから始めてください",
      },
    },
  });
});

it("（US-089）急ぎの回でまとめられた教訓が改善案の対象なら、その回で改善案ができ、その回で寄せていない教訓の改善案は作らない", async () => {
  prepare();
  lesson("L");
  evidence(null, "U", 10, {
    id: "urgent-1",
    flagged: true,
    urgency: "high",
    kind: "skipped_procedure",
  });
  f.runner.lessons.start();
  const now = f.runner.runtime.options.clock.now();
  await f.advanceTo(now + 300000);
  await f.runner.lessons.idle();
  const created = f.db.select().from(lessons).all();
  expect(rows().map((row) => [row.lessonId, row.kind, row.state])).toEqual([
    [created.find((row) => row.id !== "L")!.id, "add", "open"],
  ]);
});

it("反映中のままランナーが止まった改善案は、起動時に既定ブランチを見て反映済みか失敗に直す", async () => {
  prepare();
  lesson();
  await round();
  lesson("M");
  f.db.update(lessons).set({ kind: "scope" }).where(eq(lessons.id, "M")).run();
  await nextDaily();
  const [landed, lost] = rows();
  f.git.pushCommit(f.home, "main", landed!.headCommit);
  f.db.update(improvements).set({ state: "applying" }).run();
  await f.restart();
  await f.runner.improvements.recover();
  expect(rows().map((row) => [row.id, row.state, row.error])).toEqual([
    [landed!.id, "applied", null],
    [
      lost!.id,
      "failed",
      "反映できませんでした: 反映の途中でランナーが止まりました。もう一度反映してください",
    ],
  ]);
});

it("直す先がハーネスで、差分に認証情報の値があると AI が判定したら、push せずに反映の失敗にする", async () => {
  const harness = join(f.home, "harness");
  prepare(harness);
  setting("harness_repository", harness);
  lesson("H", "harness");
  await round();
  const [row] = rows();
  const before = f.git.remoteHeadOf(harness, "main");
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) =>
    params.purpose === "harness_diff"
      ? ok(completion('["credentials_found","project_clear"]'))
      : complete(params),
  );
  await post(`/improvements/${row!.id}/apply`, { headCommit: row!.headCommit });
  await f.runner.improvements.idle();
  expect([rows()[0]!.state, rows()[0]!.error, f.git.remoteHeadOf(harness, "main")]).toEqual([
    "failed",
    "反映できませんでした: ハーネスの差分に認証情報の値が含まれています。",
    before,
  ]);
});

it("直す先のプロジェクトの登録を解除していたら、反映を 409 で断る", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  f.db.update(projects).set({ removedAt: 1 }).where(eq(projects.id, "p")).run();
  expect(await respond(`/improvements/${row!.id}/apply`, { headCommit: row!.headCommit })).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "直す先のプロジェクトの登録を解除しています。" } },
  });
});

it("既定ブランチと 3-way merge して反映した改善案は、反映中のまま止まっても、起動時に反映済みに直す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  f.git.commitOnRemote(f.home, "main", "別の変更", { "other.md": "別\n" });
  await post(`/improvements/${row!.id}/apply`, { headCommit: row!.headCommit });
  await f.runner.improvements.idle();
  f.db.update(improvements).set({ state: "applying", appliedAt: null }).run();
  await f.runner.improvements.recover();
  expect([rows()[0]!.state, rows()[0]!.error]).toEqual(["applied", null]);
});

it("ハーネスの手元の clone に未コミットの変更があれば、反映済みにして、手元で pull するよう書く", async () => {
  const harness = join(f.home, "harness");
  prepare(harness);
  setting("harness_repository", harness);
  lesson("H", "harness");
  await round();
  const [row] = rows();
  f.git.edit(harness, "memo.md");
  await post(`/improvements/${row!.id}/apply`, { headCommit: row!.headCommit });
  await f.runner.improvements.idle();
  expect([rows()[0]!.state, rows()[0]!.error, f.git.remoteHeadOf(harness, "main")]).toEqual([
    "applied",
    "手元の clone が古いので、新しい版はまだ取り込めません。手元で pull してください",
    row!.headCommit,
  ]);
});

function answer(answers: Record<string, unknown>) {
  const complete = f.agent.complete.bind(f.agent);
  return vi
    .spyOn(f.agent, "complete")
    .mockImplementation(async (params) =>
      params.purpose in answers
        ? ok(completion(JSON.stringify(answers[params.purpose])))
        : complete(params),
    );
}
function insertImprovement(id: string, fields: Partial<typeof improvements.$inferInsert> = {}) {
  f.db
    .insert(improvements)
    .values({
      id,
      lessonId: "L",
      kind: "add",
      target: "project",
      projectId: "p",
      title: `題 ${id}`,
      body: "本文",
      loosensVerification: false,
      state: "open",
      createdAt: 1,
      updatedAt: 1,
      ...fields,
    })
    .run();
}
const skip = (value: string, extra = {}) => ({
  skip: value,
  duplicateOf: null,
  path: null,
  reason: "直す必要が無い",
  ...extra,
});

it("（US-089）改善案を作る AI が、レビュー待ちの改善案と同じことを防ぐ案だと判断すると、改善案を作らずに除外し、教訓の根拠は重なった改善案の教訓へ移る", async () => {
  prepare();
  lesson("L");
  lesson("M");
  insertImprovement("P", { lessonId: "L" });
  answer({ improvement_edits: skip("duplicate", { duplicateOf: "P", reason: "同じことを防ぐ" }) });
  const at = await round();
  const excluded = rows().find((row) => row.id !== "P")!;
  expect([
    excluded.lessonId,
    excluded.state,
    excluded.rejectedBy,
    excluded.rejectCategory,
    excluded.rejectReason,
    excluded.title,
    excluded.headCommit,
    excluded.checked,
  ]).toEqual([
    "M",
    "rejected",
    "ai",
    "duplicate",
    "同じことを防ぐ(重複の相手: P)",
    "検索を足す設計では索引を確かめる",
    null,
    true,
  ]);
  expect([lessonRow("M").mergedInto, lessonRow("M").updatedAt]).toEqual(["L", at]);
  expect(
    f.db
      .select({ id: lessonCandidates.id, lessonId: lessonCandidates.lessonId })
      .from(lessonCandidates)
      .all(),
  ).toEqual([
    { id: "L-A", lessonId: "L" },
    { id: "L-B", lessonId: "L" },
    { id: "M-A", lessonId: "L" },
    { id: "M-B", lessonId: "L" },
  ]);
  expect(f.git.branches(f.home)).toEqual(["main"]);
});

it("（US-089）改善案を作る AI が、1 つのプロジェクトだけの話と判断すると、改善案を作らずに除外し、根拠が同じプロジェクトなら教訓の直す先がそのプロジェクトになる", async () => {
  prepare();
  setting("harness_repository", f.home);
  lesson("L", "harness");
  f.db.update(lessons).set({ appliedAt: 5, strength: "text" }).run();
  evidence("L", "C", 30);
  answer({ improvement_edits: skip("project_specific") });
  await round();
  expect([rows()[0]!.rejectCategory, lessonRow().target, lessonRow().projectId]).toEqual([
    "project_specific",
    "project",
    "p",
  ]);
  expect([lessonRow().appliedAt, lessonRow().strength, lessonRow().dismissedAt]).toEqual([
    null,
    "none",
    null,
  ]);
});

it("（US-089）改善案を作る AI が、直す先に同じ規則がもうあると判断すると、改善案を作らずに除外し、教訓は却下と同じ扱いになる", async () => {
  prepare();
  lesson();
  answer({ improvement_edits: skip("rule_exists", { path: "docs/rule.md" }) });
  const at = await round();
  expect([rows()[0]!.rejectReason, lessonRow().dismissedAt]).toEqual([
    "直す必要が無い(規則: docs/rule.md)",
    at,
  ]);
  evidence("L", "C", at + 1);
  await nextDaily();
  expect(rows()).toHaveLength(1);
});

it("改善案を作る AI が読んでいないファイルを規則の場所に挙げたら、1 回だけやり直させる", async () => {
  prepare();
  lesson();
  const complete = answer({ improvement_edits: skip("rule_exists", { path: "docs/other.md" }) });
  await round();
  expect(complete.mock.calls.filter(([p]) => p.purpose === "improvement_edits")).toHaveLength(2);
  expect([rows(), lessonRow().dismissedAt]).toEqual([[], null]);
});

it("（US-089）この確かめを入れる前に作ったレビュー待ちの改善案は、次の毎日の回か手動の回で見直され、除外されたものはレビュー待ちから外れる", async () => {
  prepare();
  lesson("L");
  lesson("M");
  await round();
  f.db.update(improvements).set({ checked: false }).run();
  const [old, later] = rows();
  const prompts: string[] = [];
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose !== "improvement_check") return complete(params);
    prompts.push(params.prompt);
    const result =
      prompts.length === 1 ? { keep: true } : skip("duplicate", { duplicateOf: old!.id });
    return ok(completion(JSON.stringify(result)));
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(
    rows().map((row) => [row.id, row.state, row.checked, row.rejectedBy, row.rejectCategory]),
  ).toEqual([
    [old!.id, "open", true, null, null],
    [later!.id, "rejected", false, "ai", "duplicate"],
  ]);
  expect(prompts[0]).toContain("--- docs/rule.md\n# 規約\n- 既存\n");
  expect(lessonRow(later!.lessonId!).mergedInto).toBe(old!.lessonId);
  expect(f.git.branches(f.home)).toEqual(["main", old!.branch]);
  expect(
    createImprovementReader(
      () => f.opened,
      async () => null,
    )
      .list()
      .map((item) => item.id),
  ).toEqual([old!.id]);
});

it("見直しの AI を呼んでいるあいだに開発者が却下した改善案は、見直しの結果を捨てる", async () => {
  prepare();
  lesson("L");
  lesson("M");
  await round();
  const [first, second] = rows();
  f.db.update(improvements).set({ checked: false }).where(eq(improvements.id, second!.id)).run();
  const { spy, release } = hold("improvement_check");
  f.runner.lessons.manual();
  await vi.waitFor(() =>
    expect(spy.mock.calls.some(([p]) => p.purpose === "improvement_check")).toBe(true),
  );
  expect((await respond(`/improvements/${second!.id}/reject`, { reason: "要らない" })).status).toBe(
    200,
  );
  spy.mockImplementation(async () =>
    ok(completion(JSON.stringify(skip("duplicate", { duplicateOf: first!.id })))),
  );
  release();
  await f.runner.lessons.idle();
  const after = rows().find((row) => row.id === second!.id)!;
  expect([after.state, after.rejectedBy, after.rejectCategory, lessonRow("M").mergedInto]).toEqual([
    "rejected",
    "developer",
    null,
    null,
  ]);
});

it("見直しの AI を呼んでいるあいだに作り直しを始めた改善案は、重複での除外を書かない", async () => {
  prepare();
  lesson("L");
  lesson("M");
  await round();
  const [first, second] = rows();
  f.db.update(improvements).set({ checked: false }).where(eq(improvements.id, second!.id)).run();
  const { spy, release } = hold("improvement_check");
  f.runner.lessons.manual();
  await vi.waitFor(() =>
    expect(spy.mock.calls.some(([p]) => p.purpose === "improvement_check")).toBe(true),
  );
  f.db
    .update(improvements)
    .set({ regeneratingSince: 1 })
    .where(eq(improvements.id, second!.id))
    .run();
  spy.mockImplementation(async () =>
    ok(completion(JSON.stringify(skip("duplicate", { duplicateOf: first!.id })))),
  );
  release();
  await f.runner.lessons.idle();
  const after = rows().find((row) => row.id === second!.id)!;
  expect([after.state, after.rejectedBy, lessonRow("M").mergedInto]).toEqual(["open", null, null]);
});

it("見直しの AI を呼んでいるあいだに重複の相手が却下されたら、重複での除外を捨てる", async () => {
  prepare();
  lesson("L");
  lesson("M");
  await round();
  const [first, second] = rows();
  f.db.update(improvements).set({ checked: false }).where(eq(improvements.id, second!.id)).run();
  const { spy, release } = hold("improvement_check");
  f.runner.lessons.manual();
  await vi.waitFor(() =>
    expect(spy.mock.calls.some(([p]) => p.purpose === "improvement_check")).toBe(true),
  );
  expect((await respond(`/improvements/${first!.id}/reject`, { reason: "要らない" })).status).toBe(
    200,
  );
  spy.mockImplementation(async () =>
    ok(completion(JSON.stringify(skip("duplicate", { duplicateOf: first!.id })))),
  );
  release();
  await f.runner.lessons.idle();
  const after = rows().find((row) => row.id === second!.id)!;
  expect([after.state, after.checked, after.rejectedBy, lessonRow("M").mergedInto]).toEqual([
    "open",
    false,
    null,
    null,
  ]);
});

it("重複の相手の一覧には、直す先が違う改善案を入れない", async () => {
  prepare();
  setting("harness_repository", f.home);
  lesson("L");
  insertImprovement("P", { lessonId: "L" });
  lesson("H", "harness");
  const complete = answer({
    improvement_edits: skip("duplicate", { duplicateOf: "P", reason: "同じことを防ぐ" }),
  });
  await round();
  expect(complete.mock.calls.filter(([p]) => p.purpose === "improvement_edits")).toHaveLength(2);
  expect([rows().map((row) => row.id), lessonRow("H").mergedInto]).toEqual([["P"], null]);
});

it("重複の相手の一覧には、直す先がプロジェクトなら、別のプロジェクトの改善案を入れない", async () => {
  const other = join(f.home, "q");
  prepare();
  prepare(other);
  f.db
    .insert(projects)
    .values({ workspaceId: "w", id: "q", name: "会計", path: other, defaultBranch: "main" })
    .run();
  lesson("L");
  insertImprovement("P", { lessonId: "L" });
  lesson("Q");
  f.db.update(lessons).set({ projectId: "q" }).where(eq(lessons.id, "Q")).run();
  f.db
    .update(lessonCandidates)
    .set({ projectId: "q" })
    .where(eq(lessonCandidates.lessonId, "Q"))
    .run();
  const complete = answer({
    improvement_edits: skip("duplicate", { duplicateOf: "P", reason: "同じことを防ぐ" }),
  });
  await round();
  expect(complete.mock.calls.filter(([p]) => p.purpose === "improvement_edits")).toHaveLength(2);
  expect([rows().map((row) => row.id), lessonRow("Q").mergedInto]).toEqual([["P"], null]);
});

let seeded = 0;
function seed(input: {
  files: Record<string, string | null>;
  createdAt: number;
  target?: "project" | "harness";
  repository?: string;
}) {
  const id = `S${++seeded}`;
  const target = input.target ?? "project";
  const repository = input.repository ?? f.home;
  const base = f.git.remoteHeadOf(repository, "main") ?? f.git.branchHead(repository, "main")!;
  const title = `改善案 ${id}`;
  const headCommit = f.git.commitObject(base, `${title}\n\n本文\n\nLesson: ${id}\n`, input.files);
  const branch = `sukuna/improve-${id}`;
  f.git.branch(repository, branch, headCommit);
  lesson(id, target);
  f.db
    .insert(improvements)
    .values({
      id,
      lessonId: id,
      kind: "add",
      target,
      projectId: target === "project" ? "p" : null,
      repositoryPath: repository,
      defaultBranch: "main",
      branch,
      baseCommit: base,
      headCommit,
      title,
      body: "本文",
      loosensVerification: false,
      justification: null,
      state: "open",
      appliedCommit: null,
      appliedAt: null,
      strength: null,
      rejectReason: null,
      revisionNote: null,
      replacedBy: null,
      error: null,
      regeneratingSince: null,
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
    })
    .run();
  return { id, headCommit, branch };
}
const item = ({ id, headCommit }: { id: string; headCommit: string }) => ({ id, headCommit });
const stateOf = (id: string) => {
  const row = rows().find((candidate) => candidate.id === id)!;
  return [row.state, row.error];
};
const pushes = () => f.git.calls.filter((call) => call.method === "improvement.push");
function harnessRepository() {
  const harness = join(f.home, "harness");
  prepare(harness);
  setting("harness_repository", harness);
  return harness;
}

it("（US-089）まとめて反映するとき、既定ブランチとぶつかる改善案と、ハーネスの差分の検査に通らない改善案は、その改善案だけが失敗になり、残りの改善案は反映される", async () => {
  const harness = harnessRepository();
  const a = seed({
    target: "harness",
    repository: harness,
    files: { "a.md": "A\n" },
    createdAt: 1,
  });
  const b = seed({
    target: "harness",
    repository: harness,
    files: { "docs/rule.md": "# 規約\n- B の行\n" },
    createdAt: 2,
  });
  const c = seed({
    target: "harness",
    repository: harness,
    files: { "secret.md": "C\n" },
    createdAt: 3,
  });
  const d = seed({
    target: "harness",
    repository: harness,
    files: { "d.md": "D\n" },
    createdAt: 4,
  });
  const tip = f.git.commitOnRemote(harness, "main", "別の変更", {
    "docs/rule.md": "# 規約\n- 別の行\n",
  });
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) =>
    params.purpose === "harness_diff" && JSON.stringify(params).includes("secret.md")
      ? ok(completion('["credentials_found","project_clear"]'))
      : complete(params),
  );
  const before = pushes().length;
  expect(await respond("/improvements/apply", { items: [d, c, b, a].map(item) })).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  await f.runner.improvements.idle();
  expect([a, b, c, d].map(({ id }) => stateOf(id))).toEqual([
    ["applied", null],
    [
      "failed",
      "反映できませんでした: 既定ブランチの変更とぶつかりました。直す点を書いて作り直すと、最新の内容で作り直します",
    ],
    ["failed", "反映できませんでした: ハーネスの差分に認証情報の値が含まれています。"],
    ["applied", null],
  ]);
  const top = f.git.commits.get(f.git.remoteHeadOf(harness, "main")!)!;
  const second = f.git.commits.get(top.parents[0]!)!;
  expect([
    pushes().length - before,
    second.parents,
    [second.message, top.message],
    top.files,
  ]).toEqual([
    1,
    [tip],
    [`改善案 ${a.id}\n\n本文\n\nLesson: ${a.id}\n`, `改善案 ${d.id}\n\n本文\n\nLesson: ${d.id}\n`],
    { "docs/rule.md": "# 規約\n- 別の行\n", "a.md": "A\n", "d.md": "D\n" },
  ]);
  expect(rows().find((row) => row.id === d.id)!.appliedCommit).toBe(top.sha);
});

it("（US-089）まとめて反映するとき、push を拒まれると、そのリポジトリで積んだ改善案はすべて失敗になり、ほかのリポジトリの改善案は反映される", async () => {
  prepare();
  const harness = harnessRepository();
  const h1 = seed({
    target: "harness",
    repository: harness,
    files: { "h1.md": "1\n" },
    createdAt: 1,
  });
  const conflicting = seed({
    target: "harness",
    repository: harness,
    files: { "docs/rule.md": "# 規約\n- 衝突する行\n" },
    createdAt: 2,
  });
  const h2 = seed({
    target: "harness",
    repository: harness,
    files: { "h2.md": "2\n" },
    createdAt: 3,
  });
  const p = seed({ files: { "p.md": "P\n" }, createdAt: 4 });
  const origin = f.git.commitOnRemote(harness, "main", "別の変更", {
    "docs/rule.md": "# 規約\n- 別の行\n",
  });
  const refresh = vi.spyOn(f.runner.harness, "refresh").mockImplementation(() => {});
  f.git.failNext(
    "improvement.push",
    "! [remote rejected] main -> main (protected branch hook declined)",
  );
  await post("/improvements/apply", { items: [p, h2, conflicting, h1].map(item) });
  await f.runner.improvements.idle();
  const rejected =
    "反映できませんでした: push を拒まれました: ! [remote rejected] main -> main (protected branch hook declined)。既定ブランチが保護されているなら、却下するか、手元で入れてください";
  expect([h1, conflicting, h2, p].map(({ id }) => stateOf(id))).toEqual([
    ["failed", rejected],
    [
      "failed",
      "反映できませんでした: 既定ブランチの変更とぶつかりました。直す点を書いて作り直すと、最新の内容で作り直します",
    ],
    ["failed", rejected],
    ["applied", null],
  ]);
  expect([
    f.git.remoteHeadOf(harness, "main"),
    f.git.remoteHeadOf(f.home, "main"),
    refresh.mock.calls.length,
  ]).toEqual([origin, p.headCommit, 0]);
});

it("origin の無い clone で、積んでいるあいだに既定ブランチが動いたら、積めた改善案だけを動いた先に積み直して既定ブランチを進める", async () => {
  f.git.init(f.home, { files: { "docs/rule.md": original } });
  const stacked = seed({ files: { "a.md": "A\n" }, createdAt: 1 });
  const conflicting = seed({ files: { "docs/rule.md": "# 規約\n- 衝突する行\n" }, createdAt: 2 });
  const tip = f.git.branchHead(f.home, "main")!;
  f.git.branch(
    f.home,
    "main",
    f.git.commitObject(tip, "先に入った変更", { "docs/rule.md": "# 規約\n- 先の行\n" }),
  );
  let moved = "";
  f.git.before("improvement.advance", () => {
    if (moved) return;
    moved = f.git.commitObject(f.git.branchHead(f.home, "main")!, "動いた変更", { "b.md": "B\n" });
    f.git.branch(f.home, "main", moved);
  });
  await post("/improvements/apply", { items: [stacked, conflicting].map(item) });
  await f.runner.improvements.idle();
  const head = f.git.commits.get(f.git.branchHead(f.home, "main")!)!;
  expect([
    [stacked, conflicting].map(({ id }) => stateOf(id)),
    head.parents,
    f.git.calls.filter((call) => call.method === "improvement.merge").length,
  ]).toEqual([
    [
      ["applied", null],
      [
        "failed",
        "反映できませんでした: 既定ブランチの変更とぶつかりました。直す点を書いて作り直すと、最新の内容で作り直します",
      ],
    ],
    [moved],
    3,
  ]);
});

it("origin の無い clone の作業ツリーに未コミットの変更があれば、積めた改善案をすべて失敗にし、ぶつかった改善案は衝突の理由のままにする", async () => {
  f.git.init(f.home, { files: { "docs/rule.md": original } });
  const first = seed({ files: { "a.md": "A\n" }, createdAt: 1 });
  const conflicting = seed({ files: { "docs/rule.md": "# 規約\n- 衝突する行\n" }, createdAt: 2 });
  const second = seed({ files: { "b.md": "B\n" }, createdAt: 3 });
  const tip = f.git.branchHead(f.home, "main")!;
  f.git.branch(
    f.home,
    "main",
    f.git.commitObject(tip, "先に入った変更", { "docs/rule.md": "# 規約\n- 先の行\n" }),
  );
  f.git.edit(f.home, "memo.md");
  await post("/improvements/apply", { items: [first, conflicting, second].map(item) });
  await f.runner.improvements.idle();
  const dirty = `反映できませんでした: 確認 の作業ツリーに未コミットの変更があります。片付けてから、もう一度反映してください`;
  expect([first, conflicting, second].map(({ id }) => stateOf(id))).toEqual([
    ["failed", dirty],
    [
      "failed",
      "反映できませんでした: 既定ブランチの変更とぶつかりました。直す点を書いて作り直すと、最新の内容で作り直します",
    ],
    ["failed", dirty],
  ]);
});

const conflictFailure =
  "反映できませんでした: 既定ブランチの変更とぶつかりました。直す点を書いて作り直すと、最新の内容で作り直します";
it.each([
  {
    failure: "既定ブランチの先端を取れない",
    arrange: () => f.git.failNext("improvement.fetchTip", "fatal: 先端を読めません\n詳細"),
    expected: [
      ["failed", "反映できませんでした: fatal: 先端を読めません"],
      ["failed", "反映できませんでした: fatal: 先端を読めません"],
      ["failed", "反映できませんでした: fatal: 先端を読めません"],
    ],
  },
  {
    failure: "衝突以外の理由で 3-way merge が失敗する",
    arrange: () => f.git.failNext("improvement.merge", "error: 索引を書けません\n詳細"),
    expected: [
      ["failed", "反映できませんでした: error: 索引を書けません"],
      ["failed", conflictFailure],
      ["applied", null],
    ],
  },
  {
    failure: "手元の既定ブランチを進められない",
    arrange: () =>
      f.git.before("improvement.advance", () => {
        f.git.deleteBranch(f.home, "main");
      }),
    expected: [
      ["failed", "反映できませんでした: fatal: Needed a single revision"],
      ["failed", conflictFailure],
      ["failed", "反映できませんでした: fatal: Needed a single revision"],
    ],
  },
  {
    failure: "既定ブランチが 3 回とも動く",
    arrange: () => {
      let moves = 0;
      f.git.before("improvement.advance", () => {
        moves += 1;
        f.git.branch(
          f.home,
          "main",
          f.git.commitObject(f.git.branchHead(f.home, "main")!, "動いた変更", {
            [`moved-${moves}.md`]: "M\n",
          }),
        );
      });
    },
    expected: [
      [
        "failed",
        "反映できませんでした: 既定ブランチが動き続けたので、反映できませんでした。もう一度反映してください",
      ],
      ["failed", conflictFailure],
      [
        "failed",
        "反映できませんでした: 既定ブランチが動き続けたので、反映できませんでした。もう一度反映してください",
      ],
    ],
  },
])(
  "まとめた反映で $failure と、失敗が及ぶ範囲の表のとおりの改善案を失敗にし、ぶつかった改善案は衝突の理由のままにする",
  async ({ arrange, expected }) => {
    f.git.init(f.home, { files: { "docs/rule.md": original } });
    const first = seed({ files: { "a.md": "A\n" }, createdAt: 1 });
    const conflicting = seed({
      files: { "docs/rule.md": "# 規約\n- 衝突する行\n" },
      createdAt: 2,
    });
    const second = seed({ files: { "b.md": "B\n" }, createdAt: 3 });
    const tip = f.git.branchHead(f.home, "main")!;
    f.git.branch(
      f.home,
      "main",
      f.git.commitObject(tip, "先に入った変更", { "docs/rule.md": "# 規約\n- 先の行\n" }),
    );
    arrange();
    await post("/improvements/apply", { items: [first, conflicting, second].map(item) });
    await f.runner.improvements.idle();
    expect([first, conflicting, second].map(({ id }) => stateOf(id))).toEqual(expected);
  },
);

it("（US-089）ハーネスの改善案をまとめて反映すると、ハーネスの新しい版の取り込みは、すべての push を終えた後に 1 回だけ行われる", async () => {
  prepare();
  const harness = harnessRepository();
  const h1 = seed({
    target: "harness",
    repository: harness,
    files: { "h1.md": "1\n" },
    createdAt: 1,
  });
  const h2 = seed({
    target: "harness",
    repository: harness,
    files: { "h2.md": "2\n" },
    createdAt: 2,
  });
  const p = seed({ files: { "p.md": "P\n" }, createdAt: 3 });
  const before = pushes().length;
  const pushedAtRefresh: number[] = [];
  vi.spyOn(f.runner.harness, "refresh").mockImplementation(() => {
    pushedAtRefresh.push(pushes().length - before);
  });
  await post("/improvements/apply", { items: [p, h2, h1].map(item) });
  await f.runner.improvements.idle();
  expect([
    [h1, h2, p].map(({ id }) => stateOf(id)[0]),
    pushes().length - before,
    pushedAtRefresh,
  ]).toEqual([["applied", "applied", "applied"], 2, [2]]);
});

it("（US-089）まとめた反映の途中でランナーが止まると、push する前の改善案は起動の後に失敗になり、もう一度チェックして反映できる", async () => {
  prepare();
  const harness = harnessRepository();
  const pushed = seed({ files: { "p.md": "P\n" }, createdAt: 1 });
  const waiting = seed({
    target: "harness",
    repository: harness,
    files: { "h.md": "H\n" },
    createdAt: 2,
  });
  f.git.pushCommit(f.home, "main", pushed.headCommit);
  f.db.update(improvements).set({ state: "applying", appliedCommit: null }).run();
  f.db
    .update(improvements)
    .set({ appliedCommit: pushed.headCommit })
    .where(eq(improvements.id, pushed.id))
    .run();
  await f.restart();
  await f.runner.improvements.recover();
  expect([pushed, waiting].map(({ id }) => stateOf(id))).toEqual([
    ["applied", null],
    [
      "failed",
      "反映できませんでした: 反映の途中でランナーが止まりました。もう一度反映してください",
    ],
  ]);
  expect(await respond("/improvements/apply", { items: [item(waiting)] })).toEqual({
    status: 202,
    body: { state: "applying" },
  });
  await f.runner.improvements.idle();
  expect([stateOf(waiting.id), f.git.remoteHeadOf(harness, "main")]).toEqual([
    ["applied", null],
    waiting.headCommit,
  ]);
});

it("起動時の後始末でハーネスの改善案を反映済みに直したら、手元の clone を 1 回進めて、新しい版を 1 回だけ取り込む", async () => {
  const harness = harnessRepository();
  const h1 = seed({
    target: "harness",
    repository: harness,
    files: { "h1.md": "1\n" },
    createdAt: 1,
  });
  const h2 = seed({
    target: "harness",
    repository: harness,
    files: { "h2.md": "2\n" },
    createdAt: 2,
  });
  const stacked = f.git.commitObject(h1.headCommit, "改善案 h2", { "h2.md": "2\n" });
  f.git.pushCommit(harness, "main", stacked);
  f.db.update(improvements).set({ state: "applying" }).run();
  f.db.update(improvements).set({ appliedCommit: stacked }).where(eq(improvements.id, h2.id)).run();
  await f.restart();
  const refresh = vi.spyOn(f.runner.harness, "refresh").mockImplementation(() => {});
  const before = f.git.calls.length;
  await f.runner.improvements.recover();
  expect([
    [h1, h2].map(({ id }) => stateOf(id)[0]),
    f.git.calls.slice(before).filter((call) => call.method === "improvement.fastForward").length,
    f.git.branchHead(harness, "main"),
    refresh.mock.calls.length,
  ]).toEqual([["applied", "applied"], 1, stacked, 1]);
});

it("まとめた反映の処理が予期しない例外で止まったら、既定ブランチに入った改善案は反映済みにし、入っていない改善案はほかの組も含めて失敗にする", async () => {
  prepare();
  const harness = harnessRepository();
  const h = seed({
    target: "harness",
    repository: harness,
    files: { "h.md": "H\n" },
    createdAt: 1,
  });
  const p = seed({ files: { "p.md": "P\n" }, createdAt: 2 });
  f.git.after("improvement.push", (path) => {
    if (path === harness) throw new Error("予期しない失敗");
  });
  await post("/improvements/apply", { items: [p, h].map(item) });
  await f.runner.improvements.idle();
  expect([h, p].map(({ id }) => stateOf(id))).toEqual([
    ["applied", null],
    ["failed", "反映できませんでした: 反映の処理が失敗しました。"],
  ]);
});

it("まとめた反映の要求は、無い改善案があれば 404 で、反映できない改善案があれば理由ごとの件数を添えた 409 で断り、どの改善案も反映中にしない", async () => {
  prepare();
  const open = seed({ files: { "a.md": "A\n" }, createdAt: 1 });
  const changed = seed({ files: { "b.md": "B\n" }, createdAt: 2 });
  const applied = seed({ files: { "c.md": "C\n" }, createdAt: 3 });
  const removed = seed({ files: { "d.md": "D\n" }, createdAt: 4 });
  f.db.update(improvements).set({ state: "applied" }).where(eq(improvements.id, applied.id)).run();
  expect(
    await respond("/improvements/apply", {
      items: [item(open), { id: "missing", headCommit: "x" }],
    }),
  ).toEqual({
    status: 404,
    body: {
      error: {
        code: "not_found",
        message: "改善案が見つかりません。",
        details: { ids: ["missing"] },
      },
    },
  });
  f.db
    .insert(projects)
    .values({
      ...f.db.select().from(projects).where(eq(projects.id, "p")).get()!,
      id: "gone",
      name: "消した",
      path: join(f.home, "gone"),
      removedAt: 1,
    })
    .run();
  f.db.update(improvements).set({ projectId: "gone" }).where(eq(improvements.id, removed.id)).run();
  const regenerating = seed({ files: { "e.md": "E\n" }, createdAt: 5 });
  const held = hold("improvement_files");
  await post(`/improvements/${regenerating.id}/regenerate`, { note: "例を足して" });
  expect(
    await respond("/improvements/apply", {
      items: [
        item(open),
        { ...item(changed), headCommit: "old" },
        item(applied),
        item(removed),
        item(regenerating),
      ],
    }),
  ).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message:
          "2 件は、ほかの操作で変わりました。1 件は作り直しています。できるまで待ってください。1 件は、直す先のプロジェクトの登録を解除しています。チェックを外したので、確かめてもう一度反映してください",
        details: { ids: [changed.id, applied.id, removed.id, regenerating.id] },
      },
    },
  });
  held.release();
  await f.runner.improvements.idle();
  expect([open, changed, removed].map(({ id }) => stateOf(id)[0])).toEqual([
    "open",
    "open",
    "open",
  ]);
});
