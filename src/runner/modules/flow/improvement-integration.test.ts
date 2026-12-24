import { eq } from "drizzle-orm";
import { err, ok, type Result } from "neverthrow";
import { join } from "node:path";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { completion } from "../../../test/completion";
import { flowFixture } from "../../../test/fixture/flow-fixture";
import { ScriptedGh } from "../../../shared/gh/scripted-gh";
import type { GhRunner } from "../../../shared/gh/gh-runner";
import type { GhScript } from "../../../shared/gh-script";
import { createImprovementGitHub } from "./adapter/improvement-github";
import {
  conversationEvents,
  conversations,
  improvementApplyRuns,
  improvementComments,
  improvementFailureMessages,
  improvementItems,
  improvementLessons,
  improvements,
  lessonCandidates,
  lessonScans,
  lessons,
  projects,
  settings,
} from "../../../shared/db/schema";
import type { ImprovementGitHub } from "./domain/improvement-github-port";
import { defaultCriteria } from "./domain/improvements";
import type { CompleteError, Completion } from "../conversation/domain/agent-port";
import type { HarnessBuild } from "./domain/harness-build-port";

const proposal = {
  title: "設計の規約に索引の確認を足す",
  body: "検索を足す設計で索引を確かめる手順を足す。",
  loosensVerification: false,
  justification: null,
  edits: [
    { path: "docs/rule.md", op: "replace", old: "- 既存\n", new: "- 既存\n- 索引を確かめる\n" },
  ],
};
const original = "# 規約\n- 既存\n";
const harnessProposal = {
  ...proposal,
  edits: [
    {
      path: "harness/guidelines/core/rule.md",
      op: "replace",
      old: "- 既存\n",
      new: "- 既存\n- 索引を確かめる\n",
    },
  ],
};

function defaultGithub() {
  const state: {
    impl: ImprovementGitHub;
  } = { impl: undefined as never };
  const impl: ImprovementGitHub = {
    openPullRequest: vi.fn(async () => ok(null)),
    createPullRequest: vi.fn(async () => ok({ number: 7, url: "https://github.com/o/r/pull/7" })),
    viewPullRequest: vi.fn(async () =>
      ok({
        state: "open" as const,
        headRefOid: null,
        checks: "none" as const,
        failedChecks: [],
        mergeCommit: null,
      }),
    ),
    mergePullRequest: vi.fn(async () => ok(undefined)),
    mergedPullRequest: vi.fn(async () => ok(null)),
  };
  state.impl = impl;
  return state;
}
const github = defaultGithub();
const githubPort: ImprovementGitHub = {
  openPullRequest: (repositoryPath, branch) => github.impl.openPullRequest(repositoryPath, branch),
  createPullRequest: (repositoryPath, input) =>
    github.impl.createPullRequest(repositoryPath, input),
  viewPullRequest: (repositoryPath, pr) => github.impl.viewPullRequest(repositoryPath, pr),
  mergePullRequest: (repositoryPath, input) => github.impl.mergePullRequest(repositoryPath, input),
  mergedPullRequest: (repositoryPath, branch) =>
    github.impl.mergedPullRequest(repositoryPath, branch),
};

const harnessBuild = { build: vi.fn<HarnessBuild["build"]>(async () => ok(undefined)) };
const f = flowFixture(
  {
    rules: [],
    fallback: [{ hold: true }],
    completions: [
      {
        purpose: "improvement_group",
        match: "並列の確認",
        text: JSON.stringify(["L1", "L2", "L3"].map((id) => ({ op: "create", lessons: [id] }))),
      },
      {
        purpose: "improvement_files",
        match: "並列の確認",
        text: JSON.stringify(["docs/rule.md"]),
        hold: true,
      },
      {
        purpose: "improvement_group",
        match: "別の並列",
        text: JSON.stringify([{ op: "create", lessons: ["LQ"] }]),
        hold: true,
      },
      {
        purpose: "improvement_files",
        match: "別の並列",
        text: JSON.stringify(["docs/rule.md"]),
      },
      { purpose: "improvement_edits", match: "並列の確認", text: JSON.stringify(proposal) },
      {
        purpose: "improvement_group",
        match: "同じファイル並列",
        text: JSON.stringify([
          { op: "create", lessons: ["L"] },
          { op: "create", lessons: ["M"] },
        ]),
      },
      {
        purpose: "improvement_files",
        match: "同じファイル並列",
        text: JSON.stringify(["docs/rule.md"]),
      },
      {
        purpose: "improvement_edits",
        match: "同じファイル並列",
        text: JSON.stringify(proposal),
        hold: true,
      },
      {
        purpose: "improvement_group",
        match: '"id":"L"',
        text: JSON.stringify([{ op: "create", lessons: ["L"] }]),
      },
      {
        purpose: "improvement_group",
        match: '"id":"H"',
        text: JSON.stringify([{ op: "create", lessons: ["H"] }]),
      },
      {
        purpose: "improvement_files",
        match: '"target":"harness"',
        text: JSON.stringify(["harness/guidelines/core/rule.md"]),
      },
      {
        purpose: "improvement_edits",
        match: '"target":"harness"',
        text: JSON.stringify(harnessProposal),
      },
      {
        purpose: "improvement_comment_files",
        match: '"target":"harness"',
        text: JSON.stringify(["harness/guidelines/core/rule.md"]),
      },
      {
        purpose: "improvement_comment_reply",
        match: '"target":"harness"',
        text: JSON.stringify({
          reply: "直しました",
          edits: null,
          title: null,
          body: null,
          loosensVerification: false,
          justification: null,
        }),
      },
      {
        purpose: "improvement_reapply_files",
        match: '"target":"harness"',
        text: JSON.stringify(["harness/guidelines/core/rule.md"]),
      },
      {
        purpose: "improvement_reapply_edits",
        match: '"target":"harness"',
        text: JSON.stringify({
          comment: "当て直した",
          loosensVerification: false,
          justification: null,
          edits: [
            {
              path: "harness/guidelines/core/rule.md",
              op: "replace",
              old: "# 規約\n- 既存\n",
              new: "# 規約\n- 既存\n- 索引を確かめる\n",
            },
          ],
        }),
      },
      {
        purpose: "improvement_failure_files",
        match: '"target":"harness"',
        text: JSON.stringify(["harness/guidelines/core/rule.md"]),
      },
      {
        purpose: "improvement_failure_reply",
        match: '"target":"harness"',
        text: JSON.stringify({
          reply: "原因を確認しました",
          edits: null,
          title: null,
          body: null,
          loosensVerification: false,
          justification: null,
        }),
      },
      { purpose: "improvement_files", match: ".", text: JSON.stringify(["docs/rule.md"]) },
      { purpose: "improvement_edits", match: ".", text: JSON.stringify(proposal) },
      { purpose: "harness_diff", match: ".", text: '["credentials_clear","project_clear"]' },
      { purpose: "improvement_comment_files", match: ".", text: JSON.stringify(["docs/rule.md"]) },
      {
        purpose: "improvement_comment_reply",
        match: ".",
        text: JSON.stringify({
          reply: "直しました",
          edits: null,
          title: null,
          body: null,
          loosensVerification: false,
          justification: null,
        }),
      },
      {
        purpose: "improvement_reapply_files",
        match: ".",
        text: JSON.stringify(["docs/rule.md"]),
      },
      {
        purpose: "improvement_reapply_edits",
        match: ".",
        text: JSON.stringify({
          comment: "当て直した",
          loosensVerification: false,
          justification: null,
          edits: [
            {
              path: "docs/rule.md",
              op: "replace",
              old: "# 規約\n- 既存\n",
              new: "# 規約\n- 既存\n- 索引を確かめる\n",
            },
          ],
        }),
      },
      {
        purpose: "improvement_failure_reply",
        match: ".",
        text: JSON.stringify({
          reply: "原因を確認しました",
          edits: null,
          title: null,
          body: null,
          loosensVerification: false,
          justification: null,
        }),
      },
      {
        purpose: "improvement_failure_files",
        match: ".",
        text: JSON.stringify(["docs/rule.md"]),
      },
      {
        purpose: "criteria_update",
        match: ".",
        text: JSON.stringify({ change: false }),
      },
    ],
  },
  {
    improvementGithub: githubPort,
    harnessBuild,
  },
);

beforeEach(() => {
  const fresh = defaultGithub();
  github.impl = fresh.impl;
  harnessBuild.build.mockReset();
  harnessBuild.build.mockImplementation(async () => ok(undefined));
  const store = f.db.select().from(settings).all();
  void store;
});

