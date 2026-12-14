import { eq } from "drizzle-orm";
import { err, ok } from "neverthrow";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { issueFixture } from "../../../server/modules/issue/test-support";
import {
  conversationEvents,
  conversations,
  improvements,
  issueEvents,
  issues,
  lessonCandidates,
  lessons,
  projects,
  settings,
} from "../../../shared/db/schema";
import { newIssue } from "../../../shared/issue/rules";
import type { WatchResult } from "../../../shared/api/improvements";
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
const f = issueFixture({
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
    revertsId: null,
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
    state: "open",
    appliedCommit: null,
    appliedAt: null,
    strength: null,
    rejectReason: null,
    revisionNote: null,
    replacedBy: null,
    error: null,
    watchResult: null,
    regeneratingSince: null,
    createdAt: at,
    updatedAt: at,
  });
  const head = f.git.commits.get(row!.headCommit)!;
  expect([head.parents, head.files["docs/rule.md"], head.message]).toEqual([
    [base],
    "# 規約\n- 既存\n- 索引を確かめる\n",
    `${proposal.title}\n\n${proposal.body}\n\nLesson: L\n`,
  ]);
  expect(f.git.branchHead(f.home, row!.branch)).toBe(row!.headCommit);
  expect(f.git.worktreePaths(f.home)).toEqual([f.home]);
  expect(complete.mock.calls.map(([p]) => [p.purpose, p.provider, p.model])).toEqual([
    ["improvement_files", "claude", "large"],
    ["improvement_edits", "claude", "large"],
  ]);
  await f.waitNotice(() =>
    f.notices.some((notice) => notice.kind === "improvement" && notice.improvement_id === row!.id),
  );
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
  const rejected = await respond(`/improvements/${first!.id}/reject`, { reason: null });
  expect([failed, rejected]).toEqual([
    {
      status: 500,
      body: {
        error: {
          code: "internal",
          message: "会話の操作に失敗しました。もう一度操作してください。",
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
  expect(f.git.branchHead(f.home, row!.branch)).toBeNull();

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
      ? ok({ text: JSON.stringify(broken), inputTokens: 0, outputTokens: 0 })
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

it("（US-089）急ぎの回でまとめられた教訓が改善案の対象なら、その回で改善案ができる", async () => {
  prepare();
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
    [created[0]!.id, "add", "open"],
  ]);
});

it("反映から 7 日たって戻す案を作れなかった改善案は、次の毎日の回で戻す案を作り直し、理由を消す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  await post(`/improvements/${row!.id}/apply`, { headCommit: row!.headCommit });
  await f.runner.improvements.idle();
  const worsened = [{ metric: "designQuality.rejection", before: 0.1, after: 0.3 }];
  const watch: WatchResult = { judgedAt: 1, worsened, revertError: "前の失敗", note: null };
  f.db
    .update(improvements)
    .set({ appliedAt: f.runner.runtime.options.clock.now() - 8 * 86_400_000, watchResult: watch })
    .run();
  await nextDaily();
  const [applied, revert] = rows();
  expect([
    applied!.watchResult,
    revert!.kind,
    revert!.revertsId,
    revert!.title,
    revert!.body,
  ]).toEqual([
    { ...watch, revertError: null },
    "revert",
    row!.id,
    `反映を戻す: ${proposal.title}`,
    "- 設計の差し戻しの割合: 10% → 30%",
  ]);
  expect(f.git.commits.get(revert!.headCommit)!.files["docs/rule.md"]).toBe(original);

  await post(`/improvements/${revert!.id}/apply`, { headCommit: revert!.headCommit });
  await f.runner.improvements.idle();
  const reverted = rows().find((item) => item.id === revert!.id)!;
  expect([reverted.state, rows()[0]!.state]).toEqual(["applied", "applied"]);
  expect([lessonRow().appliedAt, lessonRow().strength, lessonRow().dismissedAt]).toEqual([
    null,
    "none",
    reverted.appliedAt,
  ]);
});

it("戻す改善案を却下しても、教訓は変えず、反映した改善はそのまま残る", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  await post(`/improvements/${row!.id}/apply`, { headCommit: row!.headCommit });
  await f.runner.improvements.idle();
  const before = lessonRow();
  f.db
    .insert(improvements)
    .values({ ...rows()[0]!, id: "revert", kind: "revert", revertsId: row!.id, state: "open" })
    .run();
  expect(await respond("/improvements/revert/reject", { reason: null })).toEqual({
    status: 200,
    body: { state: "rejected" },
  });
  expect([lessonRow(), rows()[0]!.state]).toEqual([before, "applied"]);
});

it("反映から 14 日たっても比べられる指標が無ければ、見張りの結果に件数がそろわなかったと書く", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  await post(`/improvements/${row!.id}/apply`, { headCommit: row!.headCommit });
  await f.runner.improvements.idle();
  const appliedAt = f.runner.runtime.options.clock.now() - 14 * 86_400_000;
  f.db.update(improvements).set({ appliedAt }).run();
  const at = await nextDaily();
  expect([rows()[0]!.watchResult, rows()]).toEqual([
    { judgedAt: at, worsened: [], revertError: null, note: "比べられる件数がそろいませんでした" },
    [expect.objectContaining({ id: row!.id })],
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
      ? ok({ text: '["credentials_found","project_clear"]', inputTokens: 0, outputTokens: 0 })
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

let issueNumber = 0;
function attempts(projectId: string, at: number, parked: boolean) {
  for (let index = 0; index < 10; index++) {
    const id = `${projectId}-${at}-${index}`;
    f.db
      .insert(issues)
      .values(newIssue(id, projectId, ++issueNumber, at, false))
      .run();
    const start = { from: "draft", to: "triage", cause: "confirm", stopReason: null, detail: null };
    const stop = {
      from: "triage",
      to: "stopped",
      cause: "agent_question",
      stopReason: "question",
      detail: "質問",
    };
    f.db
      .insert(issueEvents)
      .values([
        { issueId: id, seq: 1, type: "state_changed", payload: start, createdAt: at },
        ...(parked
          ? [{ issueId: id, seq: 2, type: "state_changed", payload: stop, createdAt: at + 1 }]
          : []),
      ])
      .run();
    f.db
      .insert(conversations)
      .values({ id: `${id}-triage`, projectId, kind: "triage", issueId: id, cwd: f.home })
      .run();
    f.db
      .insert(conversationEvents)
      .values({
        conversationId: `${id}-triage`,
        seq: 1,
        type: "turn_end",
        payload: {
          subtype: "success",
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
          cost_usd: 0,
          duration_ms: 1,
          permission_denials: 0,
        },
        createdAt: at + 2,
      })
      .run();
  }
}
async function appliedEightDaysAgo() {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  await post(`/improvements/${row!.id}/apply`, { headCommit: row!.headCommit });
  await f.runner.improvements.idle();
  const appliedAt = f.runner.runtime.options.clock.now() - 8 * 86_400_000;
  f.db.update(improvements).set({ appliedAt }).run();
  return appliedAt;
}

it("反映の後の 7 日に止まった割合が前の 7 日より悪くなると、戻す改善案ができる", async () => {
  const appliedAt = await appliedEightDaysAgo();
  attempts("p", appliedAt - 86_400_000, false);
  attempts("p", appliedAt + 86_400_000, true);
  await nextDaily();
  expect(rows().map((row) => [row.kind, row.body])).toEqual([
    ["add", proposal.body],
    ["revert", "- 人に判断を任せて止まった割合: 0% → 100%"],
  ]);
});

it("反映した戻す改善案は、反映の後の指標が悪くなっても見張らず、戻す改善案を作らない", async () => {
  const appliedAt = await appliedEightDaysAgo();
  f.db.update(improvements).set({ kind: "revert", revertsId: "earlier" }).run();
  attempts("p", appliedAt - 86_400_000, false);
  attempts("p", appliedAt + 86_400_000, true);
  const before = rows();
  await nextDaily();
  expect(rows()).toEqual(before);
});

it("回の見張る手順は、反映した改善案の数を全件数として回の進み具合に書く", async () => {
  const appliedAt = await appliedEightDaysAgo();
  attempts("p", appliedAt - 86_400_000, false);
  attempts("p", appliedAt + 86_400_000, true);
  const progress: unknown[] = [];
  f.git.before("improvement.addWorkspace", () => {
    const state = f.db.select().from(settings).where(eq(settings.key, "improvement_state")).get();
    progress.push((state!.value as { progress: unknown }).progress);
  });
  await nextDaily();
  expect(progress).toEqual([{ step: "watch", done: 0, total: 1 }]);
});

it("見張りは直す先のプロジェクトの指標だけで比べ、別のプロジェクトだけが悪くなっても戻す改善案を作らない", async () => {
  f.db
    .insert(projects)
    .values({
      workspaceId: "w",
      id: "q",
      name: "注文",
      path: join(f.home, "q"),
      defaultBranch: "main",
    })
    .run();
  const appliedAt = await appliedEightDaysAgo();
  attempts("p", appliedAt - 86_400_000, false);
  attempts("p", appliedAt + 86_400_000, false);
  attempts("q", appliedAt - 86_400_000, false);
  attempts("q", appliedAt + 86_400_000, true);
  const at = await nextDaily();
  expect(rows().map((row) => [row.kind, row.watchResult])).toEqual([
    ["add", { judgedAt: at, worsened: [], revertError: null, note: null }],
  ]);
});