function setting(key: string, value: unknown) {
  f.db
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } })
    .run();
}
function setImprovementState() {
  setting("improvement_state", {
    lastStartedAt: null,
    lastFinishedAt: null,
    lastKind: null,
    lastFullStartedAt: f.runner.runtime.options.clock.now(),
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
  });
}
function prepare(path = f.home) {
  f.git.init(path, { files: { "docs/rule.md": original } });
  f.git.addRemote(path);
  setImprovementState();
}
function prepareHarness() {
  const harness = f.appRepository;
  f.git.commit(harness, "ハーネス", {
    "harness/skills/dev-spec/SKILL.md": "---\nname: dev-spec\ndescription: 設計\n---\n",
    "harness/guidelines/core/rule.md": original,
  });
  f.git.addRemote(harness);
  setImprovementState();
  return harness;
}
function evidence(
  lessonId: string,
  conversationId: string,
  occurredAt: number,
  statement = "検索を足す設計では索引を確かめる",
  projectId = "p",
) {
  f.db
    .insert(lessonCandidates)
    .values({
      id: `${lessonId}-${conversationId}`,
      conversationId,
      projectId,
      conversationStartedAt: occurredAt - 1,
      conversationTitle: conversationId,
      seqFrom: 1,
      seqTo: 2,
      occurredAt,
      kind: "missing_viewpoint",
      statement,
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
    })
    .run();
}
function lesson(
  id = "L",
  target: "project" | "harness" = "project",
  statement = "検索を足す設計では索引を確かめる",
  projectId = "p",
) {
  f.db
    .insert(lessons)
    .values({
      id,
      projectId: target === "project" ? projectId : null,
      kind: "missing_viewpoint",
      statement,
      appliesWhen: "検索を足すとき",
      ruleStatus: "absent",
      direction: "short",
      firstFailedStage: "design",
      target,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  evidence(id, "A", 10, statement, projectId);
  evidence(id, "B", 20, statement, projectId);
}
const rows = () => f.db.select().from(improvements).orderBy(improvements.createdAt).all();
const itemsOf = (improvementId: string) =>
  f.db
    .select()
    .from(improvementItems)
    .where(eq(improvementItems.improvementId, improvementId))
    .all();
const lessonRow = (id = "L") => f.db.select().from(lessons).where(eq(lessons.id, id)).get()!;
async function nextDaily() {
  const now = f.runner.runtime.options.clock.now();
  const four = new Date(now);
  four.setHours(4, 0, 0, 0);
  if (four.getTime() <= now) four.setDate(four.getDate() + 1);
  await f.advanceTo(four.getTime());
  await f.runner.lessons.idle();
  return four.getTime();
}
async function round() {
  f.runner.lessons.start();
  return nextDaily();
}
function seedConversation(id: string, closedAt: number, text = id) {
  f.db
    .insert(conversations)
    .values({ id, kind: "chat", projectId: "p", cwd: f.home, title: id, lastSeq: 3, closedAt })
    .run();
  f.db
    .insert(conversationEvents)
    .values([
      {
        conversationId: id,
        seq: 1,
        type: "user_message",
        payload: { text, images: [], origin: "developer" },
        createdAt: closedAt * 10,
      },
      {
        conversationId: id,
        seq: 2,
        type: "assistant_text",
        payload: { text: "確認", parent_tool_use_id: null },
        createdAt: closedAt * 10 + 1,
      },
      {
        conversationId: id,
        seq: 3,
        type: "turn_end",
        payload: {
          subtype: "success",
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
          cost_usd: 0,
          duration_ms: 0,
          permission_denials: 0,
        },
        createdAt: closedAt * 10 + 2,
      },
    ])
    .run();
}
function nextFourFrom(at: number) {
  const four = new Date(at);
  four.setHours(4, 0, 0, 0);
  if (four.getTime() <= at) four.setDate(four.getDate() + 1);
  return four.getTime();
}
const post = (path: string, body?: unknown) => f.link.forward("POST", path, body);
async function respond(path: string, body?: unknown) {
  const response = await post(path, body);
  return { status: response.status, body: await response.json() };
}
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
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const appRepository = () => join(f.home, "app");
const improvementState = () =>
  f.db.select().from(settings).where(eq(settings.key, "improvement_state")).get()?.value as
    | { lastError: string | null; criteriaCheckedAt: number | null; lastKind: string | null }
    | undefined;

it("（US-089）改善案の対象になった教訓があると、次の毎日の回で組分け・差分を行い、変更の単位を持つ改善案ができる", async () => {
  prepare();
  lesson();
  const complete = vi.spyOn(f.agent, "complete");
  const at = await round();
  const [row] = rows();
  const base = f.git.remoteHeadOf(f.home, "main")!;
  expect({
    source: row!.source,
    target: row!.target,
    projectId: row!.projectId,
    repositoryPath: row!.repositoryPath,
    defaultBranch: row!.defaultBranch,
    branch: row!.branch,
    baseCommit: row!.baseCommit,
    headCommit: row!.headCommit,
    title: row!.title,
    body: row!.body,
    state: row!.state,
    createdAt: row!.createdAt,
  }).toEqual({
    source: "lessons",
    target: "project",
    projectId: "p",
    repositoryPath: f.home,
    defaultBranch: "main",
    branch: `mantra/improve-${row!.id}`,
    baseCommit: base,
    headCommit: expect.any(String),
    title: proposal.title,
    body: proposal.body,
    state: "open",
    createdAt: at,
  });
  expect(
    f.db
      .select({ lessonId: improvementLessons.lessonId })
      .from(improvementLessons)
      .where(eq(improvementLessons.improvementId, row!.id))
      .all(),
  ).toEqual([{ lessonId: "L" }]);
  expect(itemsOf(row!.id).map((item) => [item.path, item.state])).toEqual([
    ["docs/rule.md", "open"],
  ]);
  const head = f.git.commits.get(row!.headCommit!)!;
  expect([head.parents, head.files["docs/rule.md"], head.message]).toEqual([
    [base],
    "# 規約\n- 既存\n- 索引を確かめる\n",
    `${proposal.title}\n\n${proposal.body}\n\nLesson: L\n`,
  ]);
  expect(f.git.branchHead(f.home, row!.branch!)).toBe(row!.headCommit);
  expect(complete.mock.calls.map(([p]) => p.purpose)).toEqual([
    "improvement_group",
    "improvement_files",
    "improvement_edits",
  ]);
  expect(f.git.worktreePaths(f.home)).toEqual([f.home]);
});

it("組分けで重複と判定された教訓は、案を作らず根拠を重複の相手の教訓へ移してまとめる", async () => {
  prepare();
  lesson("L");
  f.db
    .insert(lessons)
    .values({
      id: "B",
      projectId: "p",
      kind: "missing_viewpoint",
      statement: "既存の教訓",
      appliesWhen: "検索を足すとき",
      ruleStatus: "absent",
      direction: "short",
      firstFailedStage: "design",
      target: "project",
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  f.db
    .insert(improvements)
    .values({
      id: "imp-busy",
      source: "lessons",
      target: "project",
      projectId: "p",
      repositoryPath: f.home,
      defaultBranch: "main",
      branch: "mantra/improve-imp-busy",
      baseCommit: "b",
      headCommit: "h",
      title: "返信中の案",
      body: "",
      loosensVerification: false,
      justification: null,
      judgments: null,
      state: "open",
      appliedCommit: null,
      appliedAt: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  f.db.insert(improvementLessons).values({ improvementId: "imp-busy", lessonId: "B" }).run();
  f.db
    .insert(improvementItems)
    .values({
      id: "busy-item",
      improvementId: "imp-busy",
      path: "docs/rule.md",
      state: "open",
      rejectReason: null,
      replyingSince: 1,
      conflictResolved: false,
      error: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_group")
      return ok(
        completion(
          JSON.stringify([
            {
              op: "skip",
              lesson: "L",
              skip: "duplicate",
              duplicateOf: "B",
              path: null,
              reason: "同じ",
            },
          ]),
        ),
      );
    return ok(completion("[]"));
  });
  await round();
  expect(rows().map((row) => row.id)).toEqual(["imp-busy"]);
  expect(lessonRow("L").mergedInto).toBe("B");
  expect(
    f.db
      .select({ lessonId: lessonCandidates.lessonId })
      .from(lessonCandidates)
      .where(eq(lessonCandidates.lessonId, "B"))
      .all(),
  ).toHaveLength(2);
});

it("改善案を作る基準を見直す必要があるときは基準を直す改善案を作り、反映すると CI を通って merge される", async () => {
  prepare();
  lesson();
  await round();
  const [created] = rows();
  const item = itemsOf(created!.id)[0]!;
  expect(await respond(`/improvement-items/${item.id}/reject`, { reason: "規則が重なる" })).toEqual(
    { status: 200, body: { state: "rejected" } },
  );
  expect(rows()[0]!.state).toBe("rejected");
  expect(lessonRow().dismissedAt).not.toBeNull();

  const now = f.runner.runtime.options.clock.now();
  setting("improvement_state", {
    lastStartedAt: null,
    lastFinishedAt: null,
    lastKind: null,
    lastFullStartedAt: now,
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
  });
  const criteriaProposal = {
    change: true,
    title: "基準を直す",
    body: "却下の理由を反映する。",
    edits: [
      {
        path: "docs/improvement-criteria.md",
        op: "replace",
        old: "## 改善案を作る基準",
        new: "## 改善案を作る基準 (直した)",
      },
    ],
  };
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "criteria_update")
      return ok(completion(JSON.stringify(criteriaProposal)));
    return complete(params);
  });
  f.db.update(lessons).set({ dismissedAt: null }).where(eq(lessons.id, "L")).run();
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  const criteria = rows().find((row) => row.source === "criteria")!;
  expect({
    target: criteria.target,
    projectId: criteria.projectId,
    repositoryPath: criteria.repositoryPath,
    state: criteria.state,
    judgments: criteria.judgments?.map((judgment) => judgment.reason),
  }).toEqual({
    target: "app",
    projectId: null,
    repositoryPath: appRepository(),
    state: "open",
    judgments: ["規則が重なる"],
  });
  expect(itemsOf(criteria.id).map((entry) => entry.path)).toEqual(["docs/improvement-criteria.md"]);
  expect(
    (
      f.db.select().from(settings).where(eq(settings.key, "improvement_state")).get()!.value as {
        criteriaCheckedAt: number | null;
      }
    ).criteriaCheckedAt,
  ).not.toBeNull();

  f.git.addRemote(appRepository());
  let merged = false;
  const pushedHead = () =>
    (f.git.calls.filter((call) => call.method === "improvement.pushBranch").at(-1)?.args[2] as
      | string
      | undefined) ?? null;
  github.impl = {
    ...defaultGithub().impl,
    openPullRequest: vi.fn(async () => ok(null)),
    createPullRequest: vi.fn(async () => ok({ number: 9, url: "https://github.com/o/app/pull/9" })),
    viewPullRequest: vi.fn(async () =>
      ok({
        state: merged ? ("merged" as const) : ("open" as const),
        headRefOid: pushedHead(),
        checks: "passed" as const,
        failedChecks: [],
        mergeCommit: merged ? "merge-commit-sha" : null,
      }),
    ),
    mergePullRequest: vi.fn(async () => {
      merged = true;
      const head = pushedHead();
      if (head) f.git.pushCommit(appRepository(), "main", head);
      return ok(undefined);
    }),
    mergedPullRequest: vi.fn(async () => ok("merge-commit-sha")),
  };
  const criteriaItem = itemsOf(criteria.id)[0]!;
  expect(await respond(`/improvement-items/${criteriaItem.id}/adopt`, { adopted: true })).toEqual({
    status: 200,
    body: { state: "adopted" },
  });
  expect(
    await respond("/improvements/apply", {
      items: [{ itemId: criteriaItem.id, headCommit: criteria.headCommit }],
    }),
  ).toMatchObject({ status: 202, body: { state: "applying" } });
  await f.runner.improvements.idle();
  const after = rows().find((row) => row.id === criteria.id)!;
  expect([after.state, after.appliedCommit]).toEqual(["applied", "merge-commit-sha"]);
  lesson("M");
  const prompts: { purpose: string; prompt: string }[] = [];
  const roundComplete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    prompts.push({ purpose: params.purpose, prompt: params.prompt });
    if (params.purpose === "improvement_group")
      return ok(completion(JSON.stringify([{ op: "create", lessons: ["M"] }])));
    if (params.purpose === "improvement_files")
      return ok(completion(JSON.stringify(["docs/rule.md"])));
    if (params.purpose === "improvement_edits") return ok(completion(JSON.stringify(proposal)));
    if (params.purpose === "criteria_update")
      return ok(completion(JSON.stringify({ change: false })));
    return roundComplete(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(prompts.find((entry) => entry.purpose === "improvement_group")!.prompt).toContain(
    "## 改善案を作る基準 (直した)",
  );
  expect(prompts.find((entry) => entry.purpose === "improvement_files")!.prompt).toContain(
    "## 改善案を作る基準 (直した)",
  );
});

it("改善案を作る基準を見直すときは、作業場所の基準の全文に edits を当ててコミットし、50,000 文字より後ろを切り捨てない", async () => {
  prepare();
  lesson();
  await round();
  const [created] = rows();
  const item = itemsOf(created!.id)[0]!;
  await respond(`/improvement-items/${item.id}/reject`, { reason: "規則が重なる" });
  const now = f.runner.runtime.options.clock.now();
  setting("improvement_state", {
    lastStartedAt: null,
    lastFinishedAt: null,
    lastKind: null,
    lastFullStartedAt: now,
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
  });
  const longCriteria = `${defaultCriteria}\n${"x".repeat(60_000)}\n末尾の印\n`;
  f.git.commit(appRepository(), "基準を長くする", {
    "docs/improvement-criteria.md": longCriteria,
  });
  const criteriaProposal = {
    change: true,
    title: "基準を直す",
    body: "却下の理由を反映する。",
    edits: [
      {
        path: "docs/improvement-criteria.md",
        op: "replace",
        old: "## 改善案を作る基準",
        new: "## 改善案を作る基準 (直した)",
      },
    ],
  };
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "criteria_update")
      return ok(completion(JSON.stringify(criteriaProposal)));
    return complete(params);
  });
  f.db.update(lessons).set({ dismissedAt: null }).where(eq(lessons.id, "L")).run();
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  const criteria = rows().find((row) => row.source === "criteria")!;
  expect(f.git.commits.get(criteria.headCommit!)!.files["docs/improvement-criteria.md"]).toBe(
    longCriteria.replace("## 改善案を作る基準", "## 改善案を作る基準 (直した)"),
  );
});

it("基準を見直す edits が今の基準のファイルにちょうど 1 回現れないときは、上書きせずに失敗として扱い criteriaCheckedAt を進めない", async () => {
  prepare();
  lesson();
  await round();
  const [created] = rows();
  const item = itemsOf(created!.id)[0]!;
  await respond(`/improvement-items/${item.id}/reject`, { reason: "規則が重なる" });
  const now = f.runner.runtime.options.clock.now();
  setting("improvement_state", {
    lastStartedAt: null,
    lastFinishedAt: null,
    lastKind: null,
    lastFullStartedAt: now,
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
  });
  const changedCriteria = `${defaultCriteria}\n## 改善案を作る基準\n`;
  const criteriaProposal = {
    change: true,
    title: "基準を直す",
    body: "却下の理由を反映する。",
    edits: [
      {
        path: "docs/improvement-criteria.md",
        op: "replace",
        old: "## 改善案を作る基準",
        new: "## 改善案を作る基準 (直した)",
      },
    ],
  };
  let changedHead = "";
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "criteria_update") {
      changedHead = f.git.commit(appRepository(), "基準を変える", {
        "docs/improvement-criteria.md": changedCriteria,
      });
      return ok(completion(JSON.stringify(criteriaProposal)));
    }
    return complete(params);
  });
  f.db.update(lessons).set({ dismissedAt: null }).where(eq(lessons.id, "L")).run();
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(rows().filter((row) => row.source === "criteria")).toEqual([]);
  expect(improvementState()!.criteriaCheckedAt).toBeNull();
  expect(improvementState()!.lastError).toContain("2 回現れます");
  expect(f.git.branchHead(appRepository(), "main")).toBe(changedHead);
  expect(f.git.commits.get(changedHead)!.files["docs/improvement-criteria.md"]).toBe(
    changedCriteria,
  );
});

it("採用した変更の単位をまとめて反映すると、既定ブランチへ push され、改善案と教訓が反映済みになり、ハーネスは取得し直す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  expect(await respond(`/improvement-items/${item.id}/adopt`, { adopted: true })).toEqual({
    status: 200,
    body: { state: "adopted" },
  });
  expect(
    await respond("/improvements/apply", {
      items: [{ itemId: item.id, headCommit: row!.headCommit }],
    }),
  ).toEqual({ status: 202, body: { runId: expect.any(String), state: "applying" } });
  await f.runner.improvements.idle();
  const applied = rows()[0]!;
  const pushed = f.git.remoteHeadOf(f.home, "main")!;
  expect([applied.state, applied.appliedCommit, pushed]).toEqual([
    "applied",
    pushed,
    applied.headCommit,
  ]);
  expect(itemsOf(row!.id).map((entry) => entry.state)).toEqual(["applied"]);
  expect([lessonRow().appliedAt, lessonRow().strength]).not.toEqual([null, "none"]);
  expect(f.git.branchHead(f.home, row!.branch!)).toBeNull();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect([run.state, run.appliedCount, run.failures]).toEqual(["done", 1, []]);
});

it("反映の途中で既定ブランチが進んだときは、差分が同じなら当て直して push し、失敗の理由を残さない", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  f.git.commitOnRemote(f.home, "main", "別の変更", { "other.md": "別\n" });
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  await post("/improvements/apply", {
    items: [{ itemId: item.id, headCommit: row!.headCommit }],
  });
  await f.runner.improvements.idle();
  const pushed = f.git.commits.get(f.git.remoteHeadOf(f.home, "main")!)!;
  expect([rows()[0]!.state, pushed.files["docs/rule.md"], pushed.files["other.md"]]).toEqual([
    "applied",
    "# 規約\n- 既存\n- 索引を確かめる\n",
    "別\n",
  ]);
});

it("当て直した差分が読んでいたものと変わるときは、反映せずに改善案と変更の単位を未判定に戻し、AI のコメントを足す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  f.git.commitOnRemote(f.home, "main", "同じ行", { "docs/rule.md": "# 規約\n- 既存\n- 別\n" });
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_reapply_edits")
      return ok(
        completion(
          JSON.stringify({
            comment: "衝突した箇所を直した",
            loosensVerification: false,
            justification: null,
            edits: [
              {
                path: "docs/rule.md",
                op: "replace",
                old: "# 規約\n- 既存\n- 別\n",
                new: "# 規約\n- 既存\n- 衝突を直した\n- 別\n- 索引を確かめる\n",
              },
            ],
          }),
        ),
      );
    return complete(params);
  });
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  await post("/improvements/apply", {
    items: [{ itemId: item.id, headCommit: row!.headCommit }],
  });
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  const afterItem = itemsOf(row!.id)[0]!;
  expect([after.state, afterItem.state, afterItem.conflictResolved, afterItem.error]).toEqual([
    "open",
    "open",
    true,
    "衝突した箇所を直した",
  ]);
  expect(f.git.remoteHeadOf(f.home, "main")).not.toBe(after.headCommit);
  expect(
    f.db
      .select()
      .from(improvementComments)
      .where(eq(improvementComments.itemId, item.id))
      .all()
      .map((comment) => [comment.author, comment.body, comment.changedDiff]),
  ).toEqual([["ai", "衝突した箇所を直した", true]]);
});

it("既定ブランチが大きく進んでも、当て直しの AI に渡す文は既定ブランチ全体の差分を含まない", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  f.git.commitOnRemote(f.home, "main", "無関係な大きな変更", {
    "docs/other.md": "X".repeat(300000) + "\n",
  });
  const complete = f.agent.complete.bind(f.agent);
  const prompts: { purpose: string; prompt: string }[] = [];
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    prompts.push({ purpose: params.purpose, prompt: params.prompt });
    return complete(params);
  });
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  await post("/improvements/apply", {
    items: [{ itemId: item.id, headCommit: row!.headCommit }],
  });
  await f.runner.improvements.idle();
  const reapply = prompts.filter(({ purpose }) =>
    ["improvement_reapply_files", "improvement_reapply_edits"].includes(purpose),
  );
  expect(reapply.map(({ purpose }) => purpose)).toEqual([
    "improvement_reapply_files",
    "improvement_reapply_edits",
  ]);
  for (const { prompt } of reapply) expect(prompt).not.toContain("X".repeat(100));
});

it("当て直しのために読むファイルを選ぶ AI の呼び出しに失敗したときは、当て直しの失敗の文を残す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  f.git.commitOnRemote(f.home, "main", "別の変更", { "other.md": "別\n" });
  const complete = f.runner.runtime.options.agent.complete.bind(f.runner.runtime.options.agent);
  vi.spyOn(f.runner.runtime.options.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_reapply_files")
      return err({ kind: "execution" as const, message: "Fireworks の実行に失敗しました。" });
    return complete(params);
  });
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  await post("/improvements/apply", {
    items: [{ itemId: item.id, headCommit: row!.headCommit }],
  });
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect(run.failures.map((failure) => failure.reason)).toEqual([
    "最新の内容に変更を当て直す AI の呼び出しに失敗しました。",
  ]);
});

it("push を拒まれたときは、変更の単位を採用済みに戻し、失敗の理由を反映の回に残す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  vi.spyOn(f.git, "push" as never);
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await post("/improvements/apply", {
    items: [{ itemId: item.id, headCommit: row!.headCommit }],
  });
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect([run.state, itemsOf(row!.id)[0]!.state, run.failures]).toEqual([
    "failed",
    "adopted",
    [
      {
        repository: "確認",
        path: null,
        range: null,
        itemId: null,
        reason: expect.stringContaining("push を拒まれました"),
      },
    ],
  ]);
  expect(run.threadId).toBe(run.id);
});

it("変更の単位にコメントすると AI が返信し、差分を直すと題と本文と差分が更新され、返信中は操作できない", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  const script = (
    f.agent as unknown as {
      script: { completions: { purpose: string; match?: string; text: string }[] };
    }
  ).script;
  const replyCompletion = script.completions.find(
    (c) => c.purpose === "improvement_comment_reply" && c.match === ".",
  )!;
  replyCompletion.text = JSON.stringify({
    reply: "直しました",
    edits: [
      {
        path: "docs/rule.md",
        op: "replace",
        old: "# 規約\n- 既存\n- 索引を確かめる\n",
        new: "# 規約\n- 既存\n- 索引を確かめる\n- 追加\n",
      },
    ],
    title: "新しい題",
    body: "新しい本文",
    loosensVerification: false,
    justification: null,
  });
  const { release } = hold("improvement_comment_reply");
  const submitted = await respond(`/improvement-items/${item.id}/comments`, { body: "追加して" });
  expect(submitted.status).toBe(202);
  expect(submitted.body).toEqual({
    comment: {
      id: expect.any(String),
      author: "developer",
      body: "追加して",
      changedDiff: false,
      failed: false,
      createdAt: expect.any(Number),
    },
  });
  expect(itemsOf(row!.id)[0]!.replyingSince).not.toBeNull();
  expect(await respond(`/improvement-items/${item.id}/adopt`, { adopted: true })).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "AI が返信しています。終わるまで待ってください" } },
  });
  expect(await respond(`/improvement-items/${item.id}/comments`, { body: "追加で" })).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "AI が返信しています。終わるまで待ってください" } },
  });
  expect(await respond(`/improvement-items/${item.id}/reject`, { reason: "不要" })).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "AI が返信しています。終わるまで待ってください" } },
  });
  expect(
    f.db
      .select()
      .from(improvementComments)
      .where(eq(improvementComments.itemId, item.id))
      .all()
      .map((comment) => comment.author),
  ).toEqual(["developer"]);
  release();
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  const afterItem = itemsOf(row!.id)[0]!;
  expect([afterItem.replyingSince, afterItem.state, after.title, after.body]).toEqual([
    null,
    "open",
    "新しい題",
    "新しい本文",
  ]);
  expect(after.headCommit).not.toBe(row!.headCommit);
  expect(
    f.db
      .select()
      .from(improvementComments)
      .where(eq(improvementComments.itemId, item.id))
      .all()
      .map((comment) => [comment.author, comment.body, comment.changedDiff, comment.failed]),
  ).toEqual([
    ["developer", "追加して", false, false],
    ["ai", "直しました", true, false],
  ]);
});

it("変更の単位を理由を書いて却下すると画面から消え、最後の変更の単位なら改善案は却下されて教訓が対象から外れる", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  expect(await respond(`/improvement-items/${item.id}/reject`, { reason: "要らない" })).toEqual({
    status: 200,
    body: { state: "rejected" },
  });
  expect(rows()[0]!.state).toBe("rejected");
  expect(itemsOf(row!.id)[0]!.rejectReason).toBe("要らない");
  expect(lessonRow().dismissedAt).not.toBeNull();
});

it("反映に失敗したときの AI との会話は、差分を直すと変更の単位を未判定に戻し、やり直しても同じスレッドに積む", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await post("/improvements/apply", {
    items: [{ itemId: item.id, headCommit: row!.headCommit }],
  });
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_failure_reply")
      return ok(
        completion(
          JSON.stringify({
            reply: "直して提案しなおしました",
            edits: [
              {
                path: "docs/rule.md",
                op: "replace",
                old: "# 規約\n- 既存\n- 索引を確かめる\n",
                new: "# 規約\n- 既存\n- 索引を確かめる\n- 失敗を直した\n",
              },
            ],
            title: null,
            body: null,
            loosensVerification: false,
            justification: null,
          }),
        ),
      );
    return complete(params);
  });
  const submitted = await respond(`/improvements/apply/${run.id}/messages`, {
    body: "直して",
  });
  expect(submitted.status).toBe(202);
  await f.runner.improvements.idle();
  const afterRow = rows()[0]!;
  const afterItem = itemsOf(row!.id)[0]!;
  expect([afterRow.state, afterItem.state, afterItem.conflictResolved]).toEqual([
    "open",
    "open",
    true,
  ]);
  expect(afterRow.headCommit).not.toBe(row!.headCommit);
  expect(
    f.db
      .select()
      .from(improvementFailureMessages)
      .where(eq(improvementFailureMessages.threadId, run.id))
      .all()
      .map((message) => [message.author, message.body, message.changedDiff]),
  ).toEqual([
    ["developer", "直して", false],
    ["ai", "直して提案しなおしました", true],
  ]);
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  f.git.failNext("improvement.push", "! [rejected] again");
  const retried = await respond("/improvements/apply", {
    items: [{ itemId: item.id, headCommit: afterRow.headCommit }],
    retryRunId: run.id,
  });
  expect(retried.status).toBe(202);
  await f.runner.improvements.idle();
  const retryRun = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect(retryRun.threadId).toBe(run.id);
  expect(
    f.db
      .select()
      .from(improvementFailureMessages)
      .where(eq(improvementFailureMessages.threadId, run.id))
      .all().length,
  ).toBeGreaterThanOrEqual(2);
});

it("ランナーを起動し直すと、返信中の印を消し、反映中の回が既定ブランチに入っていれば反映済み、入っていなければ採用済みに戻す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  await respond(`/improvements/apply`, {
    items: [{ itemId: item.id, headCommit: row!.headCommit }],
  });
  await f.runner.improvements.idle();
  const applied = rows()[0]!;
  f.db.update(improvements).set({ state: "applying" }).where(eq(improvements.id, row!.id)).run();
  f.db
    .update(improvementItems)
    .set({ state: "applying", replyingSince: 1 })
    .where(eq(improvementItems.id, item.id))
    .run();
  f.db.update(improvementApplyRuns).set({ state: "applying", finishedAt: null }).run();
  expect(applied.appliedCommit).not.toBeNull();
  await f.restart();
  await f.runner.improvements.recover();
  const recovered = rows()[0]!;
  expect(itemsOf(row!.id)[0]!.replyingSince).toBeNull();
  expect(recovered.state).toBe("applied");
  expect(f.db.select().from(improvementApplyRuns).all().at(-1)!.state).toBe("done");
});

it("起動時の後始末で、既定ブランチに入っていない反映中の改善案は、変更の単位を採用済みに戻して反映の回を失敗にする", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  f.db.update(improvements).set({ state: "applying" }).where(eq(improvements.id, row!.id)).run();
  f.db
    .update(improvementItems)
    .set({ state: "applying", replyingSince: 1 })
    .where(eq(improvementItems.id, item.id))
    .run();
  f.db
    .insert(improvementApplyRuns)
    .values({
      id: "run-lost",
      threadId: null,
      state: "applying",
      itemIds: [item.id],
      failures: [],
      appliedCount: 0,
      createdAt: 1,
      finishedAt: null,
    })
    .run();
  await f.restart();
  await f.runner.improvements.recover();
  const recoveredItem = itemsOf(row!.id)[0]!;
  const run = f.db
    .select()
    .from(improvementApplyRuns)
    .all()
    .find((entry) => entry.id === "run-lost")!;
  expect([
    recoveredItem.state,
    recoveredItem.replyingSince,
    rows()[0]!.state,
    run.state,
    run.failures.map((failure) => failure.reason),
  ]).toEqual([
    "adopted",
    null,
    "open",
    "failed",
    ["反映の途中でランナーが止まりました。もう一度反映してください"],
  ]);
  expect(
    f.runner.improvements
      .apply({
        items: [{ itemId: item.id, headCommit: row!.headCommit! }],
      })
      .isOk(),
  ).toBe(true);
  await f.runner.improvements.idle();
  expect([rows()[0]!.state, itemsOf(row!.id)[0]!.state]).toEqual(["applied", "applied"]);
});

it("起動時の後始末でハーネスの改善案を反映済みに直したら、手元の clone を 1 回進めて、新しい版を取り込む", async () => {
  const harness = prepareHarness();
  lesson("H", "harness");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  f.git.pushCommit(harness, "main", row!.headCommit);
  f.db.update(improvements).set({ state: "applying" }).where(eq(improvements.id, row!.id)).run();
  f.db
    .update(improvementItems)
    .set({ state: "applying" })
    .where(eq(improvementItems.id, item.id))
    .run();
  f.db
    .insert(improvementApplyRuns)
    .values({
      id: "run-landed",
      threadId: null,
      state: "applying",
      itemIds: [item.id],
      failures: [],
      appliedCount: 0,
      createdAt: 1,
      finishedAt: null,
    })
    .run();
  await f.restart();
  const before = f.git.calls.length;
  await f.runner.improvements.recover();
  expect([
    rows()[0]!.state,
    f.git.calls.slice(before).filter((call) => call.method === "improvement.fastForward").length,
    f.git.branchHead(harness, "main"),
    f.git.remoteHeadOf(harness, "main"),
  ]).toEqual(["applied", 1, row!.headCommit, row!.headCommit]);
});

it("起動時の後始末で手元の clone を進められないときは、変更の単位に注意を書く", async () => {
  const harness = prepareHarness();
  lesson("H", "harness");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  f.git.pushCommit(harness, "main", row!.headCommit);
  f.git.edit(harness, "memo.md");
  f.db.update(improvements).set({ state: "applying" }).where(eq(improvements.id, row!.id)).run();
  f.db
    .update(improvementItems)
    .set({ state: "applying" })
    .where(eq(improvementItems.id, item.id))
    .run();
  f.db
    .insert(improvementApplyRuns)
    .values({
      id: "run-stale",
      threadId: null,
      state: "applying",
      itemIds: [item.id],
      failures: [],
      appliedCount: 0,
      createdAt: 1,
      finishedAt: null,
    })
    .run();
  await f.restart();
  const local = f.git.branchHead(harness, "main");
  const before = f.git.calls.length;
  await f.runner.improvements.recover();
  expect([
    rows()[0]!.state,
    itemsOf(row!.id)[0]!.error,
    f.git.calls.slice(before).filter((call) => call.method === "improvement.fastForward").length,
    f.git.branchHead(harness, "main"),
    f.git.remoteHeadOf(harness, "main"),
  ]).toEqual([
    "applied",
    "手元の clone が古いので、新しいハーネスはまだ会話に使えません。手元で pull してください",
    1,
    local,
    row!.headCommit,
  ]);
});

it("ハーネスの改善案を反映すると、手元の clone を 1 回進め、進められないときは変更の単位に注意を書く", async () => {
  const harness = prepareHarness();
  lesson("H", "harness");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  const before = f.git.calls.length;
  await respond("/improvements/apply", {
    items: [{ itemId: item.id, headCommit: row!.headCommit }],
  });
  await f.runner.improvements.idle();
  expect([
    rows()[0]!.state,
    f.git.calls.slice(before).filter((call) => call.method === "improvement.fastForward").length,
    f.git.branchHead(harness, "main"),
    f.git.remoteHeadOf(harness, "main"),
  ]).toEqual(["applied", 1, f.git.remoteHeadOf(harness, "main"), rows()[0]!.appliedCommit]);
});

it("ハーネスの手元の clone に未コミットの変更があれば、反映済みにして、手元で pull するよう書く", async () => {
  const harness = prepareHarness();
  lesson("H", "harness");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  f.git.edit(harness, "memo.md");
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  await respond("/improvements/apply", {
    items: [{ itemId: item.id, headCommit: row!.headCommit }],
  });
  await f.runner.improvements.idle();
  expect([
    rows()[0]!.state,
    itemsOf(row!.id)[0]!.error,
    f.git.remoteHeadOf(harness, "main"),
  ]).toEqual([
    "applied",
    "手元の clone が古いので、新しいハーネスはまだ会話に使えません。手元で pull してください",
    rows()[0]!.appliedCommit,
  ]);
});

it("直す先のプロジェクトの登録を解除していたら、反映を 409 で断る", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  f.db.update(projects).set({ removedAt: 1 }).where(eq(projects.id, "p")).run();
  expect(
    await respond("/improvements/apply", {
      items: [{ itemId: item.id, headCommit: row!.headCommit }],
    }),
  ).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "直す先のプロジェクトの登録を解除しています。" } },
  });
});

it("ハーネスの改善案を反映すると、生成物を作り直して同じコミットに入れ、生成物は変更の単位にしない", async () => {
  const harness = prepareHarness();
  lesson("H", "harness");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  harnessBuild.build.mockImplementation(async (workspace) => {
    f.git.edit(workspace, "harness/codex-agents/generated.toml", "generated\n");
    return ok(undefined);
  });
  await respond("/improvements/apply", {
    items: [{ itemId: item.id, headCommit: row!.headCommit }],
  });
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect([after.state, f.git.remoteHeadOf(harness, "main")]).toEqual(["applied", after.headCommit]);
  expect(f.git.commits.get(after.headCommit!)!.files["harness/codex-agents/generated.toml"]).toBe(
    "generated\n",
  );
  expect(itemsOf(row!.id).map((entry) => entry.path)).toEqual(["harness/guidelines/core/rule.md"]);
});

it("ハーネスの生成物を作り直せないときは反映せず、失敗の理由を残す", async () => {
  const harness = prepareHarness();
  lesson("H", "harness");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  const beforeRemote = f.git.remoteHeadOf(harness, "main");
  harnessBuild.build.mockImplementationOnce(async () => err({ message: "生成に失敗" }));
  await respond("/improvements/apply", {
    items: [{ itemId: item.id, headCommit: row!.headCommit }],
  });
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect([
    rows()[0]!.state,
    itemsOf(row!.id)[0]!.state,
    run.failures.map((failure) => failure.reason),
    f.git.remoteHeadOf(harness, "main"),
  ]).toEqual([
    "open",
    "adopted",
    ["ハーネスの Codex 用のサブエージェントの定義を作り直せませんでした: 生成に失敗"],
    beforeRemote,
  ]);
});

it("ハーネスの改善案を反映すると、差分を検査してから push し、ハーネスを取得し直す", async () => {
  const harness = prepareHarness();
  lesson("H", "harness");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  const complete = vi.spyOn(f.agent, "complete");
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  await post("/improvements/apply", {
    items: [{ itemId: item.id, headCommit: row!.headCommit }],
  });
  await f.runner.improvements.idle();
  expect([rows()[0]!.state, f.git.remoteHeadOf(harness, "main")]).toEqual([
    "applied",
    rows()[0]!.headCommit,
  ]);
  expect(complete.mock.calls.some(([p]) => p.purpose === "harness_diff")).toBe(true);
});

it("反映の要求は、採用していない変更の単位や headCommit の違う変更の単位を断り、ほかの反映が動いているあいだも断る", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  expect(
    await respond("/improvements/apply", {
      items: [{ itemId: item.id, headCommit: row!.headCommit }],
    }),
  ).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "この変更の単位は操作できません。" } },
  });
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  expect(
    await respond("/improvements/apply", {
      items: [{ itemId: item.id, headCommit: "wrong" }],
    }),
  ).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "改善案が変わりました。読み直して、もう一度確かめてください",
      },
    },
  });
  expect(
    await respond("/improvements/apply", { items: [{ itemId: "none", headCommit: "x" }] }),
  ).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "変更の単位が見つかりません。" } },
  });
});
it("改善案の一部の変更の単位だけを採用して反映すると、残りの変更の単位は未判定のまま残り、次に採用してまとめて反映できる", async () => {
  f.git.init(f.home, { files: { "docs/rule.md": original, "guide.md": "G\n" } });
  f.git.addRemote(f.home);
  const base = f.git.remoteHeadOf(f.home, "main")!;
  const head = f.git.commitObject(base, "改善", {
    "docs/rule.md": "# 規約\n- 既存\n- 索引を確かめる\n",
    "guide.md": "G2\n",
  });
  f.git.branch(f.home, "mantra/improve-two", head);
  setting("improvement_state", {
    lastStartedAt: null,
    lastFinishedAt: null,
    lastKind: null,
    lastFullStartedAt: f.runner.runtime.options.clock.now(),
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
  });
  f.db
    .insert(improvements)
    .values({
      id: "two",
      source: "lessons",
      target: "project",
      projectId: "p",
      repositoryPath: f.home,
      defaultBranch: "main",
      branch: "mantra/improve-two",
      baseCommit: base,
      headCommit: head,
      title: "二つの変更",
      body: "",
      loosensVerification: false,
      justification: null,
      judgments: null,
      state: "open",
      appliedCommit: null,
      appliedAt: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  f.db
    .insert(improvementItems)
    .values([
      {
        id: "item-a",
        improvementId: "two",
        path: "docs/rule.md",
        state: "adopted",
        rejectReason: null,
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "item-b",
        improvementId: "two",
        path: "guide.md",
        state: "open",
        rejectReason: null,
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    .run();
  await respond("/improvements/apply", { items: [{ itemId: "item-a", headCommit: head }] });
  await f.runner.improvements.idle();
  expect(
    itemsOf("two")
      .map((item) => [item.id, item.state])
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
  ).toEqual([
    ["item-a", "applied"],
    ["item-b", "open"],
  ]);
  expect(rows().find((row) => row.id === "two")!.state).toBe("open");
  expect(f.git.branchHead(f.home, "mantra/improve-two")).toBe(head);
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_reapply_files")
      return ok(completion(JSON.stringify(["guide.md"])));
    if (params.purpose === "improvement_reapply_edits")
      return ok(
        completion(
          JSON.stringify({
            comment: "最新の内容に当て直した",
            loosensVerification: false,
            justification: null,
            edits: [{ path: "guide.md", op: "replace", old: "G\n", new: "G2\n" }],
          }),
        ),
      );
    return complete(params);
  });
  await respond("/improvement-items/item-b/adopt", { adopted: true });
  await respond("/improvements/apply", { items: [{ itemId: "item-b", headCommit: head }] });
  await f.runner.improvements.idle();
  expect(itemsOf("two").map((item) => item.state)).toEqual(["applied", "applied"]);
  expect(rows().find((row) => row.id === "two")!.state).toBe("applied");
  expect(f.git.branchHead(f.home, "mantra/improve-two")).toBeNull();
});

it("既存の open な改善案に教訓を attach すると、題と本文と差分を作り直し、教訓の対応とコメントを保つ", async () => {
  prepare();
  lesson("L");
  await round();
  const [existing] = rows();
  const [existingItem] = itemsOf(existing!.id);
  f.db
    .insert(improvementComments)
    .values({
      id: "c1",
      itemId: existingItem!.id,
      author: "developer",
      body: "前の質問",
      changedDiff: false,
      failed: false,
      createdAt: 5,
    })
    .run();
  lesson("M");
  const attached = {
    title: "設計の規約に索引と再起動を足す",
    body: "2 件をまとめた本文",
    loosensVerification: false,
    justification: null,
    edits: [
      {
        path: "docs/rule.md",
        op: "replace",
        old: "# 規約\n- 既存\n",
        new: "# 規約\n- 既存\n- 索引を確かめる\n- 再起動する\n",
      },
    ],
  };
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_group")
      return ok(
        completion(JSON.stringify([{ op: "attach", lessons: ["M"], improvement: existing!.id }])),
      );
    if (params.purpose === "improvement_edits") return ok(completion(JSON.stringify(attached)));
    return complete(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(rows().map((row) => row.id)).toEqual([existing!.id]);
  const row = rows()[0]!;
  expect([row.title, row.body, row.state]).toEqual([attached.title, attached.body, "open"]);
  expect(row.headCommit).not.toBe(existing!.headCommit);
  expect(itemsOf(row.id).map((item) => [item.id, item.path])).toEqual([
    [existingItem!.id, "docs/rule.md"],
  ]);
  expect(
    f.db
      .select()
      .from(improvementComments)
      .where(eq(improvementComments.itemId, existingItem!.id))
      .all()
      .map((comment) => comment.body),
  ).toEqual(["前の質問"]);
  expect(
    f.db
      .select()
      .from(improvementLessons)
      .where(eq(improvementLessons.improvementId, row.id))
      .all()
      .map((link) => link.lessonId)
      .sort(),
  ).toEqual(["L", "M"]);
  expect(f.git.commits.get(row.headCommit!)!.message).toContain("Lesson: M\n");
});

it("ハーネスの改善案で 1 プロジェクトだけの話は直す先がそのプロジェクトになり、複数のプロジェクトの話は却下と同じ扱いになる", async () => {
  prepare();
  prepareHarness();
  f.db
    .insert(projects)
    .values({
      workspaceId: "w",
      id: "q",
      name: "別の確認",
      path: `${f.home}/q`,
      defaultBranch: "main",
    })
    .run();
  lesson("H1", "harness");
  f.db
    .insert(lessons)
    .values({
      id: "H2",
      projectId: null,
      kind: "missing_viewpoint",
      statement: "検索を足す設計では索引を確かめる",
      appliesWhen: "検索を足すとき",
      ruleStatus: "absent",
      direction: "short",
      firstFailedStage: "design",
      target: "harness",
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  evidence("H2", "A", 10);
  f.db
    .insert(lessonCandidates)
    .values({
      id: "H2-B",
      conversationId: "B",
      projectId: "q",
      conversationStartedAt: 19,
      conversationTitle: "B",
      seqFrom: 1,
      seqTo: 2,
      occurredAt: 20,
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
      lessonId: "H2",
      createdAt: 20,
    })
    .run();
  const prompts: string[] = [];
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_group") {
      prompts.push(params.prompt);
      return ok(
        completion(
          JSON.stringify([
            {
              op: "skip",
              lesson: "H1",
              skip: "project_specific",
              duplicateOf: null,
              path: null,
              reason: "1 つのプロジェクトだけ",
            },
            {
              op: "skip",
              lesson: "H2",
              skip: "project_specific",
              duplicateOf: null,
              path: null,
              reason: "複数のプロジェクト",
            },
          ]),
        ),
      );
    }
    return ok(completion("[]"));
  });
  await round();
  expect(rows()).toEqual([]);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain('"project":"確認"');
  expect(prompts[0]).toContain('"project":"別の確認"');
  expect(f.db.select().from(lessons).where(eq(lessons.id, "H1")).get()).toMatchObject({
    target: "project",
    projectId: "p",
    appliedAt: null,
    strength: "none",
    dismissedAt: null,
  });
  expect(f.db.select().from(lessons).where(eq(lessons.id, "H2")).get()).toMatchObject({
    target: "harness",
    projectId: null,
    dismissedAt: expect.any(Number),
  });
});

it("既存のレビュー待ちの案と同じファイルを変える改善案は作られず、2 回やり直した後に回の失敗の理由を残す", async () => {
  prepare();
  lesson("L");
  await round();
  lesson("M");
  const purposes: string[] = [];
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    purposes.push(params.purpose);
    if (params.purpose === "improvement_group")
      return ok(completion(JSON.stringify([{ op: "create", lessons: ["M"] }])));
    return complete(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(rows()).toHaveLength(1);
  expect(purposes.filter((purpose) => purpose === "improvement_edits")).toHaveLength(2);
  expect(lessonRow("M").dismissedAt).toBeNull();
  expect(improvementState()!.lastError).toContain(
    "変えるファイルが、ほかのレビュー待ちの案と同じです",
  );
});

it("（US-089）下書き中にほかのレビュー待ちの案が同じファイルを変えて保存されたときは、そのファイルを変える案をやり直させる", async () => {
  prepare();
  lesson("L", "project", "下書き中の重なり1");
  lesson("M", "project", "下書き中の重なり2");
  const started = deferred();
  const release = deferred();
  const editsPrompts: string[] = [];
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_group")
      return ok(
        completion(
          JSON.stringify([
            { op: "create", lessons: ["L"] },
            { op: "create", lessons: ["M"] },
          ]),
        ),
      );
    if (params.purpose === "improvement_files")
      return ok(completion(JSON.stringify(["docs/rule.md"])));
    if (params.purpose === "improvement_edits") {
      if (params.prompt.includes("下書き中の重なり1")) {
        editsPrompts.push(params.prompt);
        if (editsPrompts.length === 1) {
          started.resolve();
          await release.promise;
          return ok(completion(JSON.stringify(proposal)));
        }
        return ok(
          completion(
            JSON.stringify({
              ...proposal,
              edits: [{ path: "docs/other.md", op: "create", content: "索引を確かめる\n" }],
            }),
          ),
        );
      }
      return ok(completion(JSON.stringify(proposal)));
    }
    return complete(params);
  });
  f.runner.lessons.manual();
  await started.promise;
  await vi.waitFor(() => expect(rows()).toHaveLength(1), { interval: 1 });
  release.resolve();
  await f.runner.lessons.idle();
  expect(rows()).toHaveLength(2);
  expect(
    f.db
      .select({ lessonId: improvementLessons.lessonId, path: improvementItems.path })
      .from(improvementLessons)
      .innerJoin(
        improvementItems,
        eq(improvementItems.improvementId, improvementLessons.improvementId),
      )
      .all()
      .sort((a, b) => a.lessonId.localeCompare(b.lessonId)),
  ).toEqual([
    { lessonId: "L", path: "docs/other.md" },
    { lessonId: "M", path: "docs/rule.md" },
  ]);
  expect(editsPrompts).toHaveLength(2);
  expect(editsPrompts[1]).toContain("前の回答の修正点");
  expect(editsPrompts[1]).toContain(
    "変えるファイルが、ほかのレビュー待ちの案と同じです: docs/rule.md",
  );
  expect(improvementState()!.lastError).toBeNull();
});

it("attach の保存直前に先の改善案が却下されていたら、教訓は次の回に回して何も保存しない", async () => {
  prepare();
  lesson("L");
  await round();
  const [existing] = rows();
  lesson("M");
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_group")
      return ok(
        completion(JSON.stringify([{ op: "attach", lessons: ["M"], improvement: existing!.id }])),
      );
    if (params.purpose === "improvement_edits") {
      f.db
        .update(improvements)
        .set({ state: "rejected" })
        .where(eq(improvements.id, existing!.id))
        .run();
      f.db.update(lessons).set({ dismissedAt: 10 }).where(eq(lessons.id, "L")).run();
      return ok(completion(JSON.stringify(proposal)));
    }
    return complete(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(rows()).toEqual([
    expect.objectContaining({
      id: existing!.id,
      title: existing!.title,
      headCommit: existing!.headCommit,
    }),
  ]);
  expect(lessonRow("M").dismissedAt).toBeNull();
  expect(
    f.db.select().from(improvementLessons).where(eq(improvementLessons.lessonId, "M")).all(),
  ).toEqual([]);
  expect(improvementState()!.lastError).toBeNull();
});

it("attach の保存直前に先の改善案の変更の単位が返信中になっていたら、教訓は次の回に回して何も保存しない", async () => {
  prepare();
  lesson("L");
  await round();
  const [existing] = rows();
  const [existingItem] = itemsOf(existing!.id);
  lesson("M");
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_group")
      return ok(
        completion(JSON.stringify([{ op: "attach", lessons: ["M"], improvement: existing!.id }])),
      );
    if (params.purpose === "improvement_edits") {
      f.db
        .update(improvementItems)
        .set({ replyingSince: 100 })
        .where(eq(improvementItems.id, existingItem!.id))
        .run();
      return ok(completion(JSON.stringify(proposal)));
    }
    return complete(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(rows()[0]!.headCommit).toBe(existing!.headCommit);
  expect(lessonRow("M").dismissedAt).toBeNull();
  expect(
    f.db.select().from(improvementLessons).where(eq(improvementLessons.lessonId, "M")).all(),
  ).toEqual([]);
  expect(improvementState()!.lastError).toBeNull();
});

it("直す先の設定が無いハーネスの教訓は、組分けの AI を呼ばずに飛ばす", async () => {
  prepare();
  lesson("H", "harness");
  const complete = vi.spyOn(f.agent, "complete");
  await round();
  expect(complete.mock.calls.map(([params]) => params.purpose)).toEqual([]);
  expect(rows()).toEqual([]);
  expect(lessonRow("H").dismissedAt).toBeNull();
  expect(improvementState()!.lastError).toBeNull();
});

it("登録を解除したプロジェクトの教訓は、組分けの AI を呼ばずに飛ばす", async () => {
  prepare();
  lesson("L");
  f.db.update(projects).set({ removedAt: 1 }).where(eq(projects.id, "p")).run();
  const complete = vi.spyOn(f.agent, "complete");
  await round();
  expect(complete.mock.calls.map(([params]) => params.purpose)).toEqual([]);
  expect(rows()).toEqual([]);
  expect(lessonRow("L").dismissedAt).toBeNull();
  expect(improvementState()!.lastError).toBeNull();
});

it("反映の途中で既定ブランチが進んで push を拒まれても、取り直して当て直し、反映できる", async () => {
  prepare();
  lesson("L");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  let fetches = 0;
  f.git.before("improvement.fetchTip", () => {
    fetches++;
    if (fetches === 2) f.git.commitOnRemote(f.home, "main", "別の変更", { "other.md": "別\n" });
  });
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  const complete = vi.spyOn(f.agent, "complete");
  await respond("/improvements/apply", {
    items: [{ itemId: item.id, headCommit: row!.headCommit }],
  });
  await f.runner.improvements.idle();
  expect(rows()[0]!.state).toBe("applied");
  expect(f.git.calls.filter((call) => call.method === "improvement.push")).toHaveLength(2);
  expect(
    complete.mock.calls.filter(([params]) => params.purpose === "improvement_reapply_edits").length,
  ).toBe(1);
  const pushed = f.git.commits.get(f.git.remoteHeadOf(f.home, "main")!)!;
  expect([pushed.files["docs/rule.md"], pushed.files["other.md"]]).toEqual([
    "# 規約\n- 既存\n- 索引を確かめる\n",
    "別\n",
  ]);
});

it("AI が返信できなかったときはコメントに理由を残し、その後に同じ変更の単位へもう一度コメントできる", async () => {
  prepare();
  lesson("L");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  const complete = f.agent.complete.bind(f.agent);
  let fail = true;
  vi.spyOn(f.runner.runtime.options.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_comment_reply") {
      if (fail) return err({ kind: "execution" as const, message: "サーバーが落ちた" });
      return ok(
        completion(
          JSON.stringify({
            reply: "今度は返信できた",
            edits: null,
            title: null,
            body: null,
            loosensVerification: false,
            justification: null,
          }),
        ),
      );
    }
    return complete(params);
  });
  expect(await respond(`/improvement-items/${item.id}/comments`, { body: "質問" })).toMatchObject({
    status: 202,
  });
  await f.runner.improvements.idle();
  expect(
    f.db
      .select()
      .from(improvementComments)
      .where(eq(improvementComments.itemId, item.id))
      .all()
      .map((comment) => [comment.author, comment.body, comment.failed]),
  ).toEqual([
    ["developer", "質問", false],
    ["ai", "返信できませんでした: エージェントでの実行に失敗しました。", true],
  ]);
  expect(itemsOf(row!.id)[0]!.replyingSince).toBeNull();
  fail = false;
  expect(
    await respond(`/improvement-items/${item.id}/comments`, { body: "もう一度" }),
  ).toMatchObject({
    status: 202,
  });
  await f.runner.improvements.idle();
  expect(
    f.db
      .select()
      .from(improvementComments)
      .where(eq(improvementComments.itemId, item.id))
      .all()
      .map((comment) => [comment.author, comment.body, comment.failed]),
  ).toEqual([
    ["developer", "質問", false],
    ["ai", "返信できませんでした: エージェントでの実行に失敗しました。", true],
    ["developer", "もう一度", false],
    ["ai", "今度は返信できた", false],
  ]);
});

it("改善を止めていても、作ってある改善案のコメントへの返信と、当て直しを伴う反映はできる", async () => {
  prepare();
  lesson("L");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  setting("improvement_enabled", false);
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  expect(await respond(`/improvement-items/${item.id}/comments`, { body: "質問" })).toMatchObject({
    status: 202,
  });
  await f.runner.improvements.idle();
  const reply = f.db
    .select()
    .from(improvementComments)
    .where(eq(improvementComments.itemId, item.id))
    .all()
    .at(-1)!;
  expect([reply.author, reply.body, reply.failed]).toEqual(["ai", "直しました", false]);
  f.git.commitOnRemote(f.home, "main", "別の変更", { "other.md": "別\n" });
  await respond("/improvements/apply", {
    items: [{ itemId: item.id, headCommit: row!.headCommit }],
  });
  await f.runner.improvements.idle();
  expect(rows()[0]!.state).toBe("applied");
});

it("アプリのリポジトリの基準のファイルを読めないときは、回の失敗の理由に書いて改善案を作らない", async () => {
  prepare();
  lesson("L");
  f.git.commit(appRepository(), "基準を消す", { "docs/improvement-criteria.md": null });
  const complete = vi.spyOn(f.agent, "complete");
  await round();
  expect(rows()).toEqual([]);
  expect(complete.mock.calls).toEqual([]);
  expect(lessonRow("L").dismissedAt).toBeNull();
  expect(improvementState()!.lastError).toBe("改善案を作る基準のファイルを読めませんでした。");
});

it("基準を直す案の反映で CI が失敗したときは失敗の理由を残し、もう一度反映すると同じ PR を使って merge できる", async () => {
  const appRepo = appRepository();
  f.git.addRemote(appRepo);
  const base = f.git.remoteHeadOf(appRepo, "main")!;
  const head = f.git.commitObject(base, "基準を直す", {
    "docs/improvement-criteria.md": "# 改善案を作る基準\n\n## 改善案を作る基準 (直した)\n",
  });
  f.git.branch(appRepo, "mantra/improve-crit", head);
  f.db
    .insert(improvements)
    .values({
      id: "crit",
      source: "criteria",
      target: "app",
      projectId: null,
      repositoryPath: appRepo,
      defaultBranch: "main",
      branch: "mantra/improve-crit",
      baseCommit: base,
      headCommit: head,
      title: "基準を直す",
      body: "本文",
      loosensVerification: false,
      justification: null,
      judgments: [],
      state: "open",
      appliedCommit: null,
      appliedAt: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  f.db
    .insert(improvementItems)
    .values({
      id: "crit-item",
      improvementId: "crit",
      path: "docs/improvement-criteria.md",
      state: "adopted",
      rejectReason: null,
      replyingSince: null,
      conflictResolved: false,
      error: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  let created = false;
  let merged = false;
  let passChecks = false;
  let mergeFail = true;
  const ghCalls: string[][] = [];
  const pushedHead = () =>
    (f.git.calls.filter((call) => call.method === "improvement.pushBranch").at(-1)?.args[2] as
      | string
      | undefined) ?? head;
  const script = (): GhScript => ({
    responses: [
      {
        match: "^pr list --head mantra/improve-crit --state open --json number,url$",
        stdout: created
          ? JSON.stringify([{ number: 12, url: "https://github.com/o/app/pull/12" }])
          : "[]",
        stderr: "",
        exit_code: 0,
      },
      {
        match: "^pr create --base main --head mantra/improve-crit --title 基準を直す --body 本文$",
        stdout: "https://github.com/o/app/pull/12\n",
        stderr: "",
        exit_code: 0,
      },
      {
        match: "^pr view 12 --json ",
        stdout: JSON.stringify({
          state: merged ? "MERGED" : "OPEN",
          headRefOid: pushedHead(),
          statusCheckRollup: [
            {
              __typename: "CheckRun",
              workflowName: "CI",
              name: "test",
              status: "COMPLETED",
              conclusion: passChecks ? "SUCCESS" : "FAILURE",
              detailsUrl: "https://ci.example/1",
            },
          ],
          mergeCommit: merged ? { oid: "merge-sha" } : null,
        }),
        stderr: "",
        exit_code: 0,
      },
      {
        match: "^pr merge 12 --squash --match-head-commit [0-9a-f]+$",
        stdout: "",
        stderr: mergeFail ? "cannot merge\nmore" : "",
        exit_code: mergeFail ? 1 : 0,
      },
    ],
    fallback: { stdout: "", stderr: "no response", exit_code: 1 },
  });
  const runner: GhRunner = {
    async run(args, opts) {
      ghCalls.push(args);
      const result = await new ScriptedGh(script()).run(args, opts);
      if (args[0] === "pr" && args[1] === "create" && result.exitCode === 0) created = true;
      if (args[0] === "pr" && args[1] === "merge" && result.exitCode === 0) merged = true;
      return result;
    },
  };
  github.impl = createImprovementGitHub(runner);
  const apply = async (retryRunId?: string) => {
    await respond("/improvements/apply", {
      items: [{ itemId: "crit-item", headCommit: head }],
      ...(retryRunId ? { retryRunId } : {}),
    });
    await f.runner.improvements.idle();
    return f.db.select().from(improvementApplyRuns).all().at(-1)!;
  };
  const first = await apply();
  expect([first.state, first.failures.map((failure) => failure.reason)]).toEqual([
    "failed",
    ["アプリの CI が失敗しました: CI / test https://ci.example/1"],
  ]);
  expect([rows()[0]!.state, rows()[0]!.appliedCommit, itemsOf("crit")[0]!.state]).toEqual([
    "open",
    null,
    "adopted",
  ]);
  passChecks = true;
  const second = await apply(first.id);
  expect([second.state, second.failures.map((failure) => failure.reason)]).toEqual([
    "failed",
    ["アプリの PR を merge できませんでした: cannot merge"],
  ]);
  mergeFail = false;
  const third = await apply(second.id);
  expect(third.state).toBe("done");
  expect([rows()[0]!.state, rows()[0]!.appliedCommit, itemsOf("crit")[0]!.state]).toEqual([
    "applied",
    "merge-sha",
    "applied",
  ]);
  expect(ghCalls.filter((args) => args[1] === "create")).toEqual([
    [
      "pr",
      "create",
      "--base",
      "main",
      "--head",
      "mantra/improve-crit",
      "--title",
      "基準を直す",
      "--body",
      "本文",
    ],
  ]);
  expect(ghCalls.filter((args) => args[1] === "merge")).toHaveLength(2);
});

it("失敗を AI と直す会話には、失敗の理由・採用した変更の差分と変更背景・伏せた git の出力・直前までの会話を渡す", async () => {
  prepare();
  lesson("L");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await respond(`/improvement-items/${item.id}/adopt`, { adopted: true });
  f.git.failNext("improvement.push", "! [rejected] push failed for user@example.com");
  await respond("/improvements/apply", {
    items: [{ itemId: item.id, headCommit: row!.headCommit }],
  });
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  const complete = f.agent.complete.bind(f.agent);
  const prompts: string[] = [];
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_failure_reply") {
      prompts.push(params.prompt);
      return ok(
        completion(
          JSON.stringify({
            reply: prompts.length === 1 ? "最初の返信" : "次の返信",
            edits: null,
            title: null,
            body: null,
            loosensVerification: false,
            justification: null,
          }),
        ),
      );
    }
    return complete(params);
  });
  await respond(`/improvements/apply/${run.id}/messages`, { body: "最初の質問" });
  await f.runner.improvements.idle();
  await respond(`/improvements/apply/${run.id}/messages`, { body: "次の質問" });
  await f.runner.improvements.idle();
  expect(prompts).toHaveLength(2);
  const prompt = prompts[1]!;
  expect(prompt).toContain("push を拒まれました");
  expect(prompt).toContain(`--- docs/rule.md: ${proposal.title}`);
  expect(prompt).toContain("- **検索を足す設計では索引を確かめる**");
  expect(prompt).toContain("+- 索引を確かめる");
  expect(prompt).toContain("開発者: 最初の質問");
  expect(prompt).toContain("AI: 最初の返信");
  const gitOutput = prompt.split("git の出力\n")[1]!.split("\nスレッドの履歴")[0]!;
  expect(gitOutput).toContain("[非公開]");
  expect(gitOutput).not.toContain("user@example.com");
});

it("1 回の反映の失敗に複数の改善案の変更があるとき、直した項目だけを未判定に戻し、他の改善案はそのままにする", async () => {
  f.git.init(f.home, {
    files: { "docs/rule.md": original, "docs/two.md": "T\n", "docs/three.md": "U\n" },
  });
  f.git.addRemote(f.home);
  const base = f.git.remoteHeadOf(f.home, "main")!;
  const head1 = f.git.commitObject(base, "改善1", {
    "docs/rule.md": "# 規約\n- 既存\n- 一つ目\n",
    "docs/three.md": "U2\n",
  });
  f.git.branch(f.home, "mantra/improve-1", head1);
  const head2 = f.git.commitObject(base, "改善2", { "docs/two.md": "T2\n" });
  f.git.branch(f.home, "mantra/improve-2", head2);
  setting("improvement_state", {
    lastStartedAt: null,
    lastFinishedAt: null,
    lastKind: null,
    lastFullStartedAt: f.runner.runtime.options.clock.now(),
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
  });
  const insertImprovement = (id: string, branch: string, title: string, commit: string) =>
    f.db
      .insert(improvements)
      .values({
        id,
        source: "lessons",
        target: "project",
        projectId: "p",
        repositoryPath: f.home,
        defaultBranch: "main",
        branch,
        baseCommit: base,
        headCommit: commit,
        title,
        body: "",
        loosensVerification: false,
        justification: null,
        judgments: null,
        state: "open",
        appliedCommit: null,
        appliedAt: null,
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
  insertImprovement("imp1", "mantra/improve-1", "改善1", head1);
  insertImprovement("imp2", "mantra/improve-2", "改善2", head2);
  f.db
    .insert(improvementItems)
    .values([
      {
        id: "item-rule",
        improvementId: "imp1",
        path: "docs/rule.md",
        state: "adopted",
        rejectReason: null,
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "item-three",
        improvementId: "imp1",
        path: "docs/three.md",
        state: "adopted",
        rejectReason: null,
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "item-two",
        improvementId: "imp2",
        path: "docs/two.md",
        state: "adopted",
        rejectReason: null,
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    .run();
  f.git.failUntilCleared("improvement.push", "! [rejected] non-fast-forward");
  await respond("/improvements/apply", {
    items: [
      { itemId: "item-rule", headCommit: head1 },
      { itemId: "item-three", headCommit: head1 },
      { itemId: "item-two", headCommit: head2 },
    ],
  });
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect(run.state).toBe("failed");
  const beforeChat = new Map(rows().map((row) => [row.id, row.headCommit]));
  const complete = f.agent.complete.bind(f.agent);
  const prompts: string[] = [];
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_failure_reply") {
      prompts.push(params.prompt);
      return ok(
        completion(
          JSON.stringify({
            reply: "一つ目だけ直しました",
            edits: [
              {
                path: "docs/rule.md",
                op: "replace",
                old: "# 規約\n- 既存\n- 一つ目\n",
                new: "# 規約\n- 既存\n- 一つ目を直した\n",
              },
            ],
            title: null,
            body: null,
            loosensVerification: false,
            justification: null,
          }),
        ),
      );
    }
    return complete(params);
  });
  await respond(`/improvements/apply/${run.id}/messages`, { body: "直して" });
  await f.runner.improvements.idle();
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain("--- docs/three.md: 改善1");
  expect(prompts[0]).toContain("--- docs/two.md: 改善2");
  const items = f.db.select().from(improvementItems).all();
  const byId = new Map(items.map((item) => [item.id, item]));
  expect([
    byId.get("item-rule")!.state,
    byId.get("item-three")!.state,
    byId.get("item-two")!.state,
  ]).toEqual(["open", "adopted", "adopted"]);
  const imp1 = rows().find((row) => row.id === "imp1")!;
  const imp2 = rows().find((row) => row.id === "imp2")!;
  expect(imp1.headCommit).not.toBe(beforeChat.get("imp1"));
  expect(imp2.headCommit).toBe(beforeChat.get("imp2"));
  expect(f.git.branchHead(f.home, "mantra/improve-1")).toBe(imp1.headCommit);
});

it("作業場所を作れなかった教訓は飛ばし、回の失敗の理由に書く", async () => {
  prepare();
  lesson();
  let armed = false;
  f.git.after("improvement.addWorkspace", () => {
    if (armed) return;
    armed = true;
    f.git.failNext("improvement.addWorkspace", "fatal: invalid reference: main");
    f.git.failNext("improvement.addWorkspace", "fatal: invalid reference: main");
  });
  await round();
  expect([rows(), improvementState()!.lastError]).toEqual([
    [],
    "作業場所を作れませんでした: fatal: invalid reference: main",
  ]);
});

it("1 件の教訓の改善案で例外が起きても、回は失敗を書いて次の教訓の改善案を作る", async () => {
  prepare();
  lesson("L");
  lesson("M");
  let thrown = false;
  let edit = 0;
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_group")
      return ok(
        completion(
          JSON.stringify([
            { op: "create", lessons: ["L"] },
            { op: "create", lessons: ["M"] },
          ]),
        ),
      );
    if (params.purpose === "improvement_edits") {
      const path = `docs/rule-${edit++}.md`;
      return ok(
        completion(
          JSON.stringify({
            ...proposal,
            edits: [{ path, op: "create", content: "索引を確かめる\n" }],
          }),
        ),
      );
    }
    return complete(params);
  });
  f.git.before("improvement.commit", () => {
    if (thrown) return;
    thrown = true;
    throw new Error("EISDIR");
  });
  await round();
  expect([rows().length, improvementState()!.lastError]).toEqual([1, "改善案を作れませんでした。"]);
});

it("組分けの既存案の一覧には、直す先が違う改善案を入れない", async () => {
  prepare();
  prepareHarness();
  lesson("L");
  await round();
  const [projectImprovement] = rows();
  lesson("H", "harness");
  const prompts: string[] = [];
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_group") {
      prompts.push(params.prompt);
      return ok(
        completion(
          JSON.stringify([
            {
              op: "skip",
              lesson: "H",
              skip: "duplicate",
              duplicateOf: "L",
              path: null,
              reason: "同じ",
            },
          ]),
        ),
      );
    }
    return complete(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(prompts.length).toBeGreaterThan(0);
  expect(prompts.every((prompt) => !prompt.includes(projectImprovement!.id))).toBe(true);
  expect(lessonRow("H").mergedInto).toBeNull();
});

it("組分けの既存案の一覧には、別のプロジェクトの改善案を入れない", async () => {
  const other = join(f.home, "q");
  prepare();
  f.db
    .insert(projects)
    .values({ workspaceId: "w", id: "q", name: "会計", path: other, defaultBranch: "main" })
    .run();
  lesson("L");
  f.db
    .insert(improvements)
    .values({
      id: "imp-p",
      source: "lessons",
      target: "project",
      projectId: "p",
      repositoryPath: f.home,
      defaultBranch: "main",
      branch: "mantra/improve-imp-p",
      baseCommit: "b",
      headCommit: "h",
      title: "P",
      body: "",
      loosensVerification: false,
      justification: null,
      judgments: null,
      state: "open",
      appliedCommit: null,
      appliedAt: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  f.db.insert(improvementLessons).values({ improvementId: "imp-p", lessonId: "L" }).run();
  f.db
    .insert(improvementItems)
    .values({
      id: "imp-p-item",
      improvementId: "imp-p",
      path: "docs/rule.md",
      state: "open",
      rejectReason: null,
      replyingSince: null,
      conflictResolved: false,
      error: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  lesson("Q");
  f.db.update(lessons).set({ projectId: "q" }).where(eq(lessons.id, "Q")).run();
  f.db
    .update(lessonCandidates)
    .set({ projectId: "q" })
    .where(eq(lessonCandidates.lessonId, "Q"))
    .run();
  const prompts: string[] = [];
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_group") {
      prompts.push(params.prompt);
      return ok(
        completion(
          JSON.stringify([
            {
              op: "skip",
              lesson: "Q",
              skip: "duplicate",
              duplicateOf: "L",
              path: null,
              reason: "同じ",
            },
          ]),
        ),
      );
    }
    return complete(params);
  });
  await round();
  expect(prompts.length).toBeGreaterThan(0);
  expect(prompts.every((prompt) => !prompt.includes("imp-p"))).toBe(true);
  expect(lessonRow("Q").mergedInto).toBeNull();
});

it("今すぐまとめるを押すと、毎日の回を待たずに手動の回が始まり、回が動いているあいだと止めているあいだは断る", async () => {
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
  expect([improvementState()!.lastKind, rows().length]).toEqual(["manual", 1]);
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

const ruleExistsCases = [
  {
    name: "create で flagged でない教訓が読んだファイルを規則の場所に挙げると rule_exists を受け付け、教訓を閉じる",
    mode: "create",
    flagged: false,
    path: "docs/rule.md",
    outcome: "dismiss",
    offersRuleExists: true,
  },
  {
    name: "create で flagged の教訓は rule_exists を断り、2 回やり直した後に回の失敗の理由を残す",
    mode: "create",
    flagged: true,
    path: "docs/rule.md",
    outcome: "fail",
    offersRuleExists: false,
  },
  {
    name: "create で読んでいないファイルを規則の場所に挙げると rule_exists を断り、2 回やり直した後に回の失敗の理由を残す",
    mode: "create",
    flagged: false,
    path: "docs/other.md",
    outcome: "fail",
    offersRuleExists: true,
  },
  {
    name: "attach の先では flagged でない教訓でも rule_exists を断り、既存の改善案を更新しない",
    mode: "attach",
    flagged: false,
    path: "docs/rule.md",
    outcome: "fail",
    offersRuleExists: false,
  },
] as const;

it.each(ruleExistsCases)("$name", async ({ mode, flagged, path, outcome, offersRuleExists }) => {
  prepare();
  lesson("L");
  if (mode === "attach") await round();
  const existing = mode === "attach" ? rows()[0] : undefined;
  const lessonId = mode === "attach" ? "M" : "L";
  if (mode === "attach") lesson("M");
  if (flagged)
    f.db
      .update(lessonCandidates)
      .set({ flagged: true })
      .where(eq(lessonCandidates.lessonId, lessonId))
      .run();
  const editsPrompts: string[] = [];
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_group" && mode === "attach")
      return ok(
        completion(JSON.stringify([{ op: "attach", lessons: ["M"], improvement: existing!.id }])),
      );
    if (params.purpose === "improvement_edits") {
      editsPrompts.push(params.prompt);
      return ok(
        completion(
          JSON.stringify({
            skip: "rule_exists",
            path,
            reason: "既にある",
          }),
        ),
      );
    }
    return complete(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(
    editsPrompts.every((prompt) => prompt.includes('"skip":"rule_exists"') === offersRuleExists),
  ).toBe(true);
  if (outcome === "dismiss") {
    expect([rows(), editsPrompts.length]).toEqual([[], 1]);
    expect(lessonRow("L").dismissedAt).toEqual(expect.any(Number));
    expect(improvementState()!.lastError).toBeNull();
    return;
  }
  expect(editsPrompts).toHaveLength(2);
  expect(improvementState()!.lastError).toContain("改善案の出力を 2 回とも反映できませんでした。");
  if (mode === "attach") {
    expect(rows()).toEqual([
      expect.objectContaining({
        id: existing!.id,
        title: existing!.title,
        body: existing!.body,
        headCommit: existing!.headCommit,
      }),
    ]);
    expect(lessonRow("M").dismissedAt).toBeNull();
    expect(
      f.db.select().from(improvementLessons).where(eq(improvementLessons.lessonId, "M")).all(),
    ).toEqual([]);
  } else {
    expect(rows()).toEqual([]);
    expect(lessonRow("L").dismissedAt).toBeNull();
  }
});

it("（US-089）改善案を作る手順で、直す先の違う組と独立した操作は、同時に 3 つまで並行して進む", async () => {
  prepare();
  const other = join(f.home, "other");
  f.git.init(other, { files: { "docs/rule.md": original } });
  f.git.addRemote(other);
  f.db
    .insert(projects)
    .values({ workspaceId: "w", id: "q", name: "別", path: other, defaultBranch: "main" })
    .run();
  for (const n of [1, 2, 3]) lesson(`L${n}`, "project", `並列の確認${n}`);
  lesson("LQ", "project", "別の並列1", "q");
  const originalComplete = f.agent.complete.bind(f.agent);
  let active = 0;
  let max = 0;
  const calls: { purpose: string; prompt: string }[] = [];
  let editIndex = 0;
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    const tracked = ["improvement_group", "improvement_files", "improvement_edits"].includes(
      params.purpose,
    );
    if (tracked) {
      active++;
      max = Math.max(max, active);
      calls.push({ purpose: params.purpose, prompt: params.prompt });
    }
    try {
      if (params.purpose === "improvement_edits") {
        const path = `docs/new-${editIndex++}.md`;
        return ok(
          completion(
            JSON.stringify({
              ...proposal,
              edits: [{ path, op: "create", content: "索引を確かめる\n" }],
            }),
          ),
        );
      }
      return await originalComplete(params);
    } finally {
      if (tracked) active--;
    }
  });
  f.runner.lessons.start();
  await f.advanceTo(nextFourFrom(f.runner.runtime.options.clock.now()));
  const filesCount = () => calls.filter((call) => call.purpose === "improvement_files").length;
  await vi.waitFor(
    () => {
      expect(
        calls.some(
          (call) => call.purpose === "improvement_group" && call.prompt.includes("別の並列1"),
        ),
      ).toBe(true);
      expect(filesCount()).toBe(2);
    },
    { interval: 1 },
  );
  expect(max).toBe(3);
  expect(calls.filter((call) => call.purpose === "improvement_edits")).toEqual([]);
  f.agent.releaseCompletion("並列の確認");
  await vi.waitFor(() => expect(filesCount()).toBe(3), { interval: 1 });
  expect(max).toBe(3);
  f.agent.releaseCompletion("並列の確認");
  f.agent.releaseCompletion("並列の確認");
  await vi.waitFor(() => expect(rows().filter((row) => row.projectId === "p")).toHaveLength(3), {
    interval: 1,
  });
  expect(max).toBe(3);
  f.agent.releaseCompletion("別の並列");
  await vi.waitFor(() => expect(rows()).toHaveLength(4), { interval: 1 });
  await f.runner.lessons.idle();
  expect(max).toBe(3);
  expect(improvementState()!.lastError).toBeNull();
});

it("（US-089）改善案を作る操作が 3 つを超えて待っても、続く操作まで含めてすべて終わる", async () => {
  prepare();
  for (const n of [1, 2, 3, 4, 5, 6, 7]) lesson(`L${n}`, "project", `並列上限の確認${n}`);
  f.db
    .insert(improvements)
    .values({
      id: "imp-existing",
      source: "lessons",
      target: "project",
      projectId: "p",
      repositoryPath: f.home,
      defaultBranch: "main",
      branch: "mantra/improve-existing",
      baseCommit: "base",
      headCommit: "head",
      title: "既存の改善案",
      body: "既存の本文",
      loosensVerification: false,
      justification: null,
      judgments: null,
      state: "open",
      appliedCommit: null,
      appliedAt: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  f.db
    .insert(improvementItems)
    .values({
      id: "imp-existing-item",
      improvementId: "imp-existing",
      path: "docs/rule.md",
      state: "open",
      rejectReason: null,
      replyingSince: null,
      conflictResolved: false,
      error: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  const attachStarted = deferred();
  const releaseAttach = deferred();
  const complete = f.agent.complete.bind(f.agent);
  vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_group")
      return ok(
        completion(
          JSON.stringify([
            ...["L1", "L2", "L3", "L4", "L5"].map((id) => ({ op: "create", lessons: [id] })),
            { op: "attach", lessons: ["L6"], improvement: "imp-existing" },
            { op: "attach", lessons: ["L7"], improvement: "imp-existing" },
          ]),
        ),
      );
    if (params.purpose === "improvement_files")
      return ok(completion(JSON.stringify(["docs/rule.md"])));
    if (params.purpose === "improvement_edits") {
      const create = params.prompt.match(/並列上限の確認([1-5])/);
      if (create)
        return ok(
          completion(
            JSON.stringify({
              ...proposal,
              edits: [
                {
                  path: `docs/new-${create[1]}.md`,
                  op: "create",
                  content: "索引を確かめる\n",
                },
              ],
            }),
          ),
        );
      if (params.prompt.includes("並列上限の確認6")) {
        attachStarted.resolve();
        await releaseAttach.promise;
      }
      return ok(completion(JSON.stringify(proposal)));
    }
    return complete(params);
  });
  f.runner.lessons.manual();
  await attachStarted.promise;
  await vi.waitFor(() => expect(rows().length).toBe(6), { interval: 1 });
  releaseAttach.resolve();
  await f.runner.lessons.idle();
  expect(rows()).toHaveLength(6);
  expect(
    f.db
      .select({ lessonId: improvementLessons.lessonId })
      .from(improvementLessons)
      .where(eq(improvementLessons.improvementId, "imp-existing"))
      .all()
      .map((row) => row.lessonId)
      .sort(),
  ).toEqual(["L6", "L7"]);
  expect(improvementState()!.lastError).toBeNull();
});

it("（US-089）並行に作っている改善案どうしが同じファイルを変えるときは、あとからの案を保存せず、その操作の教訓を次の回に回す", async () => {
  prepare();
  lesson("L", "project", "同じファイル並列1");
  lesson("M", "project", "同じファイル並列2");
  const complete = vi.spyOn(f.agent, "complete");
  f.runner.lessons.manual();
  await vi.waitFor(
    () =>
      expect(
        complete.mock.calls.filter(([params]) => params.purpose === "improvement_edits"),
      ).toHaveLength(2),
    { interval: 1 },
  );
  f.agent.releaseCompletion("同じファイル並列");
  f.agent.releaseCompletion("同じファイル並列");
  await f.runner.lessons.idle();
  expect(
    complete.mock.calls.filter(([params]) => params.purpose === "improvement_edits"),
  ).toHaveLength(2);
  expect(rows()).toHaveLength(1);
  const [row] = rows();
  expect(
    f.db
      .select({ lessonId: improvementLessons.lessonId })
      .from(improvementLessons)
      .where(eq(improvementLessons.improvementId, row!.id))
      .all(),
  ).toHaveLength(1);
  expect([lessonRow("L").dismissedAt, lessonRow("M").dismissedAt]).toEqual([null, null]);
  expect(improvementState()!.lastError).toBeNull();
  expect(
    f.logs.some((line) => line.includes("予約と重なったため、案を保存せずに次の回に回します")),
  ).toBe(true);
});

it("（US-089）保存の直前にほかのレビュー待ちの案が同じファイルを変えると分かったときは、案を保存せず次の回に回す", async () => {
  prepare();
  lesson("L", "project", "保存直前の重なり");
  let armed = true;
  f.git.before("improvement.commit", () => {
    if (!armed) return;
    armed = false;
    f.db
      .insert(improvements)
      .values({
        id: "other",
        source: "lessons",
        target: "project",
        projectId: "p",
        repositoryPath: f.home,
        defaultBranch: "main",
        branch: "mantra/improve-other",
        baseCommit: "other-base",
        headCommit: "other-head",
        title: "別の案",
        body: "別の案の本文",
        loosensVerification: false,
        justification: null,
        judgments: null,
        state: "open",
        appliedCommit: null,
        appliedAt: null,
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
    f.db
      .insert(improvementItems)
      .values({
        id: "other-item",
        improvementId: "other",
        path: "docs/rule.md",
        state: "open",
        rejectReason: null,
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(rows().map((row) => row.id)).toEqual(["other"]);
  expect(lessonRow("L").dismissedAt).toBeNull();
  expect(
    f.logs.some((line) =>
      line.includes(
        "変えるファイルがほかのレビュー待ちの案と重なったため、案を保存せずに次の回に回します: docs/rule.md",
      ),
    ),
  ).toBe(true);
  expect(improvementState()!.lastError).toBeNull();
});

it("（US-089）改善案を作る呼び出しのどれかが利用枠切れになったら、新しい呼び出しを始めず、動いている呼び出しが終わってから回を終える", async () => {
  prepare();
  for (const id of ["L", "M", "N", "O"]) lesson(id);
  let filesCalls = 0;
  let editCalls = 0;
  let ready!: () => void;
  const editsReady = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const complete = f.agent.complete.bind(f.agent);
  const edits: ((result: Result<Completion, CompleteError>) => void)[] = [];
  vi.spyOn(f.runner.runtime.options.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "improvement_group")
      return ok(
        completion(
          JSON.stringify(["L", "M", "N", "O"].map((id) => ({ op: "create", lessons: [id] }))),
        ),
      );
    if (params.purpose === "improvement_files") {
      filesCalls++;
      return reply([]);
    }
    if (params.purpose === "improvement_edits") {
      editCalls++;
      return new Promise<Result<Completion, CompleteError>>((resolve) => {
        edits.push(resolve);
        if (edits.length === 3) ready();
      });
    }
    return complete(params);
  });
  const reply = (data: unknown) => ok(completion(JSON.stringify(data)));
  f.runner.lessons.manual();
  await editsReady;
  expect([filesCalls, editCalls]).toEqual([3, 3]);
  edits[0]!(err({ message: "利用枠がありません。", kind: "usage_limit" as const }));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect([filesCalls, editCalls]).toEqual([3, 3]);
  edits[1]!(
    reply({
      ...proposal,
      edits: [{ path: "docs/rule-1.md", op: "create", content: "索引を確かめる\n" }],
    }),
  );
  edits[2]!(
    reply({
      ...proposal,
      edits: [{ path: "docs/rule-2.md", op: "create", content: "索引を確かめる\n" }],
    }),
  );
  await f.runner.lessons.idle();
  expect(rows()).toHaveLength(2);
  expect(improvementState()!.lastError).toBe("利用枠切れ");
});

it("（US-089）手動の回に拾う会話の件数を指定すると、未読の会話を閉じた時刻の古い順にその件数までだけ拾い、残りは次の回に回る", async () => {
  prepare();
  const prompts: string[] = [];
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") {
      prompts.push(params.prompt);
      return ok(completion("[]"));
    }
    return ok(completion("[]"));
  };
  for (const [id, at] of [
    ["c1", 100],
    ["c2", 200],
    ["c3", 300],
    ["c4", 400],
  ] as const)
    seedConversation(id, at, id);
  expect(await respond("/improvements/round", { pickLimit: 2 })).toEqual({
    status: 202,
    body: {},
  });
  await f.runner.lessons.idle();
  expect(prompts.map((prompt) => /1 user_message (c\d)/.exec(prompt)?.[1])).toEqual(["c1", "c2"]);
  expect(
    f.db
      .select({ id: lessonScans.conversationId })
      .from(lessonScans)
      .orderBy(lessonScans.conversationId)
      .all()
      .map((row) => row.id),
  ).toEqual(["c1", "c2"]);
  prompts.length = 0;
  expect(await respond("/improvements/round")).toEqual({ status: 202, body: {} });
  await f.runner.lessons.idle();
  expect(prompts.map((prompt) => /1 user_message (c\d)/.exec(prompt)?.[1])).toEqual(["c3", "c4"]);
});

it("（US-089）手動の回に指定した拾う会話の件数は保存されず、毎日の回と急ぎの回には掛からない", async () => {
  prepare();
  const prompts: string[] = [];
  const complete = f.agent.complete.bind(f.agent);
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") {
      prompts.push(params.prompt);
      return ok(completion("[]"));
    }
    if (params.purpose === "lesson_consolidate") {
      const rows = JSON.parse(params.prompt.split("\n候補\n")[1]!.split("\n")[0]!) as {
        id: string;
      }[];
      return ok(
        completion(
          JSON.stringify(
            rows.map((row) => ({ op: "discard", candidate: row.id, reason: "一度きり" })),
          ),
        ),
      );
    }
    return complete(params);
  };
  for (const [id, at] of [
    ["c1", 1],
    ["c2", 2],
    ["c3", 3],
  ] as const)
    seedConversation(id, at, id);
  expect(await respond("/improvements/round", { pickLimit: 1 })).toEqual({
    status: 202,
    body: {},
  });
  await f.runner.lessons.idle();
  expect(prompts).toHaveLength(1);
  expect(improvementState()).not.toHaveProperty("pickLimit");
  f.db
    .insert(lessonCandidates)
    .values({
      id: "high-candidate",
      conversationId: "x",
      projectId: "p",
      conversationStartedAt: 1,
      conversationTitle: "x",
      seqFrom: 1,
      seqTo: 2,
      occurredAt: 10,
      kind: "missing_viewpoint",
      statement: "急ぎの候補",
      appliesWhen: "急ぐとき",
      ruleStatus: "absent",
      direction: "short",
      firstFailedStage: "design",
      target: "none",
      flagged: true,
      urgency: "high",
      note: "急ぎ",
      lessonId: null,
      discardReason: null,
      createdAt: 1,
    })
    .run();
  f.runner.lessons.start();
  await f.advanceTo(1300000);
  await f.runner.lessons.idle();
  expect(prompts).toHaveLength(1);
  expect((improvementState() as { lastKind: string }).lastKind).toBe("urgent");
  await f.advanceTo(nextFourFrom(f.runner.runtime.options.clock.now()));
  await f.runner.lessons.idle();
  expect(prompts.map((prompt) => /1 user_message (c\d)/.exec(prompt)?.[1])).toEqual([
    "c1",
    "c2",
    "c3",
  ]);
});

it("（US-089）手動の回の要求の拾う会話の件数が 1 以上の整数でないか、知らない項目があるときは、400 invalid_input を返して回を始めない", async () => {
  seedConversation("c1", 1, "c1");
  const complete = vi.spyOn(f.agent, "complete").mockImplementation(async (params) => {
    if (params.purpose === "lesson_extract") return ok(completion("[]"));
    return ok(completion("[]"));
  });
  for (const body of [
    { pickLimit: 0 },
    { pickLimit: 1.5 },
    { pickLimit: "2" },
    { pickLimit: true },
    { pickLimit: 2, extra: true },
    [],
  ]) {
    expect(await respond("/improvements/round", body)).toEqual({
      status: 400,
      body: {
        error: {
          code: "invalid_input",
          message: "拾う会話の件数は 1 以上の整数で指定してください",
        },
      },
    });
  }
  expect(complete).not.toHaveBeenCalled();
  expect(improvementState()).toBeUndefined();
  expect(await respond("/improvements/round")).toEqual({ status: 202, body: {} });
  await f.runner.lessons.idle();
  expect(complete.mock.calls.filter(([p]) => p.purpose === "lesson_extract")).toHaveLength(1);
});
