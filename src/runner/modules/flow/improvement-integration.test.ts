import { asc, eq } from "drizzle-orm";
import { err, ok } from "neverthrow";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { completion } from "../../../test/completion";
import { flowFixture } from "../../../test/fixture/flow-fixture";
import {
  holdSession,
  installSessionMock,
  type SessionMock,
  type SessionMockInput,
  type SessionMockReply,
} from "../../../test/session-mock";
import { ScriptedGh } from "../../../shared/gh/scripted-gh";
import { improvementErrors } from "../../../shared/api/improvements";
import { diffHashFromItems } from "../../../shared/improvements/item-diff";
import { diffTextFromItems } from "../../../shared/improvements/diff-content";
import type { GhRunner } from "../../../shared/gh/gh-runner";
import type { GhScript } from "../../../shared/gh-script";
import { createImprovementGitHub } from "./adapter/improvement-github";
import { commitMessage, missingJustification } from "./domain/improvements";
import {
  completionUsage,
  conversationEvents,
  conversations,
  improvementApplyRuns,
  improvementComments,
  improvementEvents,
  improvementFailureMessages,
  improvementItems,
  improvementLessons,
  improvementRetryItems,
  improvementRoundEvents,
  improvements,
  lessonCandidates,
  lessonScans,
  lessons,
  projects,
  settings,
} from "../../../shared/db/schema";
import { readImprovementProgress } from "../../../server/modules/flow/adapter/improvement-progress-repository";
import { createImprovementReader } from "../../../shared/improvements/read-repository";
import type { ImprovementGitHub } from "./domain/improvement-github-port";
import type { HarnessBuild } from "./domain/harness-build-port";

const defaultCriteria = readFileSync(
  resolve(import.meta.dirname, "../../../../docs/improvement-criteria.md"),
  "utf8",
);

const proposal = {
  title: "設計の規約に索引の確認を足す",
  body: "検索を足す設計で索引を確かめる手順を足す。",
  commitType: "docs",
  changeType: "behavioral",
  loosensVerification: false,
  justification: null,
  edits: [
    { path: "docs/rule.md", op: "replace", old: "- 既存\n", new: "- 既存\n- 索引を確かめる\n" },
  ],
};
const original = "# 規約\n- 既存\n";
const commitRuleMessage = (title: string) =>
  commitMessage({
    title,
    body: "本文",
    commitType: "docs",
    changeType: "behavioral",
    background: null,
    reasons: [],
  });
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
    closePullRequest: vi.fn(async () => ok(undefined)),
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
  closePullRequest: (repositoryPath, pr) => github.impl.closePullRequest(repositoryPath, pr),
  mergedPullRequest: (repositoryPath, branch) =>
    github.impl.mergedPullRequest(repositoryPath, branch),
};

const harnessBuild = { build: vi.fn<HarnessBuild["build"]>(async () => ok(undefined)) };
function defaultReply(input: SessionMockInput): SessionMockReply {
  const { purpose, prompt } = input;
  if (purpose === "improvement_group") {
    if (prompt.includes("並列の確認"))
      return ok(
        completion(
          JSON.stringify(["L1", "L2", "L3"].map((id) => ({ op: "create", lessons: [id] }))),
        ),
      );
    if (prompt.includes("別の並列"))
      return ok(completion(JSON.stringify([{ op: "create", lessons: ["LQ"] }])));
    if (prompt.includes("同じファイル並列"))
      return ok(
        completion(
          JSON.stringify([
            { op: "create", lessons: ["L"] },
            { op: "create", lessons: ["M"] },
          ]),
        ),
      );
    if (prompt.includes('"id":"L"'))
      return ok(completion(JSON.stringify([{ op: "create", lessons: ["L"] }])));
    if (prompt.includes('"id":"H"'))
      return ok(completion(JSON.stringify([{ op: "create", lessons: ["H"] }])));
    const ids = [...new Set([...prompt.matchAll(/"id":"([^"]+)"/g)].map((match) => match[1]!))];
    return ok(completion(JSON.stringify(ids.map((id) => ({ op: "create", lessons: [id] })))));
  }
  if (purpose === "improvement_edits") {
    return ok(
      completion(
        JSON.stringify(prompt.includes('"target":"harness"') ? harnessProposal : proposal),
      ),
    );
  }
  if (purpose === "improvement_comment_reply") {
    return ok(
      completion(
        JSON.stringify({
          reply: "直しました",
          edits: null,
          title: null,
          body: null,
          loosensVerification: false,
          justification: null,
        }),
      ),
    );
  }
  if (purpose === "improvement_reapply_edits") {
    const harness = prompt.includes('"target":"harness"');
    return ok(
      completion(
        JSON.stringify({
          comment: "当て直した",
          loosensVerification: false,
          justification: null,
          edits: [
            {
              path: harness ? "harness/guidelines/core/rule.md" : "docs/rule.md",
              op: "replace",
              old: "# 規約\n- 既存\n",
              new: "# 規約\n- 既存\n- 索引を確かめる\n",
            },
          ],
        }),
      ),
    );
  }
  if (purpose === "improvement_failure_reply") {
    return ok(
      completion(
        JSON.stringify({
          reply: "原因を確認しました",
          edits: null,
          title: null,
          body: null,
          loosensVerification: false,
          justification: null,
        }),
      ),
    );
  }
  if (purpose === "criteria_update") return ok(completion(JSON.stringify({ change: false })));
  return err({ kind: "execution", message: "台本にない呼び出しです。" });
}

const f = flowFixture(
  {
    rules: [],
    fallback: [{ hold: true }],
    completions: [
      { purpose: "harness_diff", match: ".", text: '["credentials_clear","project_clear"]' },
    ],
  },
  {
    improvementGithub: githubPort,
    harnessBuild,
  },
);

let sessions: SessionMock;

beforeEach(() => {
  const fresh = defaultGithub();
  github.impl = fresh.impl;
  harnessBuild.build.mockReset();
  harnessBuild.build.mockImplementation(async () => ok(undefined));
  sessions = installSessionMock(f.agent, defaultReply);
  const store = f.db.select().from(settings).all();
  store;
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
  kind: "missing_viewpoint" | "review_finding" = "missing_viewpoint",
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
      kind,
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
  target: "project" | "harness" | "personal" | "app" = "project",
  statement = "検索を足す設計では索引を確かめる",
  projectId = "p",
  kind: "missing_viewpoint" | "review_finding" = "missing_viewpoint",
) {
  f.db
    .insert(lessons)
    .values({
      id,
      projectId: target === "project" ? projectId : null,
      kind,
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
  evidence(id, "A", 10, statement, projectId, kind);
  evidence(id, "B", 20, statement, projectId, kind);
}
const rows = () => f.db.select().from(improvements).orderBy(improvements.createdAt).all();
const itemsOf = (improvementId: string) =>
  f.db
    .select()
    .from(improvementItems)
    .where(eq(improvementItems.improvementId, improvementId))
    .all();
const lessonRow = (id = "L") => f.db.select().from(lessons).where(eq(lessons.id, id)).get()!;
const improvementEventsList = () =>
  f.db
    .select()
    .from(improvementEvents)
    .orderBy(asc(improvementEvents.at), asc(improvementEvents.id))
    .all();
const eventSummary = (improvementId: string) =>
  improvementEventsList()
    .filter((event) => event.improvementId === improvementId)
    .map(({ kind, path, detail, count, failures }) => ({ kind, path, detail, count, failures }))
    .sort((a, b) => a.kind.localeCompare(b.kind));
const improvementNotices = (improvementId: string) =>
  f.notices.filter(
    (notice) => notice.kind === "improvement" && notice.improvement_id === improvementId,
  );
async function waitImprovementNotices(improvementId: string, count: number) {
  await f.waitNotice(() => improvementNotices(improvementId).length >= count);
}
const roundEvents = () =>
  f.db
    .select()
    .from(improvementRoundEvents)
    .orderBy(asc(improvementRoundEvents.at), asc(improvementRoundEvents.id))
    .all();
const sortRound = <T extends { step: string; kind: string; refId: string | null }>(list: T[]) =>
  [...list].sort((a, b) =>
    `${a.step}:${a.kind}:${a.refId ?? ""}`.localeCompare(`${b.step}:${b.kind}:${b.refId ?? ""}`),
  );
const roundEventSummary = () =>
  sortRound(
    roundEvents().map(({ step, kind, refId, subject, detail, count, total }) => ({
      step,
      kind,
      refId,
      subject,
      detail,
      count,
      total,
    })),
  );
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
function seedPersonalGroups(target: { id: string; statement: string }) {
  setting("personal_repository", f.home);
  setting("personal_paths", "");
  for (let index = 0; index < 100; index++)
    lesson(
      `A${String(index).padStart(3, "0")}`,
      "personal",
      index === 0 ? "索引を足す" : `背景の教訓 ${index}`,
    );
  lesson(target.id, "personal", target.statement);
}
function firstGroupActions() {
  return [
    { op: "create" as const, lessons: ["A000"] },
    ...Array.from({ length: 99 }, (_, index) => ({
      op: "skip" as const,
      lesson: `A${String(index + 1).padStart(3, "0")}`,
      skip: "project_specific" as const,
      duplicateOf: null,
      path: null,
      reason: "背景",
    })),
  ];
}
function seedConversation(id: string, closedAt: number, text = id) {
  f.db
    .insert(conversations)
    .values({
      id,
      kind: "chat",
      projectId: "p",
      cwd: f.home,
      title: id,
      lastSeq: 3,
      stage: "done",
      stageChangedAt: closedAt,
      stageManual: true,
    })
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
async function callTool(
  name: string,
  input: unknown,
  context = { conversationId: "c1", projectId: "p" },
) {
  const tool = f.runner.runtime.tools.all("chat").find((entry) => entry.name === name)!;
  const result = await tool.handler(input, context);
  return {
    isError: result.isError,
    text: result.text,
    json: result.isError ? null : (JSON.parse(result.text) as any),
  };
}
function improvementIdOfItem(itemId: string) {
  return f.db.select().from(improvementItems).where(eq(improvementItems.id, itemId)).get()!
    .improvementId;
}
async function adoptItem(itemId: string, adopted = true) {
  return respond(`/improvements/${improvementIdOfItem(itemId)}/adopt`, { adopted });
}
async function rejectItem(itemId: string, reason: string) {
  return respond(`/improvements/${improvementIdOfItem(itemId)}/reject`, { reason });
}
async function improvementRef(itemId: string) {
  const improvementId = improvementIdOfItem(itemId);
  const items = itemsOf(improvementId)
    .filter((item) => !(item.before === null && item.after === null))
    .map((item) => ({ path: item.path, before: item.before, after: item.after }));
  return { improvementId, diffHash: diffHashFromItems(items) };
}
async function applyItems(
  items: readonly { itemId: string; headCommit?: string }[],
  retryRunId?: string,
) {
  const improvements = await Promise.all(items.map(({ itemId }) => improvementRef(itemId)));
  return respond("/improvements/apply", {
    improvements,
    ...(retryRunId ? { retryRunId } : {}),
  });
}
function hold(purpose: string) {
  return holdSession(sessions, purpose);
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const appRepository = () => join(f.home, "app");
async function harnessTwoFileImprovement() {
  const harness = f.appRepository;
  f.git.init(harness, {
    files: {
      "docs/improvement-criteria.md": defaultCriteria,
      "harness/skills/dev-spec/SKILL.md": "---\nname: dev-spec\ndescription: 設計\n---\n",
      "harness/guidelines/core/rule.md": original,
      "harness/agents/review-impl.md": "# 観点\n- 残す\n- 消す\n",
    },
  });
  f.git.addRemote(harness);
  setImprovementState();
  lesson("H", "harness");
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_edits")
      return ok(
        completion(
          JSON.stringify({
            title: "検証のファイルを直す",
            body: "本文",
            commitType: "docs",
            changeType: "behavioral",
            loosensVerification: true,
            justification: "元の根拠",
            edits: [
              {
                path: "harness/agents/review-impl.md",
                op: "replace",
                old: "- 消す\n",
                new: "",
              },
              {
                path: "harness/guidelines/core/rule.md",
                op: "replace",
                old: "- 既存\n",
                new: "- 既存\n- 索引を確かめる\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await round();
  const [row] = rows();
  return { harness, row: row!, items: itemsOf(row!.id) };
}
async function twoFileImprovement() {
  prepare();
  lesson();
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_edits")
      return ok(
        completion(
          JSON.stringify({
            title: "二つのファイルを直す",
            body: "本文",
            commitType: "docs",
            changeType: "behavioral",
            loosensVerification: false,
            justification: null,
            edits: [
              {
                path: "docs/rule.md",
                op: "replace",
                old: "- 既存\n",
                new: "- 既存\n- 索引を確かめる\n",
              },
              { path: "docs/notes.md", op: "create", content: "手順\n" },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await round();
  const [row] = rows();
  return { row: row!, items: itemsOf(row!.id) };
}
function addDeveloperComment(itemId: string) {
  f.db
    .insert(improvementComments)
    .values({
      id: "c1",
      itemId,
      author: "developer",
      body: "質問です",
      changedDiff: false,
      failed: false,
      createdAt: 2,
    })
    .run();
}
async function harnessVerificationProposal(
  edits: {
    path: string;
    op: "replace" | "create" | "delete";
    old?: string;
    new?: string;
    content?: string;
  }[],
  options: { title: string; loosensVerification: boolean; justification: string | null },
) {
  const harness = f.appRepository;
  f.git.init(harness, {
    files: {
      "docs/improvement-criteria.md": defaultCriteria,
      "harness/skills/dev-spec/SKILL.md": "---\nname: dev-spec\ndescription: 設計\n---\n",
      "harness/guidelines/core/rule.md": original,
      "harness/agents/review-impl.md": "# 観点\n- 残す\n",
    },
  });
  f.git.addRemote(harness);
  setImprovementState();
  lesson("H", "harness");
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_edits")
      return ok(
        completion(
          JSON.stringify({
            title: options.title,
            body: "本文",
            commitType: "docs",
            changeType: "behavioral",
            loosensVerification: options.loosensVerification,
            justification: options.justification,
            edits,
          }),
        ),
      );
    return previous(params);
  });
  await round();
  const [row] = rows();
  return { harness, row: row!, items: itemsOf(row!.id) };
}
async function harnessReviewConflict() {
  const harness = f.appRepository;
  f.git.init(harness, {
    files: {
      "docs/improvement-criteria.md": defaultCriteria,
      "harness/skills/dev-spec/SKILL.md": "---\nname: dev-spec\ndescription: 設計\n---\n",
      "harness/guidelines/core/rule.md": original,
      "harness/agents/review-impl.md": "# 観点\n- 既存\n- 残す\n",
    },
  });
  f.git.addRemote(harness);
  setImprovementState();
  lesson("H", "harness");
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_edits")
      return ok(
        completion(
          JSON.stringify({
            title: "観点を足す",
            body: "本文",
            commitType: "docs",
            changeType: "behavioral",
            loosensVerification: false,
            justification: null,
            edits: [
              {
                path: "harness/agents/review-impl.md",
                op: "replace",
                old: "# 観点\n- 既存\n",
                new: "# 観点\n- 既存\n- 足した\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  const tip = f.git.commitOnRemote(harness, "main", "同じ行", {
    "harness/agents/review-impl.md": "# 観点\n- 既存\n- 別\n- 残す\n",
  });
  return { harness, row, item, tip };
}
function seedCriteriaImprovement(id: string) {
  const repositoryPath = appRepository();
  const base = f.git.branchHead(repositoryPath, "main")!;
  const branch = `mantra/improve-${id}`;
  const before = f.git.fileAt(repositoryPath, base, "docs/improvement-criteria.md") ?? "";
  f.db
    .insert(improvements)
    .values({
      id,
      source: "criteria",
      target: "app",
      projectId: null,
      repositoryPath,
      defaultBranch: "main",
      branch: null,
      baseCommit: null,
      headCommit: null,
      title: "基準を直す",
      body: "本文",
      loosensVerification: false,
      justification: null,
      judgments: [],
      state: "open",
      rejectReason: null,
      appliedCommit: null,
      appliedAt: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  f.db
    .insert(improvementItems)
    .values({
      id: `${id}-item`,
      improvementId: id,
      path: "docs/improvement-criteria.md",
      before,
      after: "# 基準\n- 直した\n",
      replyingSince: null,
      conflictResolved: false,
      error: null,
      session: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  return { itemId: `${id}-item`, branch };
}
const improvementState = () =>
  f.db.select().from(settings).where(eq(settings.key, "improvement_state")).get()?.value as
    | {
        lastError: string | null;
        criteriaCheckedAt: number | null;
        lastKind: string | null;
        lastFullStartedAt: number | null;
        running: boolean;
        retry: { candidates: number; lessons: number } | null;
      }
    | undefined;
const retryItems = () =>
  f.db
    .select()
    .from(improvementRetryItems)
    .orderBy(asc(improvementRetryItems.kind), asc(improvementRetryItems.refId))
    .all();
function pendingCandidate(
  id: string,
  createdAt = 5,
  extra: Partial<typeof lessonCandidates.$inferInsert> = {},
) {
  f.db
    .insert(lessonCandidates)
    .values({
      id,
      conversationId: "old",
      projectId: "p",
      conversationStartedAt: 1,
      conversationTitle: "old",
      seqFrom: 1,
      seqTo: 2,
      occurredAt: createdAt,
      kind: "missing_viewpoint",
      statement: `候補 ${id}`,
      appliesWhen: "検索を足すとき",
      ruleStatus: "absent",
      direction: "short",
      firstFailedStage: "design",
      target: "project",
      flagged: false,
      urgency: "normal",
      note: "索引が無かった",
      lessonId: null,
      createdAt,
      ...extra,
    })
    .run();
}
function seedRetry(candidates: string[] = [], lessons: string[] = []) {
  for (const refId of candidates)
    f.db.insert(improvementRetryItems).values({ kind: "candidate", refId }).run();
  for (const refId of lessons)
    f.db.insert(improvementRetryItems).values({ kind: "lesson", refId }).run();
  setting("improvement_state", {
    lastStartedAt: null,
    lastFinishedAt: null,
    lastKind: null,
    lastFullStartedAt: f.runner.runtime.options.clock.now(),
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
    retry: {
      candidates: candidates.length,
      lessons: lessons.length,
    },
  });
}

it("（US-089）改善案の対象になった教訓があると、次の毎日の回で組分け・差分を行い、変更の単位を持つ改善案ができる", async () => {
  prepare();
  lesson();
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_edits")
      return ok(
        completion(JSON.stringify({ ...proposal, commitType: "fix", changeType: "structural" })),
      );
    return previous(params);
  });
  const at = await round();
  const [row] = rows();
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
    commitType: row!.commitType,
    changeType: row!.changeType,
    state: row!.state,
    createdAt: row!.createdAt,
  }).toEqual({
    source: "lessons",
    target: "project",
    projectId: "p",
    repositoryPath: f.home,
    defaultBranch: "main",
    branch: null,
    baseCommit: null,
    headCommit: null,
    title: proposal.title,
    body: proposal.body,
    commitType: "fix",
    changeType: "structural",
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
  expect(
    itemsOf(row!.id).map((item) => ({
      path: item.path,
      before: item.before,
      after: item.after,
    })),
  ).toEqual([
    {
      path: "docs/rule.md",
      before: original,
      after: "# 規約\n- 既存\n- 索引を確かめる\n",
    },
  ]);
  expect(row!.state).toBe("open");
  expect(f.git.remoteHeadOf(f.home, "main")).toBe(f.git.branchHead(f.home, "main"));
  expect(f.git.branches(f.home)).toEqual(["main"]);
  expect(sessions.calls.map((call) => call.purpose)).toEqual([
    "improvement_group",
    "improvement_edits",
  ]);
  expect(f.git.worktreePaths(f.home)).toEqual([f.home]);
  expect(roundEvents()).toEqual([]);
  expect(eventSummary(row!.id)).toEqual([
    { kind: "created", path: null, detail: null, count: 1, failures: null },
  ]);
  expect(improvementEventsList().map((event) => event.at)).toEqual([at]);
});

it("組分けで重複と判定された教訓は、案を作らず根拠を重複の相手の教訓へ移してまとめる", async () => {
  prepare();
  seedPersonalGroups({ id: "M", statement: "重複する教訓" });
  f.git.after("improvement.removeWorkspace", (_repositoryPath, workspace) => {
    if (String(workspace).includes("/group-")) return;
    const existing = rows()[0];
    if (!existing) return;
    const item = itemsOf(existing.id)[0];
    if (item && item.replyingSince === null)
      f.db
        .update(improvementItems)
        .set({ replyingSince: 1 })
        .where(eq(improvementItems.id, item.id))
        .run();
  });
  sessions.set((params) => {
    if (params.purpose === "improvement_group") {
      if (params.prompt.includes('"id":"M"'))
        return ok(
          completion(
            JSON.stringify([
              {
                op: "skip",
                lesson: "M",
                skip: "duplicate",
                duplicateOf: "A000",
                path: null,
                reason: "同じ",
              },
            ]),
          ),
        );
      return ok(completion(JSON.stringify(firstGroupActions())));
    }
    return defaultReply(params);
  });
  await round();
  expect(rows().map((row) => row.title)).toEqual([proposal.title]);
  expect(lessonRow("M").mergedInto).toBe("A000");
  expect(
    f.db
      .select({ lessonId: lessonCandidates.lessonId })
      .from(lessonCandidates)
      .where(eq(lessonCandidates.lessonId, "A000"))
      .all(),
  ).toHaveLength(4);
});

it("改善案を作る基準を見直す必要があるときは基準を直す改善案を作り、反映すると CI を通って merge される", async () => {
  prepare();
  lesson();
  await round();
  const [created] = rows();
  const item = itemsOf(created!.id)[0]!;
  expect(await rejectItem(item.id, "規則が重なる")).toEqual({
    status: 200,
    body: { state: "rejected" },
  });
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
    commitType: "fix",
    changeType: "structural",
    edits: [
      {
        path: "docs/improvement-criteria.md",
        op: "replace",
        old: "## 改善案を作る基準",
        new: "## 改善案を作る基準 (直した)",
      },
    ],
  };
  sessions.wrap((params, previous) => {
    if (params.purpose === "criteria_update")
      return ok(completion(JSON.stringify(criteriaProposal)));
    return previous(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  const criteria = rows().find((row) => row.source === "criteria")!;
  expect({
    target: criteria.target,
    projectId: criteria.projectId,
    repositoryPath: criteria.repositoryPath,
    state: criteria.state,
    commitType: criteria.commitType,
    changeType: criteria.changeType,
    judgments: criteria.judgments?.map((judgment) => judgment.reason),
  }).toEqual({
    target: "app",
    projectId: null,
    repositoryPath: appRepository(),
    state: "open",
    commitType: "fix",
    changeType: "structural",
    judgments: ["規則が重なる"],
  });
  expect(itemsOf(criteria.id).map((entry) => entry.path)).toEqual(["docs/improvement-criteria.md"]);
  const expectedCriteriaMessage = [
    "🐛 fix: [STRUCTURAL] 基準を直す",
    "",
    "却下の理由を反映する。",
    "",
    "背景:",
    "- 却下の理由 (設計の規約に索引の確認を足す): 規則が重なる",
    "",
    "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
    "",
    "Co-Authored-By: Claude <noreply@anthropic.com>",
  ].join("\n");
  expect(itemsOf(criteria.id).map((item) => item.after)).toEqual([
    defaultCriteria.replace("## 改善案を作る基準", "## 改善案を作る基準 (直した)"),
  ]);
  expect(eventSummary(criteria.id)).toEqual([
    { kind: "created", path: null, detail: null, count: null, failures: null },
  ]);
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
  const mergePullRequest = vi.fn<ImprovementGitHub["mergePullRequest"]>(async () => {
    merged = true;
    const head = pushedHead();
    if (head) f.git.pushCommit(appRepository(), "main", head);
    return ok(undefined);
  });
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
    mergePullRequest,
    mergedPullRequest: vi.fn(async () => ok(null)),
  };
  const criteriaItem = itemsOf(criteria.id)[0]!;
  expect(await adoptItem(criteriaItem.id)).toEqual({
    status: 200,
    body: { state: "adopted" },
  });
  expect(await applyItems([{ itemId: criteriaItem.id }])).toMatchObject({
    status: 202,
    body: { state: "applying" },
  });
  await f.runner.improvements.idle();
  const after = rows().find((row) => row.id === criteria.id)!;
  expect([after.state, after.appliedCommit]).toEqual(["applied", "merge-commit-sha"]);
  expect(f.git.commits.get(pushedHead()!)!.message).toBe(expectedCriteriaMessage);
  expect(mergePullRequest.mock.calls[0]![1]).toMatchObject({
    subject: "🐛 fix: [STRUCTURAL] 基準を直す",
    body: expectedCriteriaMessage.split("\n\n").slice(1).join("\n\n"),
  });
  expect([
    f.git.branchHead(appRepository(), `mantra/improve-${criteria.id}`),
    f.git.remoteBranches(appRepository()).includes(`mantra/improve-${criteria.id}`),
  ]).toEqual([null, false]);
  lesson("M");
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_group")
      return ok(completion(JSON.stringify([{ op: "create", lessons: ["M"] }])));
    if (params.purpose === "improvement_edits") return ok(completion(JSON.stringify(proposal)));
    if (params.purpose === "criteria_update")
      return ok(completion(JSON.stringify({ change: false })));
    return previous(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(
    sessions.calls.filter((entry) => entry.purpose === "improvement_group").at(-1)!.prompt,
  ).toContain("## 改善案を作る基準 (直した)");
  expect(
    sessions.calls
      .filter((entry) => entry.purpose === "improvement_edits")
      .filter((entry) => entry.prompt.includes("次の形の JSON を 1 つだけ返す:"))
      .at(-1)!.prompt,
  ).toContain("## 改善案を作る基準 (直した)");
});

it("基準を直す案を却下すると、同じブランチの open な PR を閉じ、open な PR が無ければ閉じない", async () => {
  const first = seedCriteriaImprovement("crit-close");
  const open = vi.fn(async () => ok({ number: 11, url: "https://github.com/o/app/pull/11" }));
  const close = vi.fn(async () => ok(undefined));
  github.impl = { ...defaultGithub().impl, openPullRequest: open, closePullRequest: close };
  expect(await rejectItem(first.itemId, "いらない")).toEqual({
    status: 200,
    body: { state: "rejected" },
  });
  expect(open).toHaveBeenCalledWith(appRepository(), first.branch);
  expect(close).toHaveBeenCalledWith(appRepository(), {
    number: 11,
    url: "https://github.com/o/app/pull/11",
  });

  const second = seedCriteriaImprovement("crit-no-pr");
  const openNone = vi.fn(async () => ok(null));
  const closeNone = vi.fn(async () => ok(undefined));
  github.impl = { ...defaultGithub().impl, openPullRequest: openNone, closePullRequest: closeNone };
  expect(await rejectItem(second.itemId, "いらない")).toEqual({
    status: 200,
    body: { state: "rejected" },
  });
  expect(openNone).toHaveBeenCalledWith(appRepository(), second.branch);
  expect(closeNone).not.toHaveBeenCalled();
});

it("基準を直す案を却下したとき、PR を閉じられなくても却下は成功のままにする", async () => {
  const seeded = seedCriteriaImprovement("crit-close-fail");
  const close = vi.fn(async () => err({ message: "cannot close" }));
  github.impl = {
    ...defaultGithub().impl,
    openPullRequest: vi.fn(async () => ok({ number: 12, url: "https://github.com/o/app/pull/12" })),
    closePullRequest: close,
  };
  expect(await rejectItem(seeded.itemId, "いらない")).toEqual({
    status: 200,
    body: { state: "rejected" },
  });
  expect(close).toHaveBeenCalledWith(appRepository(), {
    number: 12,
    url: "https://github.com/o/app/pull/12",
  });
  expect(rows().find((row) => row.id === "crit-close-fail")!.state).toBe("rejected");
});

it("改善案を作る基準を見直すときは、作業場所の基準の全文に edits を当ててコミットし、50,000 文字より後ろを切り捨てない", async () => {
  prepare();
  lesson();
  await round();
  const [created] = rows();
  const item = itemsOf(created!.id)[0]!;
  await rejectItem(item.id, "規則が重なる");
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
    commitType: "docs",
    changeType: "behavioral",
    edits: [
      {
        path: "docs/improvement-criteria.md",
        op: "replace",
        old: "## 改善案を作る基準",
        new: "## 改善案を作る基準 (直した)",
      },
    ],
  };
  sessions.wrap((params, previous) => {
    if (params.purpose === "criteria_update")
      return ok(completion(JSON.stringify(criteriaProposal)));
    return previous(params);
  });
  f.db.update(lessons).set({ dismissedAt: null }).where(eq(lessons.id, "L")).run();
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  const criteria = rows().find((row) => row.source === "criteria")!;
  expect(itemsOf(criteria.id).map((item) => item.after)).toEqual([
    longCriteria.replace("## 改善案を作る基準", "## 改善案を作る基準 (直した)"),
  ]);
});

it("基準を見直す edits が今の基準のファイルにちょうど 1 回現れないときは、上書きせずに失敗として扱い criteriaCheckedAt を進めない", async () => {
  prepare();
  lesson();
  await round();
  const [created] = rows();
  const item = itemsOf(created!.id)[0]!;
  await rejectItem(item.id, "規則が重なる");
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
    commitType: "docs",
    changeType: "behavioral",
    edits: [
      {
        path: "docs/improvement-criteria.md",
        op: "replace",
        old: "## 改善案を作る基準",
        new: "## 改善案を作る基準 (直した)",
      },
    ],
  };
  const changedHead = f.git.commit(appRepository(), "基準を変える", {
    "docs/improvement-criteria.md": changedCriteria,
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "criteria_update")
      return ok(completion(JSON.stringify(criteriaProposal)));
    return previous(params);
  });
  f.db.update(lessons).set({ dismissedAt: null }).where(eq(lessons.id, "L")).run();
  const openedBefore = f.agent.opened.length;
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(rows().filter((row) => row.source === "criteria")).toEqual([]);
  expect(improvementState()!.criteriaCheckedAt).toBeNull();
  expect(improvementState()!.lastError).toContain("2 回現れます");
  const criteriaCalls = sessions.calls.filter((call) => call.purpose === "criteria_update");
  expect(criteriaCalls).toHaveLength(2);
  expect(criteriaCalls[1]!.prompt).toContain("前の回答の修正点");
  expect(criteriaCalls[1]!.sessionId).toBe(criteriaCalls[0]!.sessionId);
  expect(
    f.agent.opened
      .slice(openedBefore)
      .filter(
        (params) =>
          params.readOnlyTools !== undefined &&
          params.context.conversationId === "" &&
          params.context.projectId === "",
      ),
  ).toHaveLength(1);
  expect(f.git.branchHead(appRepository(), "main")).toBe(changedHead);
  expect(f.git.commits.get(changedHead)!.files["docs/improvement-criteria.md"]).toBe(
    changedCriteria,
  );
  expect(
    roundEvents()
      .filter((event) => event.kind === "criteria_failed")
      .map((event) => event.detail),
  ).toEqual([improvementState()!.lastError]);
});

it("採用した変更の単位をまとめて反映すると、既定ブランチへ push され、改善案と教訓が反映済みになり、ハーネスは取得し直す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  expect(await adoptItem(item.id)).toEqual({
    status: 200,
    body: { state: "adopted" },
  });
  expect(await applyItems([{ itemId: item.id }])).toEqual({
    status: 202,
    body: { runId: expect.any(String), state: "applying" },
  });
  await f.runner.improvements.idle();
  const applied = rows()[0]!;
  const pushed = f.git.remoteHeadOf(f.home, "main")!;
  expect([applied.state, applied.appliedCommit, pushed]).toEqual(["applied", pushed, pushed]);
  expect(rows()[0]!.state).toBe("applied");
  expect([lessonRow().appliedAt, lessonRow().strength]).not.toEqual([null, "none"]);
  expect(f.git.branches(f.home)).toEqual(["main"]);
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect([run.state, run.appliedCount, run.failures]).toEqual(["done", 1, []]);
  expect(eventSummary(row!.id)).toEqual([
    { kind: "adopted", path: null, detail: null, count: null, failures: null },
    { kind: "apply_started", path: null, detail: null, count: 1, failures: null },
    { kind: "apply_succeeded", path: null, detail: null, count: 1, failures: null },
    { kind: "created", path: null, detail: null, count: 1, failures: null },
  ]);
});

it("反映の途中で既定ブランチが進んだときは、差分が同じなら当て直して push し、失敗の理由を残さない", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  f.git.commitOnRemote(f.home, "main", "別の変更", { "other.md": "別\n" });
  await adoptItem(item.id);
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  expect(sessions.calls.filter(({ purpose }) => purpose === "improvement_reapply_edits")).toEqual(
    [],
  );
  const pushed = f.git.commits.get(f.git.remoteHeadOf(f.home, "main")!)!;
  expect([rows()[0]!.state, pushed.files["docs/rule.md"], pushed.files["other.md"]]).toEqual([
    "applied",
    "# 規約\n- 既存\n- 索引を確かめる\n",
    "別\n",
  ]);
  expect(pushed.message).toBe(
    [
      `📝 docs: [BEHAVIORAL] ${proposal.title}`,
      "",
      proposal.body,
      "",
      "背景:",
      "- 検索を足す設計では索引を確かめる",
      "  当てはまる場面: 検索を足すとき",
      "",
      "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
      "",
      "Co-Authored-By: Claude <noreply@anthropic.com>",
    ].join("\n"),
  );
});

it("当て直した差分が読んでいたものと変わるときは、反映せずに改善案と変更の単位を未判定に戻し、AI のコメントを足す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  const beforeRemote = f.git.remoteHeadOf(f.home, "main");
  f.git.commitOnRemote(f.home, "main", "同じ行", { "docs/rule.md": "# 規約\n- 既存\n- 別\n" });
  sessions.wrap((params, previous) => {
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
                old: `# 規約\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 索引を確かめる\n>>>>>>> theirs\n`,
                new: "# 規約\n- 既存\n- 衝突を直した\n- 別\n- 索引を確かめる\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await adoptItem(item.id);
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  const afterItem = itemsOf(row!.id)[0]!;
  expect([after.state, afterItem.conflictResolved, afterItem.error, after.appliedCommit]).toEqual([
    "open",
    true,
    "衝突した箇所を直した",
    null,
  ]);
  expect(eventSummary(row!.id)).toEqual([
    { kind: "adopted", path: null, detail: null, count: null, failures: null },
    { kind: "apply_started", path: null, detail: null, count: 1, failures: null },
    { kind: "conflict_resolved", path: "docs/rule.md", detail: null, count: null, failures: null },
    { kind: "created", path: null, detail: null, count: 1, failures: null },
    { kind: "unadopted", path: null, detail: null, count: null, failures: null },
  ]);
  expect(f.git.remoteHeadOf(f.home, "main")).not.toBe(beforeRemote);
  expect(after.appliedCommit).toBeNull();
  expect(
    f.db
      .select()
      .from(improvementComments)
      .where(eq(improvementComments.itemId, item.id))
      .all()
      .map((comment) => [comment.author, comment.body, comment.changedDiff]),
  ).toEqual([["ai", "衝突した箇所を直した", true]]);
});

it("既定ブランチが大きく進んでも、機械的な rebase で当たれば AI を呼ばずに反映できる", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  f.git.commitOnRemote(f.home, "main", "無関係な大きな変更", {
    "docs/other.md": "X".repeat(300000) + "\n",
  });
  await adoptItem(item.id);
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  expect(sessions.calls.filter(({ purpose }) => purpose === "improvement_reapply_edits")).toEqual(
    [],
  );
  expect(rows()[0]!.state).toBe("applied");
});

it("当て直しの AI の呼び出しに失敗したときは、当て直しの失敗の文を残す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  f.git.commitOnRemote(f.home, "main", "同じ行", { "docs/rule.md": "# 規約\n- 既存\n- 別\n" });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_reapply_edits")
      return err({ kind: "execution" as const, message: "Fireworks の実行に失敗しました。" });
    return previous(params);
  });
  await adoptItem(item.id);
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect(run.failures.map((failure) => failure.reason)).toEqual([
    "最新の内容に変更を当て直す AI の呼び出しに失敗しました。",
  ]);
});

it("当て直しの編集が当てられないときは、同じセッションで理由を添えて 1 回だけやり直させる", async () => {
  prepare();
  lesson("L");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  f.git.commitOnRemote(f.home, "main", "同じ行", { "docs/rule.md": "# 規約\n- 既存\n- 別\n" });
  let attempts = 0;
  sessions.set((params) => {
    if (params.purpose === "improvement_reapply_edits") {
      attempts++;
      if (attempts === 1)
        return ok(
          completion(
            JSON.stringify({
              comment: "当て直した",
              loosensVerification: false,
              justification: null,
              edits: [{ path: "docs/rule.md", op: "replace", old: "存在しない", new: "x" }],
            }),
          ),
        );
      return ok(
        completion(
          JSON.stringify({
            comment: "当て直した",
            loosensVerification: false,
            justification: null,
            edits: [
              {
                path: "docs/rule.md",
                op: "replace",
                old: `# 規約\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 索引を確かめる\n>>>>>>> theirs\n`,
                new: "# 規約\n- 既存\n- 索引を確かめる\n",
              },
            ],
          }),
        ),
      );
    }
    return defaultReply(params);
  });
  await adoptItem(item.id);
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  expect(rows()[0]!.state).toBe("applied");
  expect(attempts).toBe(2);
  const calls = sessions.calls.filter((call) => call.purpose === "improvement_reapply_edits");
  expect(calls).toHaveLength(2);
  expect(calls[1]!.prompt).toContain("前の回答の修正点");
  expect(calls[1]!.sessionId).toBe(calls[0]!.sessionId);
  expect(
    f.agent.opened.filter(
      (params) => params.readOnlyTools !== undefined && params.cwd.includes("/apply-"),
    ),
  ).toHaveLength(1);
});

it("push を拒まれたときは、変更の単位を採用済みに戻し、失敗の理由を反映の回に残す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  vi.spyOn(f.git, "push" as never);
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect([run.state, rows()[0]!.state, run.failures]).toEqual([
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
  expect(eventSummary(row!.id)).toEqual([
    { kind: "adopted", path: null, detail: null, count: null, failures: null },
    { kind: "apply_failed", path: null, detail: null, count: null, failures: run.failures },
    { kind: "apply_started", path: null, detail: null, count: 1, failures: null },
    { kind: "created", path: null, detail: null, count: 1, failures: null },
  ]);
});

it("反映の回の後片付けが失敗しても、次の反映は反映中のままにならずに受け付ける", async () => {
  prepare();
  lesson("L");
  lesson("M", "project", "索引の順を確かめる");
  sessions.wrap((params, previous) => {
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
      const second = params.prompt.includes("索引の順を確かめる");
      return ok(
        completion(
          JSON.stringify(
            second
              ? {
                  ...proposal,
                  edits: [{ path: "docs/other.md", op: "create", content: "索引を確かめる\n" }],
                }
              : proposal,
          ),
        ),
      );
    }
    return previous(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(rows()).toHaveLength(2);
  const [first, second] = rows();
  const [firstItem] = itemsOf(first!.id);
  const [secondItem] = itemsOf(second!.id);
  await adoptItem(firstItem!.id);
  const pushing = deferred();
  const release = deferred();
  f.git.before("improvement.push", async () => {
    pushing.resolve();
    await release.promise;
  });
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: firstItem!.id }]);
  await pushing.promise;
  f.db.delete(improvements).where(eq(improvements.id, first!.id)).run();
  release.resolve();
  await f.runner.improvements.idle();
  await adoptItem(secondItem!.id);
  expect(await applyItems([{ itemId: secondItem!.id }])).toMatchObject({
    status: 202,
    body: { state: "applying" },
  });
  await f.runner.improvements.idle();
});

it("変更の単位にコメントすると AI が返信し、差分を直すと題と本文と差分が更新され、返信中は操作できない", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  f.db
    .update(improvements)
    .set({ appliedCommit: f.git.remoteHeadOf(f.home, "main") })
    .where(eq(improvements.id, row!.id))
    .run();
  sessions.set((params) => {
    if (params.purpose === "improvement_comment_reply")
      return ok(
        completion(
          JSON.stringify({
            reply: "直しました",
            edits: [
              {
                path: "docs/rule.md",
                op: "replace",
                old: "# 規約\n- 既存\n",
                new: "# 規約\n- 既存\n- 索引を確かめる\n- 追加\n",
              },
            ],
            title: "新しい題",
            body: "新しい本文",
            loosensVerification: false,
            justification: null,
          }),
        ),
      );
    return defaultReply(params);
  });
  const { release } = hold("improvement_comment_reply");
  const submitted = await respond(`/improvement-items/${item.id}/comments`, { body: "追加して" });
  expect(submitted.status).toBe(202);
  expect(submitted.body).toEqual({
    comment: {
      id: expect.any(String),
      author: "developer",
      body: "追加して",
      quote: null,
      changedDiff: false,
      failed: false,
      createdAt: expect.any(Number),
    },
  });
  expect(itemsOf(row!.id)[0]!.replyingSince).not.toBeNull();
  expect(await adoptItem(item.id)).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "AI が返信しています。終わるまで待ってください" } },
  });
  expect(await respond(`/improvement-items/${item.id}/comments`, { body: "追加で" })).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "AI が返信しています。終わるまで待ってください" } },
  });
  expect(await rejectItem(item.id, "不要")).toEqual({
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
  expect([
    afterItem.replyingSince,
    after.state,
    after.title,
    after.body,
    after.appliedCommit,
  ]).toEqual([null, "open", "新しい題", "新しい本文", null]);
  expect(afterItem.session).toMatchObject({
    id: expect.any(String),
    agent: "claude",
    apiProvider: "default",
    model: "fake",
    criteriaTip: expect.any(String),
    diffHash: expect.any(String),
  });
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
  expect(eventSummary(row!.id)).toEqual([
    { kind: "created", path: null, detail: null, count: 1, failures: null },
    { kind: "diff_fixed", path: "docs/rule.md", detail: null, count: null, failures: null },
  ]);
});

it("コメントに引用を付けると本文と別に保存され、AI への返信の入力に引用の行と位置が渡る", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  sessions.set((params) => {
    if (params.purpose === "improvement_comment_reply")
      return ok(
        completion(
          JSON.stringify({
            reply: "引用の行について答えました",
            edits: null,
            title: null,
            body: null,
            loosensVerification: false,
            justification: null,
          }),
        ),
      );
    return defaultReply(params);
  });
  const quote = {
    source: "diff" as const,
    path: "docs/rule.md",
    start: 2,
    end: 1,
    lines: ["- 索引を確かめる", ""],
  };
  const submitted = await respond(`/improvement-items/${item.id}/comments`, {
    body: "この行は何のためですか?",
    quote,
  });
  expect(submitted.status).toBe(202);
  expect(submitted.body).toEqual({
    comment: {
      id: expect.any(String),
      author: "developer",
      body: "この行は何のためですか?",
      quote,
      changedDiff: false,
      failed: false,
      createdAt: expect.any(Number),
    },
  });
  await f.runner.improvements.idle();
  const saved = f.db
    .select()
    .from(improvementComments)
    .where(eq(improvementComments.itemId, item.id))
    .all();
  expect(saved.map((comment) => [comment.author, comment.body, comment.quote])).toEqual([
    ["developer", "この行は何のためですか?", quote],
    ["ai", "引用の行について答えました", null],
  ]);
  const prompt = sessions.calls
    .filter((call) => call.purpose === "improvement_comment_reply")
    .at(-1)!.prompt;
  expect(prompt).toContain("開発者のコメント\nこの行は何のためですか?");
  expect(prompt).toContain("開発者のコメントの引用\n差分 docs/rule.md 行 2〜1\n- 索引を確かめる\n");
});

it("変更の単位を理由を書いて却下すると画面から消え、最後の変更の単位なら改善案は却下されて教訓が対象から外れる", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  expect(await rejectItem(item.id, "要らない")).toEqual({
    status: 200,
    body: { state: "rejected" },
  });
  expect(rows()[0]!.state).toBe("rejected");
  expect(rows()[0]!.rejectReason).toBe("要らない");
  expect(lessonRow().dismissedAt).not.toBeNull();
  expect(eventSummary(row!.id)).toEqual([
    { kind: "created", path: null, detail: null, count: 1, failures: null },
    {
      kind: "rejected",
      path: null,
      detail: "要らない",
      count: null,
      failures: null,
    },
  ]);
});

it("反映に失敗したときの AI との会話は、差分を直すと変更の単位を未判定に戻し、やり直しても同じスレッドに積む", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  f.db
    .update(improvements)
    .set({ commitType: "fix", changeType: "structural" })
    .where(eq(improvements.id, row!.id))
    .run();
  await adoptItem(item.id);
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_failure_reply")
      return ok(
        completion(
          JSON.stringify(
            params.prompt.includes("開発者の文\n直して")
              ? {
                  reply: "直して提案しなおしました",
                  edits: [
                    {
                      path: "docs/rule.md",
                      op: "replace",
                      old: "# 規約\n- 既存\n",
                      new: "# 規約\n- 既存\n- 索引を確かめる\n- 失敗を直した\n",
                    },
                  ],
                  title: "失敗を直した題",
                  body: "失敗を直した本文",
                  loosensVerification: false,
                  justification: null,
                }
              : {
                  reply: params.prompt.includes("開発者の文\n三度目")
                    ? "三度目の返信"
                    : "続きの返信",
                  edits: null,
                  title: null,
                  body: null,
                  loosensVerification: false,
                  justification: null,
                },
          ),
        ),
      );
    return previous(params);
  });
  const submitted = await respond(`/improvements/apply/${run.id}/messages`, {
    body: "直して",
  });
  expect(submitted.status).toBe(202);
  await f.runner.improvements.idle();
  const afterRow = rows()[0]!;
  const afterItem = itemsOf(row!.id)[0]!;
  expect([afterRow.state, afterItem.conflictResolved, afterRow.appliedCommit]).toEqual([
    "open",
    false,
    null,
  ]);
  expect([afterItem.before, afterItem.after]).toEqual([
    original,
    "# 規約\n- 既存\n- 索引を確かめる\n- 失敗を直した\n",
  ]);
  expect([afterRow.title, afterRow.body, afterRow.commitType, afterRow.changeType]).toEqual([
    "失敗を直した題",
    "失敗を直した本文",
    "fix",
    "structural",
  ]);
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
  expect(
    improvementEventsList()
      .filter((event) => event.kind === "diff_fixed")
      .map(({ improvementId, path }) => ({ improvementId, path })),
  ).toEqual([{ improvementId: row!.id, path: "docs/rule.md" }]);
  const threadAfter = f.db
    .select()
    .from(improvementApplyRuns)
    .where(eq(improvementApplyRuns.id, run.id))
    .get()!;
  expect(threadAfter.replyingSince).toBeNull();
  expect(threadAfter.session).toMatchObject({
    id: expect.any(String),
    agent: "claude",
    apiProvider: "default",
    model: "fake",
    criteriaTip: expect.any(String),
    diffHashes: [{ improvementId: row!.id, diffHash: expect.any(String) }],
  });
  await adoptItem(item.id);
  f.git.failNext("improvement.push", "! [rejected] again");
  const retried = await applyItems([{ itemId: item.id }], run.id);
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
  const retriedThread = f.db
    .select()
    .from(improvementApplyRuns)
    .where(eq(improvementApplyRuns.id, run.id))
    .get()!;
  expect(retriedThread.session!.diffHashes).toEqual([
    { improvementId: row!.id, diffHash: expect.any(String) },
  ]);
  await respond(`/improvements/apply/${retryRun.id}/messages`, { body: "続き" });
  await f.runner.improvements.idle();
  expect(
    f.db
      .select()
      .from(improvementFailureMessages)
      .where(eq(improvementFailureMessages.threadId, run.id))
      .all()
      .at(-1),
  ).toMatchObject({ author: "ai", body: "続きの返信", changedDiff: false });
  const failureSessions = f.agent.opened.filter((params) => params.cwd.includes("failure-"));
  expect(failureSessions.map((params) => params.resume)).toEqual([false, true]);
  expect(failureSessions.at(-1)!.sessionId).toBe(retriedThread.session!.id);
  const script = (f.agent as unknown as { script: { session_resume?: unknown } }).script;
  script.session_resume = "fail";
  const beforeFresh = f.agent.opened.length;
  await respond(`/improvements/apply/${retryRun.id}/messages`, { body: "三度目" });
  await f.runner.improvements.idle();
  const freshPrompt = sessions.calls
    .filter((call) => call.purpose === "improvement_failure_reply")
    .at(-1)!.prompt;
  expect(freshPrompt).toContain("スレッドの履歴");
  expect(freshPrompt).toContain("開発者: 直して");
  expect(freshPrompt).toContain("AI (差分を変えた): 直して提案しなおしました");
  expect(freshPrompt).toContain("開発者の文\n三度目");
  expect(
    f.agent.opened
      .slice(beforeFresh)
      .filter((params) => params.cwd.includes("failure-"))
      .map((params) => params.resume),
  ).toEqual([true, false]);
  expect(
    f.db
      .select()
      .from(improvementFailureMessages)
      .where(eq(improvementFailureMessages.threadId, run.id))
      .all()
      .at(-1),
  ).toMatchObject({ author: "ai", body: "三度目の返信", changedDiff: false });
});

it("ランナーを起動し直すと、返信中の印を消し、反映中の回が既定ブランチに入っていれば反映済み、入っていなければ採用済みに戻す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const applied = rows()[0]!;
  f.db.update(improvements).set({ state: "applying" }).where(eq(improvements.id, row!.id)).run();
  f.db
    .update(improvementItems)
    .set({ replyingSince: 1 })
    .where(eq(improvementItems.id, item.id))
    .run();
  f.db
    .update(improvementApplyRuns)
    .set({ state: "applying", finishedAt: null, replyingSince: 1 })
    .run();
  expect(applied.appliedCommit).not.toBeNull();
  await f.restart();
  await f.runner.improvements.recover();
  const recovered = rows()[0]!;
  expect(itemsOf(row!.id)[0]!.replyingSince).toBeNull();
  expect(recovered.state).toBe("applied");
  const recoveredRun = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect([recoveredRun.state, recoveredRun.replyingSince]).toEqual(["done", null]);
  expect(
    improvementEventsList()
      .filter((event) => event.kind === "apply_succeeded")
      .map((event) => event.count),
  ).toEqual([1, 1]);
});

it("起動時の後始末で、既定ブランチに入っていない反映中の改善案は、変更の単位を採用済みに戻して反映の回を失敗にする", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  f.db.update(improvements).set({ state: "applying" }).where(eq(improvements.id, row!.id)).run();
  f.db
    .update(improvementItems)
    .set({ replyingSince: 1 })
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
    recoveredItem.replyingSince,
    rows()[0]!.state,
    run.state,
    run.failures.map((failure) => failure.reason),
  ]).toEqual([
    null,
    "adopted",
    "failed",
    ["反映の途中でランナーが止まりました。もう一度反映してください"],
  ]);
  expect(
    improvementEventsList()
      .filter((event) => event.improvementId === row!.id && event.kind === "apply_failed")
      .map((event) => event.failures?.map((failure) => failure.reason)),
  ).toEqual([["反映の途中でランナーが止まりました。もう一度反映してください"]]);
  expect(
    (
      await f.runner.improvements.apply({
        improvements: [await improvementRef(item.id)],
      })
    ).isOk(),
  ).toBe(true);
  await f.runner.improvements.idle();
  expect(rows()[0]!.state).toBe("applied");
});

it("起動時の後始末でハーネスの改善案を反映済みに直したら、手元の clone を 1 回進めて、新しい版を取り込む", async () => {
  const harness = prepareHarness();
  lesson("H", "harness");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  const landed = f.git.commitOnRemote(harness, "main", "入れた", {
    "harness/guidelines/core/rule.md": "# 規約\n- 既存\n- 索引を確かめる\n",
  });
  f.db
    .update(improvements)
    .set({ state: "applying", appliedCommit: landed })
    .where(eq(improvements.id, row!.id))
    .run();
  f.db
    .update(improvementItems)
    .set({ replyingSince: 1 })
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
  ]).toEqual(["applied", 1, landed, landed]);
});

it("起動時の後始末で手元の clone を進められないときは、変更の単位に注意を書く", async () => {
  const harness = prepareHarness();
  lesson("H", "harness");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  const landed = f.git.commitOnRemote(harness, "main", "入れた", {
    "harness/guidelines/core/rule.md": "# 規約\n- 既存\n- 索引を確かめる\n",
  });
  f.git.edit(harness, "memo.md");
  f.db
    .update(improvements)
    .set({ state: "applying", appliedCommit: landed })
    .where(eq(improvements.id, row!.id))
    .run();
  f.db
    .update(improvementItems)
    .set({ replyingSince: 1 })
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
    landed,
  ]);
});

it("ハーネスの改善案を反映すると、手元の clone を 1 回進め、進められないときは変更の単位に注意を書く", async () => {
  const harness = prepareHarness();
  lesson("H", "harness");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  const before = f.git.calls.length;
  await applyItems([{ itemId: item.id }]);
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
  await adoptItem(item.id);
  await applyItems([{ itemId: item.id }]);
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
  await adoptItem(item.id);
  f.db.update(projects).set({ removedAt: 1 }).where(eq(projects.id, "p")).run();
  expect(await applyItems([{ itemId: item.id }])).toEqual({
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
  await adoptItem(item.id);
  harnessBuild.build.mockImplementation(async (workspace) => {
    f.git.edit(workspace, "harness/codex-agents/generated.toml", "generated\n");
    return ok(undefined);
  });
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect([after.state, f.git.remoteHeadOf(harness, "main")]).toEqual([
    "applied",
    after.appliedCommit,
  ]);
  expect(
    f.git.commits.get(after.appliedCommit!)!.files["harness/codex-agents/generated.toml"],
  ).toBe("generated\n");
  expect(itemsOf(row!.id).map((entry) => entry.path)).toEqual(["harness/guidelines/core/rule.md"]);
});

it("ハーネスの生成物を作り直せないときは反映せず、失敗の理由を残す", async () => {
  const harness = prepareHarness();
  lesson("H", "harness");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  const beforeRemote = f.git.remoteHeadOf(harness, "main");
  harnessBuild.build.mockImplementationOnce(async () => err({ message: "生成に失敗" }));
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect([
    rows()[0]!.state,
    run.failures.map((failure) => failure.reason),
    f.git.remoteHeadOf(harness, "main"),
  ]).toEqual([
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
  await adoptItem(item.id);
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  expect([rows()[0]!.state, f.git.remoteHeadOf(harness, "main")]).toEqual([
    "applied",
    rows()[0]!.appliedCommit,
  ]);
  expect(complete.mock.calls.some(([p]) => p.purpose === "harness_diff")).toBe(true);
});

it("反映の要求は、採用していない改善案や diffHash の違う改善案を断り、ほかの反映が動いているあいだも断る", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  expect(await applyItems([{ itemId: item.id }])).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "この改善案は操作できません。" } },
  });
  await adoptItem(item.id);
  const ref = await improvementRef(item.id);
  expect(
    await respond("/improvements/apply", {
      improvements: [{ ...ref, diffHash: "wrong" }],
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
    await respond("/improvements/apply", {
      improvements: [{ improvementId: "none", diffHash: "x" }],
    }),
  ).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "改善案が見つかりません。" } },
  });
});
it("改善案を採用して反映すると、変更の単位をすべてまとめて反映し、改善案のブランチを消す", async () => {
  prepare();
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
      branch: null,
      baseCommit: null,
      headCommit: null,
      title: "二つの変更",
      body: "",
      loosensVerification: false,
      justification: null,
      judgments: null,
      state: "open",
      rejectReason: null,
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
        before: original,
        after: "# 規約\n- 既存\n- 索引を確かめる\n",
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
        before: null,
        after: "G2\n",
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    .run();
  expect((await applyItems([{ itemId: "item-a" }])).status).toBe(409);
  await adoptItem("item-a");
  expect(rows().find((row) => row.id === "two")!.state).toBe("adopted");
  await applyItems([{ itemId: "item-a" }]);
  await f.runner.improvements.idle();
  const applied = rows().find((row) => row.id === "two")!;
  expect(applied.state).toBe("applied");
  expect(f.git.remoteHeadOf(f.home, "main")).toBe(applied.appliedCommit);
  expect(f.git.branches(f.home)).toEqual(["main"]);
  expect(itemsOf("two").map((item) => item.path)).toEqual(["docs/rule.md", "guide.md"]);
});

it("同じ回の前の組で作った改善案に教訓を attach すると、題と本文と差分を作り直し、教訓の対応とコメントを保つ", async () => {
  prepare();
  seedPersonalGroups({ id: "M", statement: "再起動の確認を足す" });
  let existingId = "";
  let existingItemId = "";
  const attached = {
    title: "設計の規約に索引と再起動を足す",
    body: "2 件をまとめた本文",
    commitType: "fix",
    changeType: "structural",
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
  sessions.set((params) => {
    if (params.purpose === "improvement_group") {
      if (params.prompt.includes('"id":"M"')) {
        const existing = rows()[0]!;
        existingId = existing.id;
        existingItemId = itemsOf(existing.id)[0]!.id;
        f.db
          .update(improvements)
          .set({ appliedCommit: f.git.remoteHeadOf(f.home, "main") })
          .where(eq(improvements.id, existing.id))
          .run();
        f.db
          .insert(improvementComments)
          .values({
            id: "c1",
            itemId: existingItemId,
            author: "developer",
            body: "前の質問",
            changedDiff: false,
            failed: false,
            createdAt: 5,
          })
          .run();
        f.db
          .update(improvementItems)
          .set({ error: "前の注意" })
          .where(eq(improvementItems.id, existingItemId))
          .run();
        return ok(
          completion(JSON.stringify([{ op: "attach", lessons: ["M"], improvement: existing.id }])),
        );
      }
      return ok(completion(JSON.stringify(firstGroupActions())));
    }
    if (params.purpose === "improvement_edits") {
      if (params.prompt.includes("再起動の確認を足す"))
        return ok(completion(JSON.stringify(attached)));
      return ok(completion(JSON.stringify(proposal)));
    }
    return defaultReply(params);
  });
  await round();
  expect(rows().map((row) => row.id)).toEqual([existingId]);
  const row = rows()[0]!;
  expect([
    row.title,
    row.body,
    row.commitType,
    row.changeType,
    row.state,
    row.appliedCommit,
  ]).toEqual([attached.title, attached.body, "fix", "structural", "open", null]);
  expect(
    itemsOf(row.id).map((item) => [item.id, item.path, item.error, item.before, item.after]),
  ).toEqual([
    [
      existingItemId,
      "docs/rule.md",
      null,
      original,
      "# 規約\n- 既存\n- 索引を確かめる\n- 再起動する\n",
    ],
  ]);
  expect(
    f.db
      .select()
      .from(improvementComments)
      .where(eq(improvementComments.itemId, existingItemId))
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
  ).toEqual(["A000", "M"]);
  expect(
    eventSummary(existingId)
      .map((event) => event.kind)
      .sort(),
  ).toEqual(["created", "lessons_added"]);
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
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_group")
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
    return previous(params);
  });
  await round();
  expect(rows()).toEqual([]);
  const prompts = sessions.calls
    .filter((call) => call.purpose === "improvement_group")
    .map((call) => call.prompt);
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

it("（US-089）レビュー指摘から作った教訓は、直す先がハーネス・プロジェクト・アプリのそれぞれのリポジトリの改善案になる", async () => {
  const appRepo = f.appRepository;
  f.git.init(appRepo, {
    files: {
      "docs/improvement-criteria.md": defaultCriteria,
      "harness/skills/dev-spec/SKILL.md": "---\nname: dev-spec\ndescription: 設計\n---\n",
      "harness/guidelines/core/rule.md": original,
      "docs/rule.md": original,
    },
  });
  f.git.addRemote(appRepo);
  f.git.init(f.home, { files: { "docs/rule.md": original } });
  f.git.addRemote(f.home);
  setImprovementState();
  const statement = "レビューでは同じ形の箇所を全部確かめる";
  lesson("H", "harness", statement, "p", "review_finding");
  lesson("P", "project", statement, "p", "review_finding");
  lesson("A", "app", statement, "p", "review_finding");
  await round();
  const summary = rows()
    .map((row) => ({
      target: row.target,
      repositoryPath: row.repositoryPath,
      lessons: f.db
        .select({ lessonId: improvementLessons.lessonId })
        .from(improvementLessons)
        .where(eq(improvementLessons.improvementId, row.id))
        .all()
        .map((link) => link.lessonId)
        .sort(),
      items: itemsOf(row.id)
        .map((item) => item.path)
        .sort(),
    }))
    .sort((a, b) => a.target.localeCompare(b.target));
  expect(summary).toEqual([
    {
      target: "app",
      repositoryPath: appRepo,
      lessons: ["A"],
      items: ["docs/rule.md"],
    },
    {
      target: "harness",
      repositoryPath: appRepo,
      lessons: ["H"],
      items: ["harness/guidelines/core/rule.md"],
    },
    {
      target: "project",
      repositoryPath: f.home,
      lessons: ["P"],
      items: ["docs/rule.md"],
    },
  ]);
});

it("同じ回で、同じリポジトリの同じファイルを変える改善案も作られ、先に作った案の変更が入った作業場所で AI が編集する", async () => {
  prepare();
  seedPersonalGroups({ id: "M", statement: "再起動を足す" });
  let activeEdits = 0;
  let maxEdits = 0;
  let secondWorkspace = "";
  sessions.wrap(async (params, previous) => {
    if (params.purpose === "improvement_group") {
      if (params.prompt.includes('"id":"M"'))
        return ok(completion(JSON.stringify([{ op: "create", lessons: ["M"] }])));
      return ok(completion(JSON.stringify(firstGroupActions())));
    }
    if (params.purpose === "improvement_edits") {
      activeEdits++;
      maxEdits = Math.max(maxEdits, activeEdits);
      try {
        if (params.prompt.includes("再起動を足す")) {
          secondWorkspace = params.cwd;
          expect(readFileSync(join(params.cwd, "docs/rule.md"), "utf8")).toBe(
            "# 規約\n- 既存\n- 索引を確かめる\n",
          );
          return ok(
            completion(
              JSON.stringify({
                ...proposal,
                title: "再起動を足す",
                edits: [
                  {
                    path: "docs/rule.md",
                    op: "replace",
                    old: "# 規約\n- 既存\n- 索引を確かめる\n",
                    new: "# 規約\n- 既存\n- 索引を確かめる\n- 再起動する\n",
                  },
                ],
              }),
            ),
          );
        }
        return ok(completion(JSON.stringify(proposal)));
      } finally {
        activeEdits--;
      }
    }
    return previous(params);
  });
  await round();
  expect(maxEdits).toBe(1);
  expect(secondWorkspace).toContain("improvements/worktrees/");
  const list = rows();
  expect(list).toHaveLength(2);
  const [first, second] = list;
  expect(itemsOf(first!.id).map((item) => [item.before, item.after])).toEqual([
    [original, "# 規約\n- 既存\n- 索引を確かめる\n"],
  ]);
  expect(itemsOf(second!.id).map((item) => [item.before, item.after])).toEqual([
    ["# 規約\n- 既存\n- 索引を確かめる\n", "# 規約\n- 既存\n- 索引を確かめる\n- 再起動する\n"],
  ]);
});

it("コメントで前の案の差分を変えたときは、次に作業場所を作るときに上の案を当て直し、差分が変われば open に戻して採用を取り消す", async () => {
  prepare();
  seedPersonalGroups({ id: "M", statement: "索引を置き換える" });
  sessions.wrap(async (params, previous) => {
    if (params.purpose === "improvement_group") {
      if (params.prompt.includes('"id":"M"'))
        return ok(completion(JSON.stringify([{ op: "create", lessons: ["M"] }])));
      return ok(completion(JSON.stringify(firstGroupActions())));
    }
    if (params.purpose === "improvement_edits") {
      if (params.prompt.includes("索引を置き換える"))
        return ok(
          completion(
            JSON.stringify({
              ...proposal,
              title: "索引を再起動に置き換える",
              edits: [
                {
                  path: "docs/rule.md",
                  op: "replace",
                  old: "- 索引を確かめる\n",
                  new: "- 再起動する\n",
                },
              ],
            }),
          ),
        );
      return ok(completion(JSON.stringify(proposal)));
    }
    return previous(params);
  });
  await round();
  const list = rows();
  expect(list).toHaveLength(2);
  const [first, second] = list;
  await adoptItem(itemsOf(second!.id)[0]!.id);
  f.db
    .insert(improvements)
    .values({
      id: "later",
      source: "lessons",
      target: "personal",
      projectId: null,
      repositoryPath: f.home,
      defaultBranch: "main",
      branch: null,
      baseCommit: null,
      headCommit: null,
      title: "後から作った案",
      body: "本文",
      loosensVerification: false,
      justification: null,
      judgments: null,
      state: "open",
      rejectReason: null,
      appliedCommit: null,
      appliedAt: null,
      createdAt: f.runner.runtime.options.clock.now() + 1000,
      updatedAt: f.runner.runtime.options.clock.now() + 1000,
    })
    .run();
  f.db
    .insert(improvementItems)
    .values({
      id: "later-item",
      improvementId: "later",
      path: "docs/other.md",
      before: null,
      after: "別\n",
      replyingSince: null,
      conflictResolved: false,
      error: null,
      createdAt: f.runner.runtime.options.clock.now() + 1000,
      updatedAt: f.runner.runtime.options.clock.now() + 1000,
    })
    .run();
  sessions.set((params) => {
    if (params.purpose === "improvement_comment_reply") {
      if (params.prompt.includes("docs/other.md"))
        return ok(
          completion(
            JSON.stringify({
              reply: "後からの質問に答えました",
              edits: null,
              title: null,
              body: null,
              loosensVerification: false,
              justification: null,
            }),
          ),
        );
      return ok(
        completion(
          JSON.stringify({
            reply: "索引の案を直しました",
            edits: [
              {
                path: "docs/rule.md",
                op: "replace",
                old: "# 規約\n- 既存\n",
                new: "# 規約\n- 既存\n- 索引を確かめる\n- Aを直した\n",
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
    if (params.purpose === "improvement_rebase")
      return ok(
        completion(
          JSON.stringify({
            comment: "上の案の衝突を直しました",
            loosensVerification: false,
            justification: null,
            edits: [
              {
                path: "docs/rule.md",
                op: "replace",
                old: `# 規約\n- 既存\n<<<<<<< ours\n- 索引を確かめる\n- Aを直した\n=======\n- 再起動する\n>>>>>>> theirs\n`,
                new: "# 規約\n- 既存\n- 索引を確かめる\n- Aを直した\n- 再起動する\n",
              },
            ],
          }),
        ),
      );
    return defaultReply(params);
  });
  await respond(`/improvement-items/${itemsOf(first!.id)[0]!.id}/comments`, {
    body: "索引の案を直して",
  });
  await f.runner.improvements.idle();
  expect(itemsOf(first!.id).map((item) => [item.before, item.after])).toEqual([
    [original, "# 規約\n- 既存\n- 索引を確かめる\n- Aを直した\n"],
  ]);
  await respond("/improvement-items/later-item/comments", { body: "確認" });
  await f.runner.improvements.idle();
  const updated = rows().find((row) => row.id === second!.id)!;
  expect(updated.state).toBe("open");
  expect(itemsOf(second!.id).map((item) => [item.before, item.after])).toEqual([
    [
      "# 規約\n- 既存\n- 索引を確かめる\n- Aを直した\n",
      "# 規約\n- 既存\n- 索引を確かめる\n- Aを直した\n- 再起動する\n",
    ],
  ]);
  const updatedItem = itemsOf(second!.id)[0]!;
  expect([updatedItem.conflictResolved, updatedItem.error]).toEqual([
    true,
    "上の案の衝突を直しました",
  ]);
  expect(
    eventSummary(second!.id)
      .map((event) => event.kind)
      .sort(),
  ).toEqual(["adopted", "conflict_resolved", "created", "unadopted"]);
});

it("attach の保存直前に先の改善案が却下されていたら、教訓は次の回に回して何も保存しない", async () => {
  prepare();
  seedPersonalGroups({ id: "M", statement: "再起動の確認を足す" });
  let existingId = "";
  sessions.set((params) => {
    if (params.purpose === "improvement_group") {
      if (params.prompt.includes('"id":"M"')) {
        existingId = rows()[0]!.id;
        return ok(
          completion(JSON.stringify([{ op: "attach", lessons: ["M"], improvement: existingId }])),
        );
      }
      return ok(completion(JSON.stringify(firstGroupActions())));
    }
    if (params.purpose === "improvement_edits") {
      if (params.prompt.includes("再起動の確認を足す")) {
        f.db
          .update(improvements)
          .set({ state: "rejected" })
          .where(eq(improvements.id, existingId))
          .run();
        return ok(completion(JSON.stringify(proposal)));
      }
      return ok(completion(JSON.stringify(proposal)));
    }
    return defaultReply(params);
  });
  await round();
  expect(rows()).toEqual([
    expect.objectContaining({
      id: existingId,
      title: proposal.title,
      state: "rejected",
    }),
  ]);
  expect(lessonRow("M").dismissedAt).toBeNull();
  expect(
    f.db.select().from(improvementLessons).where(eq(improvementLessons.lessonId, "M")).all(),
  ).toEqual([]);
  expect(improvementState()!.lastError).toBeNull();
  expect(retryItems()).toContainEqual({ kind: "lesson", refId: "M" });
});

it("attach の保存直前に先の改善案の変更の単位が返信中になっていたら、教訓は次の回に回して何も保存しない", async () => {
  prepare();
  seedPersonalGroups({ id: "M", statement: "再起動の確認を足す" });
  let existingId = "";
  sessions.set((params) => {
    if (params.purpose === "improvement_group") {
      if (params.prompt.includes('"id":"M"')) {
        existingId = rows()[0]!.id;
        return ok(
          completion(JSON.stringify([{ op: "attach", lessons: ["M"], improvement: existingId }])),
        );
      }
      return ok(completion(JSON.stringify(firstGroupActions())));
    }
    if (params.purpose === "improvement_edits") {
      if (params.prompt.includes("再起動の確認を足す")) {
        const existingItem = itemsOf(existingId)[0]!;
        f.db
          .update(improvementItems)
          .set({ replyingSince: 100 })
          .where(eq(improvementItems.id, existingItem.id))
          .run();
        return ok(completion(JSON.stringify(proposal)));
      }
      return ok(completion(JSON.stringify(proposal)));
    }
    return defaultReply(params);
  });
  await round();
  expect(rows()[0]!.title).toBe(proposal.title);
  expect(lessonRow("M").dismissedAt).toBeNull();
  expect(
    f.db.select().from(improvementLessons).where(eq(improvementLessons.lessonId, "M")).all(),
  ).toEqual([]);
  expect(improvementState()!.lastError).toBeNull();
  expect(retryItems()).toContainEqual({ kind: "lesson", refId: "M" });
});

it("直す先の設定が無いハーネスの教訓は、組分けの AI を呼ばずに飛ばす", async () => {
  prepare();
  lesson("H", "harness");
  await round();
  expect(sessions.calls).toEqual([]);
  expect(rows()).toEqual([]);
  expect(lessonRow("H").dismissedAt).toBeNull();
  expect(improvementState()!.lastError).toBeNull();
});

it("登録を解除したプロジェクトの教訓は、組分けの AI を呼ばずに飛ばす", async () => {
  prepare();
  lesson("L");
  f.db.update(projects).set({ removedAt: 1 }).where(eq(projects.id, "p")).run();
  await round();
  expect(sessions.calls).toEqual([]);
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
  await adoptItem(item.id);
  let fetches = 0;
  f.git.before("improvement.fetchTip", () => {
    fetches++;
    if (fetches === 2) f.git.commitOnRemote(f.home, "main", "別の変更", { "other.md": "別\n" });
  });
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  expect(rows()[0]!.state).toBe("applied");
  expect(f.git.calls.filter((call) => call.method === "improvement.push")).toHaveLength(2);
  expect(sessions.calls.filter((call) => call.purpose === "improvement_reapply_edits")).toEqual([]);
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
  let fail = true;
  sessions.wrap((params, previous) => {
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
    return previous(params);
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
  await adoptItem(item.id);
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
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  expect(rows()[0]!.state).toBe("applied");
});

it("アプリのリポジトリの基準のファイルを読めないときは、回の失敗の理由に書いて改善案を作らない", async () => {
  prepare();
  lesson("L");
  f.git.commit(appRepository(), "基準を消す", { "docs/improvement-criteria.md": null });
  await round();
  expect(rows()).toEqual([]);
  expect(sessions.calls).toEqual([]);
  expect(lessonRow("L").dismissedAt).toBeNull();
  expect(improvementState()!.lastError).toBe("改善案を作る基準のファイルを読めませんでした。");
  expect(roundEventSummary()).toEqual(
    sortRound([
      {
        step: "pick",
        kind: "step_started",
        refId: null,
        subject: null,
        detail: null,
        count: null,
        total: 0,
      },
      {
        step: "pick",
        kind: "step_finished",
        refId: null,
        subject: null,
        detail: null,
        count: 0,
        total: 0,
      },
      {
        step: "summarize",
        kind: "step_started",
        refId: null,
        subject: null,
        detail: null,
        count: null,
        total: 0,
      },
      {
        step: "summarize",
        kind: "step_finished",
        refId: null,
        subject: null,
        detail: null,
        count: 0,
        total: 0,
      },
      {
        step: "propose",
        kind: "proposal_failed",
        refId: null,
        subject: null,
        detail: "改善案を作る基準のファイルを読めませんでした。",
        count: null,
        total: null,
      },
    ]),
  );
});

it("基準を直す案の反映で CI が失敗したときは失敗の理由を残し、もう一度反映すると同じ PR を使って merge できる", async () => {
  const appRepo = appRepository();
  f.git.addRemote(appRepo);
  const base = f.git.remoteHeadOf(appRepo, "main")!;
  const before = f.git.fileAt(appRepo, base, "docs/improvement-criteria.md") ?? "";
  f.db
    .insert(improvements)
    .values({
      id: "crit",
      source: "criteria",
      target: "app",
      projectId: null,
      repositoryPath: appRepo,
      defaultBranch: "main",
      branch: null,
      baseCommit: null,
      headCommit: null,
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
      before,
      after: "# 改善案を作る基準\n\n## 改善案を作る基準 (直した)\n",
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
      | undefined) ?? null;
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
        match: "^pr list --head mantra/improve-crit --state merged --json mergeCommit,headRefOid$",
        stdout: "[]",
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
        match:
          "^pr merge 12 --squash --match-head-commit [0-9a-f]+ --subject 📝 docs: \\[BEHAVIORAL\\] 基準を直す --body 本文",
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
  await adoptItem("crit-item");
  const apply = async (retryRunId?: string) => {
    await applyItems([{ itemId: "crit-item" }], retryRunId);
    await f.runner.improvements.idle();
    return f.db.select().from(improvementApplyRuns).all().at(-1)!;
  };
  const first = await apply();
  expect([first.state, first.failures.map((failure) => failure.reason)]).toEqual([
    "failed",
    ["アプリの CI が失敗しました: CI / test https://ci.example/1"],
  ]);
  expect([rows()[0]!.state, typeof rows()[0]!.appliedCommit]).toEqual(["adopted", "string"]);
  passChecks = true;
  const second = await apply(first.id);
  expect([second.state, second.failures.map((failure) => failure.reason)]).toEqual([
    "failed",
    ["アプリの PR を merge できませんでした: cannot merge"],
  ]);
  mergeFail = false;
  const third = await apply(second.id);
  expect(third.state).toBe("done");
  expect([rows()[0]!.state, rows()[0]!.appliedCommit]).toEqual(["applied", "merge-sha"]);
  expect([
    f.git.branchHead(appRepo, "mantra/improve-crit"),
    f.git.remoteBranches(appRepo).includes("mantra/improve-crit"),
  ]).toEqual([null, false]);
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
  const mergeCalls = ghCalls.filter((args) => args[1] === "merge");
  expect(mergeCalls).toHaveLength(2);
  expect(mergeCalls[0]).toEqual([
    "pr",
    "merge",
    "12",
    "--squash",
    "--match-head-commit",
    expect.any(String),
    "--subject",
    "📝 docs: [BEHAVIORAL] 基準を直す",
    "--body",
    [
      "本文",
      "",
      "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
      "",
      "Co-Authored-By: Claude <noreply@anthropic.com>",
    ].join("\n"),
  ]);
});

it("基準を直す案の反映の当て直しで衝突を AI が直したときは、ブランチのコミットと merge の本文に直した理由が入る", async () => {
  const appRepo = appRepository();
  f.git.commit(appRepo, "基準を短くする", {
    "docs/improvement-criteria.md": "# 基準\n- 既存\n",
  });
  f.git.addRemote(appRepo);
  const base = f.git.remoteHeadOf(appRepo, "main")!;
  const before = f.git.fileAt(appRepo, base, "docs/improvement-criteria.md") ?? "";
  f.db
    .insert(improvements)
    .values({
      id: "crit",
      source: "criteria",
      target: "app",
      projectId: null,
      repositoryPath: appRepo,
      defaultBranch: "main",
      branch: null,
      baseCommit: null,
      headCommit: null,
      title: "基準を直す",
      body: "本文",
      commitType: "docs",
      changeType: "behavioral",
      loosensVerification: false,
      justification: null,
      judgments: [],
      state: "open",
      rejectReason: null,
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
      before,
      after: "# 基準\n- 既存\n- 直した\n",
      replyingSince: null,
      conflictResolved: false,
      error: null,
      session: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  f.git.commitOnRemote(appRepo, "main", "同じ行", {
    "docs/improvement-criteria.md": "# 基準\n- 既存\n- 別\n",
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_reapply_edits")
      return ok(
        completion(
          JSON.stringify({
            comment: "当て直した",
            loosensVerification: false,
            justification: null,
            edits: [
              {
                path: "docs/improvement-criteria.md",
                op: "replace",
                old: `# 基準\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 直した\n>>>>>>> theirs\n`,
                new: "# 基準\n- 既存\n- 直した\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  let merged = false;
  const pushedHead = () =>
    (f.git.calls.filter((call) => call.method === "improvement.pushBranch").at(-1)?.args[2] as
      | string
      | undefined) ?? null;
  const mergePullRequest = vi.fn<ImprovementGitHub["mergePullRequest"]>(async () => {
    merged = true;
    const sha = pushedHead();
    if (sha) f.git.pushCommit(appRepo, "main", sha);
    return ok(undefined);
  });
  github.impl = {
    ...defaultGithub().impl,
    openPullRequest: vi.fn(async () => ok(null)),
    createPullRequest: vi.fn(async () =>
      ok({ number: 13, url: "https://github.com/o/app/pull/13" }),
    ),
    viewPullRequest: vi.fn(async () =>
      ok({
        state: merged ? ("merged" as const) : ("open" as const),
        headRefOid: pushedHead(),
        checks: "passed" as const,
        failedChecks: [],
        mergeCommit: merged ? "merge-sha" : null,
      }),
    ),
    mergePullRequest,
    mergedPullRequest: vi.fn(async () => ok(null)),
  };
  await adoptItem("crit-item");
  await applyItems([{ itemId: "crit-item" }]);
  await f.runner.improvements.idle();
  expect([rows()[0]!.state, rows()[0]!.appliedCommit]).toEqual(["applied", "merge-sha"]);
  expect(f.git.commits.get(pushedHead()!)!.message).toBe(
    [
      "📝 docs: [BEHAVIORAL] 基準を直す",
      "",
      "本文",
      "",
      "直した理由: 当て直した",
      "",
      "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
      "",
      "Co-Authored-By: Claude <noreply@anthropic.com>",
    ].join("\n"),
  );
  expect(mergePullRequest.mock.calls[0]![1]).toMatchObject({
    subject: "📝 docs: [BEHAVIORAL] 基準を直す",
    body: [
      "本文",
      "",
      "直した理由: 当て直した",
      "",
      "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
      "",
      "Co-Authored-By: Claude <noreply@anthropic.com>",
    ].join("\n"),
  });
});

it("失敗を AI と直す会話には、失敗の理由・採用した変更の差分と変更背景・伏せた git の出力・スレッドの履歴を渡し、次のメッセージでは保存したセッションを再開する", async () => {
  prepare();
  lesson("L");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  f.git.failNext("improvement.push", "! [rejected] push failed for user@example.com");
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_failure_reply") {
      return ok(
        completion(
          JSON.stringify({
            reply: params.prompt.includes("最初の質問") ? "最初の返信" : "次の返信",
            edits: null,
            title: null,
            body: null,
            loosensVerification: false,
            justification: null,
          }),
        ),
      );
    }
    return previous(params);
  });
  await respond(`/improvements/apply/${run.id}/messages`, { body: "最初の質問" });
  await f.runner.improvements.idle();
  await respond(`/improvements/apply/${run.id}/messages`, { body: "次の質問" });
  await f.runner.improvements.idle();
  const prompts = sessions.calls
    .filter((call) => call.purpose === "improvement_failure_reply")
    .map((call) => call.prompt);
  expect(prompts).toHaveLength(2);
  const prompt = prompts[0]!;
  expect(prompt).toContain("push を拒まれました");
  expect(prompt).toContain(`--- docs/rule.md: ${proposal.title}`);
  expect(prompt).toContain("- **検索を足す設計では索引を確かめる**");
  expect(prompt).toContain("+- 索引を確かめる");
  expect(prompt).toContain("開発者の文\n最初の質問");
  const gitOutput = prompt.split("git の出力\n")[1]!.split("\nスレッドの履歴")[0]!;
  expect(gitOutput).toContain("[非公開]");
  expect(gitOutput).not.toContain("user@example.com");
  expect(prompts[1]).toContain("開発者の文\n次の質問");
  expect(
    f.agent.opened
      .filter((params) => params.cwd.includes("failure-"))
      .map((params) => params.resume),
  ).toEqual([false, true]);
});

it("失敗を AI と直す会話を再開するとき、差分や基準が変わっていれば、そのことを 1 行添える", async () => {
  prepare();
  lesson("L");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_failure_reply")
      return ok(
        completion(
          JSON.stringify({
            reply: "返信",
            edits: null,
            title: null,
            body: null,
            loosensVerification: false,
            justification: null,
          }),
        ),
      );
    return previous(params);
  });
  await respond(`/improvements/apply/${run.id}/messages`, { body: "最初の質問" });
  await f.runner.improvements.idle();
  f.db
    .update(improvementItems)
    .set({ after: "# 規約\n- 既存\n- 索引を確かめる\n- 別の変更\n" })
    .where(eq(improvementItems.id, item.id))
    .run();
  const changedCriteria = `${defaultCriteria}\n## 基準の追記\n`;
  f.git.commit(appRepository(), "基準を変える", {
    "docs/improvement-criteria.md": changedCriteria,
  });
  await respond(`/improvements/apply/${run.id}/messages`, { body: "次の質問" });
  await f.runner.improvements.idle();
  const calls = sessions.calls.filter((call) => call.purpose === "improvement_failure_reply");
  expect(calls).toHaveLength(2);
  expect(
    f.agent.opened
      .filter((params) => params.cwd.includes("failure-"))
      .map((params) => params.resume),
  ).toEqual([false, true]);
  expect(calls[1]!.prompt).toContain("前のやりとりから改善案の差分が変わりました。");
  expect(calls[1]!.prompt).toContain(`改善案を作る基準が変わりました。\n${changedCriteria}\n`);
  expect(calls[1]!.prompt).toContain("開発者の文\n次の質問");
});

it("1 回の反映の失敗に複数の改善案の変更があるとき、直した項目だけを未判定に戻し、他の改善案はそのままにする", async () => {
  f.git.init(f.home, {
    files: { "docs/rule.md": original, "docs/two.md": "T\n", "docs/three.md": "U\n" },
  });
  f.git.addRemote(f.home);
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
  const insertImprovement = (id: string, title: string) =>
    f.db
      .insert(improvements)
      .values({
        id,
        source: "lessons",
        target: "project",
        projectId: "p",
        repositoryPath: f.home,
        defaultBranch: "main",
        branch: null,
        baseCommit: null,
        headCommit: null,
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
  insertImprovement("imp1", "改善1");
  insertImprovement("imp2", "改善2");
  f.db
    .insert(improvementItems)
    .values([
      {
        id: "item-rule",
        improvementId: "imp1",
        path: "docs/rule.md",
        before: original,
        after: "# 規約\n- 既存\n- 一つ目\n",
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
        before: "U\n",
        after: "U2\n",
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
        before: "T\n",
        after: "T2\n",
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    .run();
  await adoptItem("item-rule");
  await adoptItem("item-two");
  f.git.failUntilCleared("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: "item-rule" }, { itemId: "item-three" }, { itemId: "item-two" }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect(run.state).toBe("failed");
  const beforeChat = new Map(
    rows().map((row) => [
      row.id,
      diffHashFromItems(
        itemsOf(row.id).map((item) => ({
          path: item.path,
          before: item.before,
          after: item.after,
        })),
      ),
    ]),
  );
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_failure_reply") {
      return ok(
        completion(
          JSON.stringify({
            reply: "一つ目だけ直しました",
            edits: [
              {
                path: "docs/rule.md",
                op: "replace",
                old: "# 規約\n- 既存\n",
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
    return previous(params);
  });
  await respond(`/improvements/apply/${run.id}/messages`, { body: "直して" });
  await f.runner.improvements.idle();
  const prompts = sessions.calls
    .filter((call) => call.purpose === "improvement_failure_reply")
    .map((call) => call.prompt);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain("--- docs/three.md: 改善1");
  expect(prompts[0]).toContain("--- docs/two.md: 改善2");
  const imp1 = rows().find((row) => row.id === "imp1")!;
  const imp2 = rows().find((row) => row.id === "imp2")!;
  expect([imp1.state, imp2.state]).toEqual(["open", "adopted"]);
  expect(itemsOf("imp1").find((item) => item.id === "item-rule")!.conflictResolved).toBe(false);
  expect(itemsOf("imp1").find((item) => item.id === "item-rule")!.after).toBe(
    "# 規約\n- 既存\n- 一つ目を直した\n",
  );
  const imp1Hash = diffHashFromItems(
    itemsOf("imp1").map((item) => ({ path: item.path, before: item.before, after: item.after })),
  );
  const imp2Hash = diffHashFromItems(
    itemsOf("imp2").map((item) => ({ path: item.path, before: item.before, after: item.after })),
  );
  expect(imp1Hash).not.toBe(beforeChat.get("imp1"));
  expect(imp2Hash).toBe(beforeChat.get("imp2"));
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
  sessions.wrap((params, previous) => {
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
    return previous(params);
  });
  f.git.before("improvement.addWorkspace", (input: { path?: string }) => {
    if (thrown) return;
    if (!String(input?.path ?? "").includes("improvements/worktrees/")) return;
    if (String(input?.path ?? "").includes("/read-")) return;
    if (String(input?.path ?? "").includes("/group-")) return;
    thrown = true;
    throw new Error("EISDIR");
  });
  await round();
  expect([rows().length, improvementState()!.lastError]).toEqual([1, "改善案を作れませんでした。"]);
});

it("今すぐまとめるを押すと、毎日の回を待たずに手動の回が始まり、回が動いているあいだと止めているあいだは断る", async () => {
  prepare();
  lesson();
  f.runner.lessons.start();
  const { release } = hold("improvement_edits");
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
  expect(await respond("/improvements/round")).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message:
          "反映していない改善案があります。すべて反映するか却下してから、もう一度始めてください",
      },
    },
  });
  expect(await respond("/improvements/round/retry")).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message:
          "反映していない改善案があります。すべて反映するか却下してから、もう一度始めてください",
      },
    },
  });
  const [created] = rows();
  await rejectItem(itemsOf(created!.id)[0]!.id, "不要");
  setting("improvement_enabled", false);
  expect(await respond("/improvements/round")).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "改善を止めているときは、拾う会話の件数を入れてください",
      },
    },
  });
  expect(await respond("/improvements/round", { pickLimit: 1 })).toEqual({
    status: 202,
    body: {},
  });
  await f.runner.lessons.idle();
});

it("（US-089）改善を止めているあいだは自動で教訓を拾わず、改善案の画面で拾う会話の件数を入れて今すぐまとめると、その件数だけの手動の回が始まって改善案ができる", async () => {
  prepare();
  const prompts: string[] = [];
  const extracted = {
    kind: "missing_viewpoint",
    statement: "手動の回で拾った教訓",
    appliesWhen: "検索を足すとき",
    ruleStatus: "absent",
    direction: "short",
    firstFailedStage: "design",
    target: "project",
    flagged: true,
    urgency: "normal",
    seqFrom: 1,
    seqTo: 3,
    note: "索引が無かった",
  };
  const complete = f.agent.complete.bind(f.agent);
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") {
      prompts.push(params.prompt);
      return ok(completion(JSON.stringify([extracted])));
    }
    if (params.purpose === "lesson_consolidate") {
      const rows = JSON.parse(params.prompt.split("\n候補\n")[1]!.split("\n")[0]!) as {
        id: string;
      }[];
      return ok(
        completion(
          JSON.stringify([
            {
              op: "create",
              candidates: rows.map((row) => row.id),
              statement: extracted.statement,
              appliesWhen: extracted.appliesWhen,
              kind: extracted.kind,
              ruleStatus: extracted.ruleStatus,
              direction: extracted.direction,
              firstFailedStage: extracted.firstFailedStage,
              target: extracted.target,
            },
          ]),
        ),
      );
    }
    return complete(params);
  };
  for (const [id, at] of [
    ["c1", 100],
    ["c2", 200],
  ] as const)
    seedConversation(id, at, id);
  lesson("L");
  setting("improvement_enabled", false);
  f.runner.lessons.start();
  await f.advanceTo(nextFourFrom(f.runner.runtime.options.clock.now()));
  await f.runner.lessons.idle();
  expect({ prompts, rows: rows().length }).toEqual({ prompts: [], rows: 0 });
  expect(await respond("/improvements/round")).toEqual({
    status: 409,
    body: {
      error: {
        code: "conflict",
        message: "改善を止めているときは、拾う会話の件数を入れてください",
      },
    },
  });
  expect(await respond("/improvements/round", { pickLimit: 1 })).toEqual({
    status: 202,
    body: {},
  });
  await f.runner.lessons.idle();
  expect(prompts.map((prompt) => /1 user_message (c\d)/.exec(prompt)?.[1])).toEqual(["c1"]);
  const created = rows();
  expect([created.length, improvementState()!.lastKind]).toEqual([1, "manual"]);
  const newLesson = f.db
    .select()
    .from(lessons)
    .all()
    .find((row) => row.statement === extracted.statement)!;
  expect(created[0]!.title).toBe(proposal.title);
  expect(created[0]!.body).toBe(proposal.body);
  expect(itemsOf(created[0]!.id).map((item) => item.path)).toEqual(["docs/rule.md"]);
  expect(
    f.db
      .select({ lessonId: improvementLessons.lessonId })
      .from(improvementLessons)
      .where(eq(improvementLessons.improvementId, created[0]!.id))
      .all(),
  ).toEqual([{ lessonId: newLesson.id }]);
  expect(
    f.db.select().from(improvementLessons).where(eq(improvementLessons.lessonId, "L")).all(),
  ).toEqual([]);
  const groupPrompts = sessions.calls
    .filter((call) => call.purpose === "improvement_group")
    .map((call) => call.prompt);
  expect(groupPrompts).toHaveLength(1);
  expect(groupPrompts[0]).toContain(`"id":"${newLesson.id}"`);
  expect(groupPrompts[0]).not.toContain('"id":"L"');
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
] as const;

it.each(ruleExistsCases)("$name", async ({ flagged, path, outcome, offersRuleExists }) => {
  prepare();
  lesson("L");
  if (flagged)
    f.db
      .update(lessonCandidates)
      .set({ flagged: true })
      .where(eq(lessonCandidates.lessonId, "L"))
      .run();
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_edits")
      return ok(
        completion(
          JSON.stringify({
            skip: "rule_exists",
            path,
            reason: "既にある",
          }),
        ),
      );
    return previous(params);
  });
  const callsBefore = sessions.calls.length;
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  const editsCalls = sessions.calls
    .slice(callsBefore)
    .filter((call) => call.purpose === "improvement_edits");
  const freshPrompts = editsCalls
    .filter((call) => call.prompt.includes("次の形の JSON を 1 つだけ返す:"))
    .map((call) => call.prompt);
  expect(
    freshPrompts.every((prompt) => prompt.includes('"skip":"rule_exists"') === offersRuleExists),
  ).toBe(true);
  if (outcome === "dismiss") {
    expect([rows(), editsCalls.length]).toEqual([[], 1]);
    expect(lessonRow("L").dismissedAt).toEqual(expect.any(Number));
    expect(improvementState()!.lastError).toBeNull();
    return;
  }
  expect(editsCalls).toHaveLength(2);
  expect(improvementState()!.lastError).toContain("改善案の出力を 2 回とも反映できませんでした。");
  expect(rows()).toEqual([]);
  expect(lessonRow("L").dismissedAt).toBeNull();
});

it("attach の先では flagged でない教訓でも rule_exists を断り、既存の改善案を更新しない", async () => {
  prepare();
  seedPersonalGroups({ id: "M", statement: "再起動の確認を足す" });
  let existingId = "";
  sessions.set((params) => {
    if (params.purpose === "improvement_group") {
      if (params.prompt.includes('"id":"M"')) {
        existingId = rows()[0]!.id;
        return ok(
          completion(JSON.stringify([{ op: "attach", lessons: ["M"], improvement: existingId }])),
        );
      }
      return ok(completion(JSON.stringify(firstGroupActions())));
    }
    if (params.purpose === "improvement_edits") {
      if (
        params.prompt.includes("再起動の確認を足す") ||
        params.prompt.startsWith("前の回答の修正点")
      )
        return ok(
          completion(
            JSON.stringify({ skip: "rule_exists", path: "docs/rule.md", reason: "既にある" }),
          ),
        );
      return ok(completion(JSON.stringify(proposal)));
    }
    return defaultReply(params);
  });
  await round();
  expect(rows()).toEqual([
    expect.objectContaining({
      id: existingId,
      title: proposal.title,
      body: proposal.body,
    }),
  ]);
  expect(lessonRow("M").dismissedAt).toBeNull();
  expect(
    f.db.select().from(improvementLessons).where(eq(improvementLessons.lessonId, "M")).all(),
  ).toEqual([]);
  expect(improvementState()!.lastError).toContain("改善案の出力を 2 回とも反映できませんでした。");
  expect(retryItems()).toContainEqual({ kind: "lesson", refId: "M" });
});

it("同じリポジトリの改善案を作る操作は 1 つずつ順番に行い、別のリポジトリの操作は同時に 3 つまで並行して進む", async () => {
  prepare();
  const addProject = (id: string, name: string, path: string) => {
    f.git.init(path, { files: { "docs/rule.md": original } });
    f.git.addRemote(path);
    f.db.insert(projects).values({ workspaceId: "w", id, name, path, defaultBranch: "main" }).run();
  };
  addProject("q", "別の確認1", join(f.home, "q"));
  addProject("r", "別の確認2", join(f.home, "r"));
  lesson("L1", "project", "並列の確認1", "p");
  lesson("L1b", "project", "並列の確認2", "p");
  lesson("L2", "project", "並列の確認3", "q");
  lesson("L3", "project", "並列の確認4", "r");
  let active = 0;
  let max = 0;
  const activeByProject = new Map<string, number>();
  const maxByProject = new Map<string, number>();
  const releases: { project: string; release: () => void }[] = [];
  let editIndex = 0;
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_group") {
      const ids = [
        ...new Set([...params.prompt.matchAll(/"id":"([^"]+)"/g)].map((match) => match[1]!)),
      ];
      return ok(completion(JSON.stringify(ids.map((id) => ({ op: "create", lessons: [id] })))));
    }
    if (params.purpose !== "improvement_edits") return previous(params);
    const project = params.prompt.includes('"project":"確認"')
      ? "p"
      : params.prompt.includes('"project":"別の確認1"')
        ? "q"
        : "r";
    active++;
    max = Math.max(max, active);
    const next = (activeByProject.get(project) ?? 0) + 1;
    activeByProject.set(project, next);
    maxByProject.set(project, Math.max(maxByProject.get(project) ?? 0, next));
    const path = `docs/new-${editIndex++}.md`;
    return new Promise<SessionMockReply>((resolve) => {
      releases.push({
        project,
        release: () => {
          active--;
          activeByProject.set(project, (activeByProject.get(project) ?? 1) - 1);
          resolve(
            ok(
              completion(
                JSON.stringify({
                  ...proposal,
                  edits: [{ path, op: "create", content: "索引を確かめる\n" }],
                }),
              ),
            ),
          );
        },
      });
    });
  });
  f.runner.lessons.manual();
  await vi.waitFor(() => expect(releases).toHaveLength(3), { interval: 1 });
  expect(max).toBe(3);
  expect(maxByProject.get("p")).toBe(1);
  const pIndex = releases.findIndex((entry) => entry.project === "p");
  releases.splice(pIndex, 1)[0]!.release();
  await vi.waitFor(() => expect(releases).toHaveLength(3), { interval: 1 });
  expect(max).toBe(3);
  while (releases.length > 0) releases.shift()!.release();
  await f.runner.lessons.idle();
  expect(rows()).toHaveLength(4);
  expect(max).toBe(3);
  expect([...maxByProject.values()].every((value) => value === 1)).toBe(true);
  expect(improvementState()!.lastError).toBeNull();
});

it("（US-089）改善案を作る操作が 3 つを超えて待っても、続く操作まで含めてすべて終わる", async () => {
  prepare();
  for (let index = 0; index < 7; index++) {
    const id = `q${index}`;
    const path = join(f.home, id);
    f.git.init(path, { files: { "docs/rule.md": original } });
    f.git.addRemote(path);
    f.db
      .insert(projects)
      .values({ workspaceId: "w", id, name: `確認${index}`, path, defaultBranch: "main" })
      .run();
    lesson(`L${index}`, "project", `並列上限の確認${index}`, id);
  }
  let active = 0;
  let max = 0;
  const releases: (() => void)[] = [];
  sessions.wrap((params, previous) => {
    if (params.purpose !== "improvement_edits") return previous(params);
    active++;
    max = Math.max(max, active);
    return new Promise<SessionMockReply>((resolve) => {
      releases.push(() => {
        active--;
        resolve(
          ok(
            completion(
              JSON.stringify({
                ...proposal,
                edits: [
                  {
                    path: `docs/new-${releases.length}.md`,
                    op: "create",
                    content: "索引を確かめる\n",
                  },
                ],
              }),
            ),
          ),
        );
      });
    });
  });
  f.runner.lessons.manual();
  await vi.waitFor(() => expect(releases).toHaveLength(3), { interval: 1 });
  expect(max).toBe(3);
  for (let index = 0; index < 7; index++) {
    await vi.waitFor(() => expect(releases.length).toBeGreaterThan(0), { interval: 1 });
    releases.shift()!();
  }
  await f.runner.lessons.idle();
  expect(rows()).toHaveLength(7);
  expect(max).toBe(3);
  expect(improvementState()!.lastError).toBeNull();
});

it("（US-089）改善案を作る呼び出しのどれかが利用枠切れになったら、新しい呼び出しを始めず、動いている呼び出しが終わってから回を終える", async () => {
  prepare();
  for (let index = 0; index < 4; index++) {
    const id = `q${index}`;
    const path = join(f.home, id);
    f.git.init(path, { files: { "docs/rule.md": original } });
    f.git.addRemote(path);
    f.db
      .insert(projects)
      .values({ workspaceId: "w", id, name: `利用枠${index}`, path, defaultBranch: "main" })
      .run();
    lesson(`L${index}`, "project", `利用枠の確認${index}`, id);
  }
  let groupCalls = 0;
  let editCalls = 0;
  let ready!: () => void;
  const editsReady = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const edits: ((result: SessionMockReply) => void)[] = [];
  const reply = (data: unknown): SessionMockReply => ok(completion(JSON.stringify(data)));
  sessions.set((params) => {
    if (params.purpose === "improvement_group") {
      groupCalls++;
      return reply(
        ["L0", "L1", "L2", "L3"]
          .filter((id) => params.prompt.includes(`"id":"${id}"`))
          .map((id) => ({ op: "create", lessons: [id] })),
      );
    }
    if (params.purpose === "improvement_edits") {
      editCalls++;
      return new Promise<SessionMockReply>((resolve) => {
        edits.push(resolve);
        if (edits.length === 3) ready();
      });
    }
    return defaultReply(params);
  });
  f.runner.lessons.manual();
  await editsReady;
  expect([groupCalls, editCalls]).toEqual([4, 3]);
  edits[0]!(err({ message: "利用枠がありません。", kind: "usage_limit" as const }));
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect([groupCalls, editCalls]).toEqual([4, 3]);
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

it("（US-089）手動の回に拾う会話の件数を指定して件数に数えた会話の候補が 0 件のときは、まとめる AI と改善案を作る AI を呼ばず、基準の見直しだけを行う", async () => {
  prepare();
  lesson("L");
  await round();
  const [created] = rows();
  const item = itemsOf(created!.id)[0]!;
  await rejectItem(item.id, "規則が重なる");
  const rejectedAt = itemsOf(created!.id)[0]!.updatedAt;
  lesson("M");
  f.db
    .insert(lessonCandidates)
    .values({
      id: "old-candidate",
      conversationId: "old",
      projectId: "p",
      conversationStartedAt: 1,
      conversationTitle: "old",
      seqFrom: 1,
      seqTo: 2,
      occurredAt: 5,
      kind: "missing_viewpoint",
      statement: "以前からたまっている候補",
      appliesWhen: "検索を足すとき",
      ruleStatus: "absent",
      direction: "short",
      firstFailedStage: "design",
      target: "project",
      flagged: false,
      urgency: "normal",
      note: "以前",
      lessonId: null,
      discardReason: null,
      createdAt: 5,
    })
    .run();
  setImprovementState();
  seedConversation("c1", 100);
  const completePurposes: string[] = [];
  const complete = f.agent.complete.bind(f.agent);
  f.agent.complete = async (params) => {
    completePurposes.push(params.purpose);
    if (params.purpose === "lesson_extract") return ok(completion("[]"));
    if (params.purpose === "lesson_consolidate") {
      const group = JSON.parse(params.prompt.split("\n候補\n")[1]!.split("\n既存の教訓\n")[0]!) as {
        id: string;
      }[];
      return ok(
        completion(
          JSON.stringify(
            group.map((row) => ({ op: "discard", candidate: row.id, reason: "一度きり" })),
          ),
        ),
      );
    }
    return complete(params);
  };
  const callsBefore = sessions.calls.length;
  expect(await respond("/improvements/round", { pickLimit: 1 })).toEqual({
    status: 202,
    body: {},
  });
  await f.runner.lessons.idle();
  expect(completePurposes).toEqual(["lesson_extract"]);
  expect(sessions.calls.slice(callsBefore).map((call) => call.purpose)).toEqual([
    "criteria_update",
  ]);
  expect(rows().map((row) => row.id)).toEqual([created!.id]);
  expect(
    f.db.select().from(improvementLessons).where(eq(improvementLessons.lessonId, "M")).all(),
  ).toEqual([]);
  expect(
    f.db.select().from(lessonCandidates).where(eq(lessonCandidates.id, "old-candidate")).get()!
      .lessonId,
  ).toBeNull();
  expect(improvementState()!.criteriaCheckedAt).toBe(rejectedAt);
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

it("（US-089）改善案を作る回で改善案を作れなかったときは、残ったまとめ残しの候補と改善案の対象の教訓がやり直しの対象として残り、やり直しの回は拾う会話を拾わずにその候補と教訓だけから改善案を作る", async () => {
  prepare();
  lesson("L");
  pendingCandidate("C1");
  f.db.insert(improvementRetryItems).values({ kind: "candidate", refId: "OLD" }).run();
  let failConsolidate = true;
  let failEdits = true;
  const original = f.runner.runtime.options.agent.complete.bind(f.runner.runtime.options.agent);
  const extractPrompts: string[] = [];
  const consolidatePrompts: string[] = [];
  f.runner.runtime.options.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") extractPrompts.push(params.prompt);
    if (params.purpose === "lesson_consolidate") {
      consolidatePrompts.push(params.prompt);
      if (failConsolidate) return err({ kind: "execution", message: "壊れた" });
      return ok(
        completion(JSON.stringify([{ op: "discard", candidate: "C1", reason: "一度きり" }])),
      );
    }
    return original(params);
  };
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_edits" && failEdits)
      return err({ kind: "execution", message: "壊れた" });
    return previous(params);
  });
  await round();
  expect(retryItems()).toEqual([
    { kind: "candidate", refId: "C1" },
    { kind: "lesson", refId: "L" },
  ]);
  expect(improvementState()!.retry).toEqual({ candidates: 1, lessons: 1 });
  expect(rows()).toEqual([]);
  const fullStartedAt = improvementState()!.lastFullStartedAt;
  seedConversation("c1", 100, "未読の会話");
  failConsolidate = false;
  failEdits = false;
  expect(await respond("/improvements/round/retry")).toEqual({ status: 202, body: {} });
  await f.runner.lessons.idle();
  expect(extractPrompts).toEqual([]);
  expect(f.db.select().from(lessonScans).all()).toEqual([]);
  expect(consolidatePrompts.at(-1)).toContain('"id":"C1"');
  expect(rows()).toHaveLength(1);
  expect(
    f.db
      .select({ lessonId: improvementLessons.lessonId })
      .from(improvementLessons)
      .where(eq(improvementLessons.improvementId, rows()[0]!.id))
      .all(),
  ).toEqual([{ lessonId: "L" }]);
  expect(retryItems()).toEqual([]);
  expect(improvementState()!.retry).toBeNull();
  expect(improvementState()!.lastKind).toBe("retry");
  expect(improvementState()!.lastFullStartedAt).toBe(fullStartedAt);
  expect(improvementState()!.lastError).toBeNull();
});

it("（US-089）改善を止めているときも、失敗した回の改善案作成をやり直せる", async () => {
  prepare();
  seedConversation("c1", 100, "c1");
  setting("improvement_enabled", false);
  const extracted = {
    kind: "missing_viewpoint",
    statement: "止めているあいだの教訓",
    appliesWhen: "検索を足すとき",
    ruleStatus: "absent",
    direction: "short",
    firstFailedStage: "design",
    target: "project",
    flagged: true,
    urgency: "normal",
    seqFrom: 1,
    seqTo: 3,
    note: "索引が無かった",
  };
  const original = f.agent.complete.bind(f.agent);
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_extract") return ok(completion(JSON.stringify([extracted])));
    if (params.purpose === "lesson_consolidate") {
      const group = JSON.parse(params.prompt.split("\n候補\n")[1]!.split("\n")[0]!) as {
        id: string;
      }[];
      return ok(
        completion(
          JSON.stringify([
            {
              op: "create",
              candidates: group.map((row) => row.id),
              statement: extracted.statement,
              appliesWhen: extracted.appliesWhen,
              kind: extracted.kind,
              ruleStatus: extracted.ruleStatus,
              direction: extracted.direction,
              firstFailedStage: extracted.firstFailedStage,
              target: extracted.target,
            },
          ]),
        ),
      );
    }
    return original(params);
  };
  let failEdits = true;
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_edits" && failEdits)
      return err({ kind: "execution", message: "壊れた" });
    return previous(params);
  });
  expect(await respond("/improvements/round", { pickLimit: 1 })).toEqual({
    status: 202,
    body: {},
  });
  await f.runner.lessons.idle();
  const newLesson = f.db
    .select()
    .from(lessons)
    .all()
    .find((row) => row.statement === extracted.statement)!;
  expect(retryItems()).toEqual([{ kind: "lesson", refId: newLesson.id }]);
  expect(improvementState()!.retry).toEqual({ candidates: 0, lessons: 1 });
  expect(rows()).toEqual([]);
  failEdits = false;
  expect(await respond("/improvements/round/retry")).toEqual({ status: 202, body: {} });
  await f.runner.lessons.idle();
  expect(rows()).toHaveLength(1);
  expect(
    f.db
      .select({ lessonId: improvementLessons.lessonId })
      .from(improvementLessons)
      .where(eq(improvementLessons.improvementId, rows()[0]!.id))
      .all(),
  ).toEqual([{ lessonId: newLesson.id }]);
  expect(retryItems()).toEqual([]);
  expect(improvementState()!.retry).toBeNull();
  expect(improvementState()!.lastKind).toBe("retry");
  expect(
    f.db.select().from(settings).where(eq(settings.key, "improvement_enabled")).get()!.value,
  ).toBe(false);
});

it("（US-089）やり直しの回が失敗したときは、失敗の理由が最後の回の失敗として残り、残った候補と教訓がやり直しの対象に残る", async () => {
  prepare();
  lesson("L");
  pendingCandidate("C1");
  seedRetry(["C1"], ["L"]);
  let failConsolidate = true;
  const original = f.runner.runtime.options.agent.complete.bind(f.runner.runtime.options.agent);
  f.runner.runtime.options.agent.complete = async (params) => {
    if (params.purpose === "lesson_consolidate") {
      if (failConsolidate) return err({ kind: "execution", message: "壊れた" });
      return ok(
        completion(JSON.stringify([{ op: "discard", candidate: "C1", reason: "一度きり" }])),
      );
    }
    return original(params);
  };
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_group" && failConsolidate)
      return err({ kind: "execution" as const, message: "壊れた" });
    return previous(params);
  });
  expect(await respond("/improvements/round/retry")).toEqual({ status: 202, body: {} });
  await f.runner.lessons.idle();
  expect(improvementState()!.lastKind).toBe("retry");
  expect(improvementState()!.lastError).toBe("エージェントでの実行に失敗しました。");
  expect(retryItems()).toEqual([
    { kind: "candidate", refId: "C1" },
    { kind: "lesson", refId: "L" },
  ]);
  expect(improvementState()!.retry).toEqual({ candidates: 1, lessons: 1 });
  expect(rows()).toHaveLength(0);
  failConsolidate = false;
  expect(await respond("/improvements/round/retry")).toEqual({ status: 202, body: {} });
  await f.runner.lessons.idle();
  expect(rows()).toHaveLength(1);
  expect(retryItems()).toEqual([]);
  expect(improvementState()!.retry).toBeNull();
  expect(improvementState()!.lastError).toBeNull();
});

it("（US-089）急ぎの回で 2 回失敗した候補も、やり直しの回でまとめる", async () => {
  prepare();
  pendingCandidate("CH", 5, { urgency: "high", flagged: true });
  let fail = true;
  const prompts: string[] = [];
  const original = f.runner.runtime.options.agent.complete.bind(f.runner.runtime.options.agent);
  f.runner.runtime.options.agent.complete = async (params) => {
    if (params.purpose === "lesson_consolidate") {
      prompts.push(params.prompt);
      if (fail) return err({ kind: "execution", message: "壊れた" });
      return ok(
        completion(JSON.stringify([{ op: "discard", candidate: "CH", reason: "一度きり" }])),
      );
    }
    return original(params);
  };
  f.runner.lessons.start();
  await f.advanceTo(1300000);
  await f.runner.lessons.idle();
  expect(retryItems()).toEqual([{ kind: "candidate", refId: "CH" }]);
  await f.advanceTo(1600000);
  await f.runner.lessons.idle();
  expect(retryItems()).toEqual([{ kind: "candidate", refId: "CH" }]);
  fail = false;
  expect(await respond("/improvements/round/retry")).toEqual({ status: 202, body: {} });
  await f.runner.lessons.idle();
  expect(prompts).toHaveLength(3);
  expect(retryItems()).toEqual([]);
  expect(improvementState()!.retry).toBeNull();
});

it.each(["daily", "urgent", "manual"] as const)(
  "（US-089）%s の回で改善案を作れなかったときも、やり直しの回で拾う会話を拾わずに残った候補と教訓を処理できる",
  async (kind) => {
    prepare();
    let failEdits = true;
    sessions.wrap((params, previous) => {
      if (params.purpose === "improvement_edits" && failEdits)
        return err({ kind: "execution", message: "壊れた" });
      return previous(params);
    });
    let targetLessonId: string;
    if (kind === "urgent") {
      pendingCandidate("CH", 5, {
        statement: "急ぎの教訓",
        flagged: true,
        urgency: "high",
        conversationId: "urgent-conversation",
      });
      const original = f.agent.complete.bind(f.agent);
      f.agent.complete = async (params) => {
        if (params.purpose === "lesson_consolidate") {
          const group = JSON.parse(
            params.prompt.split("\n候補\n")[1]!.split("\n既存の教訓\n")[0]!,
          ) as {
            id: string;
          }[];
          return ok(
            completion(
              JSON.stringify([
                {
                  op: "create",
                  candidates: group.map((row) => row.id),
                  statement: "急ぎの教訓",
                  appliesWhen: "急ぐとき",
                  kind: "missing_viewpoint",
                  ruleStatus: "absent",
                  direction: "short",
                  firstFailedStage: "design",
                  target: "project",
                },
              ]),
            ),
          );
        }
        return original(params);
      };
      f.runner.lessons.start();
      await f.advanceTo(1300000);
      await f.runner.lessons.idle();
      targetLessonId = f.db
        .select()
        .from(lessons)
        .all()
        .find((row) => row.statement === "急ぎの教訓")!.id;
    } else {
      lesson("L");
      if (kind === "daily") await round();
      else {
        f.runner.lessons.manual();
        await f.runner.lessons.idle();
      }
      targetLessonId = "L";
    }
    expect(retryItems()).toEqual([{ kind: "lesson", refId: targetLessonId }]);
    expect(improvementState()!.retry).toEqual({ candidates: 0, lessons: 1 });
    expect(rows()).toEqual([]);
    seedConversation("c1", 100, "未読の会話");
    failEdits = false;
    expect(await respond("/improvements/round/retry")).toEqual({ status: 202, body: {} });
    await f.runner.lessons.idle();
    expect(f.db.select().from(lessonScans).all()).toEqual([]);
    expect(rows()).toHaveLength(1);
    expect(
      f.db
        .select({ lessonId: improvementLessons.lessonId })
        .from(improvementLessons)
        .where(eq(improvementLessons.improvementId, rows()[0]!.id))
        .all(),
    ).toEqual([{ lessonId: targetLessonId }]);
    expect(retryItems()).toEqual([]);
    expect(improvementState()!.retry).toBeNull();
  },
);

it("（US-089）ランナーの起動時に動いていた回を止めたときは、その回が残した候補と教訓がやり直しの対象に残り、改善案の画面からやり直せる", async () => {
  prepare();
  lesson("L");
  pendingCandidate("C1");
  setting("improvement_state", {
    lastStartedAt: 1000000,
    lastFinishedAt: null,
    lastKind: "daily",
    lastFullStartedAt: 1000000,
    running: true,
    lastError: null,
    progress: { step: "summarize", done: 1, total: 3 },
    criteriaCheckedAt: null,
    retry: null,
  });
  f.db
    .insert(improvementRoundEvents)
    .values({
      id: "e1",
      roundStartedAt: 1000000,
      at: 1000001,
      step: "pick",
      kind: "picked",
      refId: "a",
      subject: "a",
      count: 1,
    })
    .run();
  f.runner.lessons.start();
  expect(improvementState()).toEqual({
    lastStartedAt: 1000000,
    lastFinishedAt: null,
    lastKind: "daily",
    lastFullStartedAt: 1000000,
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
    retry: { candidates: 1, lessons: 1 },
  });
  expect(retryItems()).toEqual([
    { kind: "candidate", refId: "C1" },
    { kind: "lesson", refId: "L" },
  ]);
  expect(roundEvents()).toEqual([]);
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_group")
      return ok(completion(JSON.stringify([{ op: "create", lessons: ["L"] }])));
    return previous(params);
  });
  const original = f.agent.complete.bind(f.agent);
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_consolidate")
      return ok(
        completion(JSON.stringify([{ op: "discard", candidate: "C1", reason: "一度きり" }])),
      );
    return original(params);
  };
  expect(await respond("/improvements/round/retry")).toEqual({ status: 202, body: {} });
  await f.runner.lessons.idle();
  expect(rows()).toHaveLength(1);
  expect(retryItems()).toEqual([]);
  expect(improvementState()!.retry).toBeNull();
});

it("（US-089）やり直しの対象が無いときにやり直しを要求すると、409 conflict を返して回を始めない", async () => {
  prepare();
  expect(await respond("/improvements/round/retry")).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "作れなかった改善案はありません" } },
  });
  expect(improvementState()!.running).toBe(false);
  f.db.insert(improvementRetryItems).values({ kind: "lesson", refId: "missing" }).run();
  setting("improvement_state", {
    lastStartedAt: 1000000,
    lastFinishedAt: 1000000,
    lastKind: "manual",
    lastFullStartedAt: 1000000,
    running: false,
    lastError: null,
    progress: null,
    criteriaCheckedAt: null,
    retry: { candidates: 0, lessons: 1 },
  });
  f.notices.length = 0;
  expect(await respond("/improvements/round/retry")).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "作れなかった改善案はありません" } },
  });
  expect(retryItems()).toEqual([]);
  expect(improvementState()!.retry).toBeNull();
  expect(f.notices.some((notice) => notice.kind === "improvement_state")).toBe(true);
});

it("（US-089）やり直しの回の要求に知らない項目があるときは、400 invalid_input を返して回を始めない", async () => {
  const complete = vi.spyOn(f.agent, "complete");
  for (const body of [{ extra: true }, [], "x"]) {
    expect(await respond("/improvements/round/retry", body)).toEqual({
      status: 400,
      body: {
        error: {
          code: "invalid_input",
          message: "やり直しの回の要求は本文を空にするか `{}` にしてください",
        },
      },
    });
  }
  expect(complete).not.toHaveBeenCalled();
  expect(improvementState()).toBeUndefined();
});

it("（US-089）やり直しの回の進捗は、拾う会話の手順と、まとめ残しの候補が無いときのまとめる手順を飛ばしたと出す", async () => {
  prepare();
  lesson("L");
  seedRetry([], ["L"]);
  const { release } = hold("improvement_edits");
  expect(await respond("/improvements/round/retry")).toEqual({ status: 202, body: {} });
  await vi.waitFor(
    () => expect(sessions.calls.some((call) => call.purpose === "improvement_edits")).toBe(true),
    { interval: 1 },
  );
  const progress = readImprovementProgress(f.opened);
  expect(progress.round?.kind).toBe("retry");
  expect(progress.round?.steps).toEqual([
    { step: "pick", state: "skipped", done: 0, total: 0 },
    { step: "summarize", state: "skipped", done: 0, total: 0 },
    { step: "propose", state: "doing", done: 0, total: 1 },
  ]);
  release();
  await f.runner.lessons.idle();
});

it("変更の単位にコメントすると、AI は読み取りと検索のツールで調べ、返信だけをコメントに残し、セッションの記録と利用量を保存する", async () => {
  prepare();
  lesson("L");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  sessions.restore();
  const script = (
    f.agent as unknown as {
      script: { session?: unknown; rules: { match: string; steps: unknown[] }[] };
    }
  ).script;
  script.session = {
    model: "claude-opus-5-5",
    modelDisplayName: "Opus",
    thinking: true,
    fast: false,
  };
  script.rules.push({
    match: "確認してください",
    steps: [
      { tool: "Read", input: { file_path: "docs/rule.md" }, result: "# 規約\n- 既存\n" },
      { tool: "Grep", input: { pattern: "既存", path: "." }, result: "docs/rule.md:2:- 既存" },
      {
        text: JSON.stringify({
          reply: "調べた結果です",
          edits: null,
          title: null,
          body: null,
          loosensVerification: false,
          justification: null,
        }),
      },
      {
        end: "success",
        usage: { input: 10, output: 2, cacheCreation: 0, cacheRead: 0 },
      },
    ],
  });
  expect(
    await respond(`/improvement-items/${item.id}/comments`, { body: "確認してください" }),
  ).toMatchObject({
    status: 202,
  });
  await f.runner.improvements.idle();
  const prompt = f.agent.sent.at(-1)!.text;
  const expectedDiff = diffTextFromItems([
    { path: item.path, before: item.before, after: item.after },
  ]);
  expect(expectedDiff).toContain("+- 索引を確かめる");
  expect(prompt).toContain(`改善案を作る基準\n${defaultCriteria}\n改善案\n`);
  expect(prompt).toContain(
    "変更背景\n- **検索を足す設計では索引を確かめる**\n  当てはまる場面: 検索を足すとき\n  根拠 (A): 索引が無かった\n  根拠 (B): 索引が無かった\n直す先のリポジトリ\n",
  );
  expect(prompt).toContain(
    `直す先のリポジトリ\n${JSON.stringify({ target: row!.target, repositoryPath: row!.repositoryPath })}\n変更の単位の現在の差分\n`,
  );
  expect(prompt.split("変更の単位の現在の差分\n")[1]!.split("\n関係する教訓")[0]).toBe(
    expectedDiff,
  );
  expect(prompt.split("スレッドの履歴\n")[1]!.split("\n開発者のコメント")[0]).toBe("");
  expect(prompt).toContain("開発者のコメント\n確認してください\n");
  expect(
    f.db
      .select()
      .from(improvementComments)
      .where(eq(improvementComments.itemId, item.id))
      .all()
      .map((comment) => [comment.author, comment.body, comment.failed]),
  ).toEqual([
    ["developer", "確認してください", false],
    ["ai", "調べた結果です", false],
  ]);
  expect(f.db.select().from(conversationEvents).all()).toEqual([]);
  expect(f.db.select().from(conversations).all()).toEqual([]);
  const saved = itemsOf(row!.id)[0]!.session!;
  const opened = f.agent.opened.at(-1)!;
  expect(saved).toMatchObject({
    id: opened.sessionId,
    agent: "claude",
    apiProvider: "default",
    model: "claude-opus-5-5",
    criteriaTip: expect.any(String),
    diffHash: expect.any(String),
  });
  expect(opened).toMatchObject({
    resume: false,
    readOnlyTools: { roots: [expect.stringContaining("comment-")] },
  });
  expect(
    f.db
      .select()
      .from(completionUsage)
      .all()
      .filter((usage) => usage.purpose === "improvement_comment_reply")
      .map((usage) => ({
        purpose: usage.purpose,
        conversationId: usage.conversationId,
        model: usage.model,
        input: usage.inputTokens,
        output: usage.outputTokens,
      })),
  ).toEqual([
    {
      purpose: "improvement_comment_reply",
      conversationId: null,
      model: "claude-opus-5-5",
      input: 10,
      output: 2,
    },
  ]);
});

it("コメントのスレッドを再開するとき、差分や基準が変わっていれば、そのことを 1 行添える", async () => {
  prepare();
  lesson("L");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  sessions.set((params) => {
    if (params.purpose === "improvement_comment_reply")
      return ok(
        completion(
          JSON.stringify({
            reply: "返信",
            edits: null,
            title: null,
            body: null,
            loosensVerification: false,
            justification: null,
          }),
        ),
      );
    return defaultReply(params);
  });
  await respond(`/improvement-items/${item.id}/comments`, { body: "最初の質問" });
  await f.runner.improvements.idle();
  f.db
    .update(improvementItems)
    .set({ after: "# 規約\n- 既存\n- 索引を確かめる\n- 別の変更\n" })
    .where(eq(improvementItems.id, item.id))
    .run();
  const changedCriteria = `${defaultCriteria}\n## 基準の追記\n`;
  f.git.commit(appRepository(), "基準を変える", {
    "docs/improvement-criteria.md": changedCriteria,
  });
  await respond(`/improvement-items/${item.id}/comments`, { body: "次の質問" });
  await f.runner.improvements.idle();
  const calls = sessions.calls.filter((call) => call.purpose === "improvement_comment_reply");
  expect(calls).toHaveLength(2);
  expect(
    f.agent.opened
      .filter((params) => params.readOnlyTools !== undefined && params.cwd.includes("comment-"))
      .map((params) => params.resume),
  ).toEqual([false, true]);
  expect(calls[1]!.prompt).toContain("前のやりとりから改善案の差分が変わりました。");
  expect(calls[1]!.prompt).toContain(`改善案を作る基準が変わりました。\n${changedCriteria}\n`);
  expect(calls[1]!.prompt).toContain("開発者のコメント\n次の質問");
});

it("同じ変更の単位のコメントのスレッドは、次のコメントでセッションを再開し、ランナーを起動し直しても保存したセッションを再開する", async () => {
  prepare();
  lesson("L");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  let replyText = "最初の返信";
  const responder = (params: SessionMockInput): SessionMockReply =>
    params.purpose === "improvement_comment_reply"
      ? ok(
          completion(
            JSON.stringify({
              reply: replyText,
              edits: null,
              title: null,
              body: null,
              loosensVerification: false,
              justification: null,
            }),
          ),
        )
      : defaultReply(params);
  sessions.set(responder);
  await respond(`/improvement-items/${item.id}/comments`, { body: "最初の質問" });
  await f.runner.improvements.idle();
  const first = itemsOf(row!.id)[0]!.session!;
  expect(first).not.toBeNull();
  await f.restart();
  sessions = installSessionMock(f.agent, responder);
  replyText = "再開した返信";
  await respond(`/improvement-items/${item.id}/comments`, { body: "次の質問" });
  await f.runner.improvements.idle();
  const opened = f.agent.opened.filter((params) => params.readOnlyTools !== undefined);
  expect(opened).toHaveLength(1);
  expect(opened[0]).toMatchObject({ resume: true, sessionId: first.id, model: null });
  const calls = sessions.calls.filter((call) => call.purpose === "improvement_comment_reply");
  expect(calls).toHaveLength(1);
  expect(calls[0]!.prompt).toContain("開発者のコメント\n次の質問");
  expect(calls[0]!.prompt).not.toContain("最初の質問");
  expect(
    f.db
      .select()
      .from(improvementComments)
      .where(eq(improvementComments.itemId, item.id))
      .all()
      .map((comment) => [comment.author, comment.body]),
  ).toEqual([
    ["developer", "最初の質問"],
    ["ai", "最初の返信"],
    ["developer", "次の質問"],
    ["ai", "再開した返信"],
  ]);
  expect(itemsOf(row!.id)[0]!.session!.id).toBe(first.id);
});

it("コメントのスレッドは、セッションを再開できないときやエージェント・接続先・モデルが変わったときは、新しいセッションを開いてスレッドの履歴を渡す", async () => {
  prepare();
  lesson("L");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  let replyText = "最初の返信";
  sessions.set((params) =>
    params.purpose === "improvement_comment_reply"
      ? ok(
          completion(
            JSON.stringify({
              reply: replyText,
              edits: null,
              title: null,
              body: null,
              loosensVerification: false,
              justification: null,
            }),
          ),
        )
      : defaultReply(params),
  );
  await respond(`/improvement-items/${item.id}/comments`, { body: "最初の質問" });
  await f.runner.improvements.idle();
  const first = itemsOf(row!.id)[0]!.session!;
  const script = (f.agent as unknown as { script: { session_resume?: unknown } }).script;
  const commentSessions = () =>
    f.agent.opened.filter(
      (params) => params.readOnlyTools !== undefined && params.cwd.includes("comment-"),
    );
  const commentCalls = () =>
    sessions.calls.filter((call) => call.purpose === "improvement_comment_reply");
  script.session_resume = "fail";
  replyText = "再開できないときの返信";
  await respond(`/improvement-items/${item.id}/comments`, { body: "二度目" });
  await f.runner.improvements.idle();
  expect(commentSessions().map((params) => params.resume)).toEqual([false, true, false]);
  expect(commentCalls().at(-1)!.prompt).toContain("スレッドの履歴");
  expect(commentCalls().at(-1)!.prompt).toContain("開発者: 最初の質問");
  expect(commentCalls().at(-1)!.prompt).toContain("AI: 最初の返信");
  expect(commentCalls().at(-1)!.prompt).toContain("開発者のコメント\n二度目");
  const second = itemsOf(row!.id)[0]!.session!;
  expect(second.id).not.toBe(first.id);

  script.session_resume = { model: "changed-model" };
  replyText = "モデル変更の返信";
  const beforeModel = commentSessions().length;
  await respond(`/improvement-items/${item.id}/comments`, { body: "三度目" });
  await f.runner.improvements.idle();
  expect(
    commentSessions()
      .slice(beforeModel)
      .map((params) => params.resume),
  ).toEqual([true, false]);
  expect(commentCalls().at(-1)!.prompt).toContain("開発者: 二度目");
  expect(commentCalls().at(-1)!.prompt).toContain("AI: 再開できないときの返信");
  const third = itemsOf(row!.id)[0]!.session!;
  expect(third.id).not.toBe(second.id);
  expect(third.model).toBe("fake");

  script.session_resume = undefined;
  setting("default_api_provider", "ollama-cloud");
  setting("default_model", "deepseek-v4.1-flash:1214");
  replyText = "接続先変更の返信";
  const beforeProvider = commentSessions().length;
  await respond(`/improvement-items/${item.id}/comments`, { body: "四度目" });
  await f.runner.improvements.idle();
  expect(
    commentSessions()
      .slice(beforeProvider)
      .map((params) => params.resume),
  ).toEqual([false]);
  expect(commentCalls().at(-1)!.prompt).toContain("開発者: 三度目");
  expect(commentCalls().at(-1)!.prompt).toContain("AI: モデル変更の返信");
  const fourth = itemsOf(row!.id)[0]!.session!;
  expect(fourth.apiProvider).toBe("ollama-cloud");
  expect(fourth.model).toBe("deepseek-v4.1-flash:1214");

  setting("default_agent", "codex");
  replyText = "エージェント変更の返信";
  const beforeAgent = commentSessions().length;
  await respond(`/improvement-items/${item.id}/comments`, { body: "五度目" });
  await f.runner.improvements.idle();
  expect(
    commentSessions()
      .slice(beforeAgent)
      .map((params) => params.resume),
  ).toEqual([false]);
  expect(commentCalls().at(-1)!.prompt).toContain("開発者: 四度目");
  expect(commentCalls().at(-1)!.prompt).toContain("AI: 接続先変更の返信");
  expect(itemsOf(row!.id)[0]!.session!.agent).toBe("codex");
});

it("個人の指示の改善案では、対象のパスの下だけをチェックアウトした作業場所で動き、対象の外を変える編集は同じセッションでやり直させる", async () => {
  f.git.init(f.home, {
    files: { "agents/rule.md": original, "single.md": "単一\n", "README.md": "外\n" },
  });
  f.git.addRemote(f.home);
  setImprovementState();
  setting("personal_repository", f.home);
  setting("personal_paths", "agents, single.md");
  lesson("P", "personal");
  const observed: { purpose: string; readme: boolean; agents: boolean; single: boolean }[] = [];
  const opened: { readable: string }[] = [];
  let editAttempts = 0;
  sessions.set((params) => {
    if (params.purpose === "improvement_group" || params.purpose === "improvement_edits") {
      observed.push({
        purpose: params.purpose,
        readme: existsSync(join(params.cwd, "README.md")),
        agents: existsSync(join(params.cwd, "agents", "rule.md")),
        single: existsSync(join(params.cwd, "single.md")),
      });
      if (!params.prompt.startsWith("前の回答の修正点"))
        opened.push({
          readable: /読めるファイルの範囲\n([^\n]+)\n/.exec(params.prompt)?.[1] ?? "",
        });
    }
    if (params.purpose === "improvement_group") return defaultReply(params);
    if (params.purpose === "improvement_edits") {
      editAttempts++;
      if (editAttempts === 1)
        return ok(
          completion(
            JSON.stringify({
              ...proposal,
              edits: [{ path: "README.md", op: "create", content: "外\n" }],
            }),
          ),
        );
      return ok(
        completion(
          JSON.stringify({
            ...proposal,
            edits: [
              {
                path: "agents/rule.md",
                op: "replace",
                old: "- 既存\n",
                new: "- 既存\n- 索引を確かめる\n",
              },
            ],
          }),
        ),
      );
    }
    return defaultReply(params);
  });
  await round();
  expect(observed).toEqual([
    { purpose: "improvement_group", readme: false, agents: true, single: true },
    { purpose: "improvement_edits", readme: false, agents: true, single: true },
    { purpose: "improvement_edits", readme: false, agents: true, single: true },
  ]);
  const roots = f.agent.opened
    .filter((params) => params.readOnlyTools !== undefined)
    .map((params) => ({ cwd: params.cwd, roots: params.readOnlyTools!.roots }));
  expect(roots.map(({ roots }) => roots)).toEqual(
    roots.map(({ cwd }) => [join(cwd, "agents"), join(cwd, "single.md")]),
  );
  expect(opened.map(({ readable }) => readable)).toEqual([
    "agents, single.md の下だけ",
    "agents, single.md の下だけ",
  ]);
  expect(f.git.calls.some((call) => call.method === "improvement.sparseCheckout")).toBe(true);
  const [row] = rows();
  expect(itemsOf(row!.id).map((item) => [item.path, item.before, item.after])).toEqual([
    ["agents/rule.md", original, "# 規約\n- 既存\n- 索引を確かめる\n"],
  ]);
});

it("個人の指示の対象のパスが空なら、作業場所を sparse checkout しない", async () => {
  f.git.init(f.home, { files: { "agents/rule.md": original, "README.md": "外\n" } });
  f.git.addRemote(f.home);
  setImprovementState();
  setting("personal_repository", f.home);
  setting("personal_paths", "");
  lesson("P", "personal");
  const observed: boolean[] = [];
  sessions.set((params) => {
    if (params.purpose === "improvement_group") {
      observed.push(existsSync(join(params.cwd, "README.md")));
      return defaultReply(params);
    }
    if (params.purpose === "improvement_edits") {
      observed.push(existsSync(join(params.cwd, "README.md")));
      return ok(
        completion(
          JSON.stringify({
            ...proposal,
            edits: [
              {
                path: "agents/rule.md",
                op: "replace",
                old: "- 既存\n",
                new: "- 既存\n- 索引を確かめる\n",
              },
            ],
          }),
        ),
      );
    }
    return defaultReply(params);
  });
  await round();
  expect(observed).toEqual([true, true]);
  expect(f.git.calls.some((call) => call.method === "improvement.sparseCheckout")).toBe(false);
  expect(itemsOf(rows()[0]!.id).map((item) => item.path)).toEqual(["agents/rule.md"]);
});

it("改善案の AI のセッションの出力が合わなければ同じセッションで 1 回だけやり直し、応答ごとに利用量を 1 行書く", async () => {
  prepare();
  lesson("L");
  let groupAttempts = 0;
  const replyWithUsage = (data: unknown, input: number, output: number): SessionMockReply =>
    ok({ ...completion(JSON.stringify(data), input, output), model: "m1" });
  sessions.set((params) => {
    if (params.purpose === "improvement_group") {
      groupAttempts++;
      if (groupAttempts === 1) return replyWithUsage("not json", 10, 2);
      return replyWithUsage([{ op: "create", lessons: ["L"] }], 20, 4);
    }
    if (params.purpose === "improvement_edits") return replyWithUsage(proposal, 30, 6);
    return defaultReply(params);
  });
  await round();
  expect(rows()).toHaveLength(1);
  expect(groupAttempts).toBe(2);
  expect(f.agent.opened.filter((params) => params.readOnlyTools !== undefined)).toHaveLength(2);
  const groupCalls = sessions.calls.filter((call) => call.purpose === "improvement_group");
  expect(groupCalls).toHaveLength(2);
  expect(groupCalls[1]!.prompt).toContain("前の回答の修正点");
  expect(groupCalls[1]!.sessionId).toBe(groupCalls[0]!.sessionId);
  const usage = f.db.select().from(completionUsage).all();
  expect(
    usage
      .filter((row) => row.purpose === "improvement_group")
      .map((row) => ({
        conversationId: row.conversationId,
        model: row.model,
        input: row.inputTokens,
        output: row.outputTokens,
      })),
  ).toEqual([
    { conversationId: null, model: "m1", input: 10, output: 2 },
    { conversationId: null, model: "m1", input: 20, output: 4 },
  ]);
  expect(
    usage
      .filter((row) => row.purpose === "improvement_edits")
      .map((row) => ({
        conversationId: row.conversationId,
        model: row.model,
        input: row.inputTokens,
        output: row.outputTokens,
      })),
  ).toEqual([{ conversationId: null, model: "m1", input: 30, output: 6 }]);
});

it("改善案の AI のセッションの応答が 10 分を過ぎたら止めて失敗にし、セッションの記録は残す", async () => {
  prepare();
  lesson("L");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  sessions.set((params) => {
    if (params.purpose === "improvement_comment_reply")
      return new Promise<SessionMockReply>((resolve) => {
        params.signal.addEventListener(
          "abort",
          () => resolve(err({ kind: "execution", message: "aborted" })),
          { once: true },
        );
      });
    return defaultReply(params);
  });
  expect(await respond(`/improvement-items/${item.id}/comments`, { body: "質問" })).toMatchObject({
    status: 202,
  });
  await vi.waitFor(() => expect(itemsOf(row!.id)[0]!.replyingSince).not.toBeNull(), {
    interval: 1,
  });
  const now = f.runner.runtime.options.clock.now();
  await f.advanceTo(now + 600000);
  await f.runner.improvements.idle();
  const after = itemsOf(row!.id)[0]!;
  expect(after.replyingSince).toBeNull();
  expect(after.session).not.toBeNull();
  expect(
    f.db
      .select()
      .from(improvementComments)
      .where(eq(improvementComments.itemId, item.id))
      .all()
      .at(-1),
  ).toMatchObject({
    author: "ai",
    body: "返信できませんでした: 改善案の処理が 10 分以内に終わりませんでした。",
    failed: true,
  });
});

it("改善案を作る AI のセッションの応答が 5 時間を過ぎたら止めて失敗にし、回の失敗の理由を残す", async () => {
  prepare();
  lesson("L");
  sessions.set((params) => {
    if (params.purpose === "improvement_edits")
      return new Promise<SessionMockReply>((resolve) => {
        params.signal.addEventListener(
          "abort",
          () => resolve(err({ kind: "execution", message: "aborted" })),
          { once: true },
        );
      });
    return defaultReply(params);
  });
  const startedAt = f.runner.runtime.options.clock.now();
  f.runner.lessons.manual();
  await vi.waitFor(
    () => expect(sessions.calls.some((call) => call.purpose === "improvement_edits")).toBe(true),
    { interval: 1 },
  );
  await f.advanceTo(startedAt + 5 * 60 * 60 * 1000);
  await f.runner.lessons.idle();
  expect(rows()).toEqual([]);
  expect(improvementState()!.lastError).toBe("改善案の処理が 5 時間以内に終わりませんでした。");
});

it("改善案の AI のセッションの出力のやり直しは、最初の呼び出しからの残り時間で打ち切られる", async () => {
  prepare();
  lesson("L");
  const firstStarted = deferred();
  const releaseFirst = deferred();
  let attempts = 0;
  let abortedAt: number | undefined;
  sessions.set((params) => {
    if (params.purpose === "improvement_group") {
      attempts++;
      if (attempts === 1) {
        firstStarted.resolve();
        return releaseFirst.promise.then(() => ok(completion("not json")));
      }
      return new Promise<SessionMockReply>((resolve) => {
        params.signal.addEventListener(
          "abort",
          () => {
            abortedAt = f.runner.runtime.options.clock.now();
            resolve(err({ kind: "execution", message: "aborted" }));
          },
          { once: true },
        );
      });
    }
    return defaultReply(params);
  });
  const startedAt = f.runner.runtime.options.clock.now();
  const expiresAt = startedAt + 5 * 60 * 60 * 1000;
  f.runner.lessons.manual();
  await firstStarted.promise;
  await f.advanceTo(expiresAt - 60_000);
  releaseFirst.resolve();
  await vi.waitFor(() => expect(attempts).toBe(2), { interval: 1 });
  await f.advanceTo(expiresAt - 1);
  expect(abortedAt).toBeUndefined();
  await f.advanceTo(expiresAt);
  await f.runner.lessons.idle();
  expect(abortedAt).toBe(expiresAt);
  expect(attempts).toBe(2);
  expect(rows()).toEqual([]);
  expect(improvementState()!.lastError).toBe("改善案の処理が 5 時間以内に終わりませんでした。");
});

it("5 時間の期限ちょうどに 1 回目の形が崩れた出力が返ったときは 2 回目を呼ばず、期限切れの失敗にする", async () => {
  prepare();
  lesson("L");
  const firstStarted = deferred();
  const releaseFirst = deferred();
  let attempts = 0;
  sessions.set((params) => {
    if (params.purpose === "improvement_group") {
      attempts++;
      if (attempts === 1) {
        firstStarted.resolve();
        return releaseFirst.promise.then(() => ok(completion("not json")));
      }
      return defaultReply(params);
    }
    return defaultReply(params);
  });
  const startedAt = f.runner.runtime.options.clock.now();
  f.runner.lessons.manual();
  await firstStarted.promise;
  f.setTime(startedAt + 5 * 60 * 60 * 1000);
  releaseFirst.resolve();
  await f.runner.lessons.idle();
  expect(attempts).toBe(1);
  expect(rows()).toEqual([]);
  expect(improvementState()!.lastError).toBe("改善案の処理が 5 時間以内に終わりませんでした。");
});

it("基準を見直す AI のセッションの応答が 5 時間を過ぎたら止めて失敗にし、回の失敗の理由を残して criteriaCheckedAt を進めない", async () => {
  prepare();
  lesson("L");
  await round();
  const [created] = rows();
  const item = itemsOf(created!.id)[0]!;
  await rejectItem(item.id, "規則が重なる");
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
  sessions.wrap((params, previous) => {
    if (params.purpose === "criteria_update")
      return new Promise<SessionMockReply>((resolve) => {
        params.signal.addEventListener(
          "abort",
          () => resolve(err({ kind: "execution", message: "aborted" })),
          { once: true },
        );
      });
    return previous(params);
  });
  const startedAt = f.runner.runtime.options.clock.now();
  f.runner.lessons.manual();
  await vi.waitFor(
    () => expect(sessions.calls.some((call) => call.purpose === "criteria_update")).toBe(true),
    { interval: 1 },
  );
  await f.advanceTo(startedAt + 5 * 60 * 60 * 1000);
  await f.runner.lessons.idle();
  expect(improvementState()!.criteriaCheckedAt).toBeNull();
  expect(improvementState()!.lastError).toBe("改善案の処理が 5 時間以内に終わりませんでした。");
});

it("反映を当て直す AI のセッションの応答が 5 時間を過ぎたら止めて失敗にし、当て直しの失敗の文を残す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  f.git.commitOnRemote(f.home, "main", "同じ行", { "docs/rule.md": "# 規約\n- 既存\n- 別\n" });
  let abortedAt: number | undefined;
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_reapply_edits")
      return new Promise<SessionMockReply>((resolve) => {
        params.signal.addEventListener(
          "abort",
          () => {
            abortedAt = f.runner.runtime.options.clock.now();
            resolve(err({ kind: "execution", message: "aborted" }));
          },
          { once: true },
        );
      });
    return previous(params);
  });
  await adoptItem(item.id);
  const startedAt = f.runner.runtime.options.clock.now();
  await applyItems([{ itemId: item.id }]);
  await vi.waitFor(
    () =>
      expect(sessions.calls.some((call) => call.purpose === "improvement_reapply_edits")).toBe(
        true,
      ),
    { interval: 1 },
  );
  const expiresAt = startedAt + 5 * 60 * 60 * 1000;
  await f.advanceTo(expiresAt - 1);
  await new Promise((resolve) => setImmediate(resolve));
  expect(abortedAt).toBeUndefined();
  await f.advanceTo(expiresAt);
  await f.runner.improvements.idle();
  expect(abortedAt).toBe(expiresAt);
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect(run.failures.map((failure) => failure.reason)).toEqual([
    "最新の内容に変更を当て直す AI の呼び出しに失敗しました。",
  ]);
});

it("失敗を AI と直す会話の AI のセッションの応答が 10 分を過ぎたら止めて失敗にし、セッションの記録は残す", async () => {
  prepare();
  lesson("L");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_failure_reply")
      return new Promise<SessionMockReply>((resolve) => {
        params.signal.addEventListener(
          "abort",
          () => resolve(err({ kind: "execution", message: "aborted" })),
          { once: true },
        );
      });
    return previous(params);
  });
  expect(await respond(`/improvements/apply/${run.id}/messages`, { body: "直して" })).toMatchObject(
    {
      status: 202,
    },
  );
  await vi.waitFor(
    () =>
      expect(sessions.calls.some((call) => call.purpose === "improvement_failure_reply")).toBe(
        true,
      ),
    { interval: 1 },
  );
  const now = f.runner.runtime.options.clock.now();
  await f.advanceTo(now + 600000);
  await f.runner.improvements.idle();
  const thread = f.db
    .select()
    .from(improvementApplyRuns)
    .where(eq(improvementApplyRuns.id, run.id))
    .get()!;
  expect(thread.replyingSince).toBeNull();
  expect(thread.session).toMatchObject({
    id: expect.any(String),
    agent: "claude",
    apiProvider: "default",
    model: "fake",
  });
  expect(
    f.db
      .select()
      .from(improvementFailureMessages)
      .where(eq(improvementFailureMessages.threadId, run.id))
      .all()
      .at(-1),
  ).toMatchObject({
    author: "ai",
    body: "返信できませんでした: 改善案の処理が 10 分以内に終わりませんでした。",
    failed: true,
  });
});

it("失敗を AI と直す会話の返信中は lastApply.replying を真にし、返信が終わると偽にする", async () => {
  prepare();
  lesson("L");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  const { release } = hold("improvement_failure_reply");
  await respond(`/improvements/apply/${run.id}/messages`, { body: "直して" });
  expect(
    f.db.select().from(improvementApplyRuns).where(eq(improvementApplyRuns.id, run.id)).get()!
      .replyingSince,
  ).not.toBeNull();
  release();
  await f.runner.improvements.idle();
  const thread = f.db
    .select()
    .from(improvementApplyRuns)
    .where(eq(improvementApplyRuns.id, run.id))
    .get()!;
  expect(thread.replyingSince).toBeNull();
  expect(thread.session).toMatchObject({
    id: expect.any(String),
    agent: "claude",
    apiProvider: "default",
    model: "fake",
    criteriaTip: expect.any(String),
    diffHashes: [{ improvementId: row!.id, diffHash: expect.any(String) }],
  });
});

it("改善案の AI のセッションは全体の設定の接続先とモデルを使い、Ollama Cloud ではモデルと effort max を渡し、デフォルトでは渡さない", async () => {
  prepare();
  lesson("L");
  sessions.set((params) => {
    if (params.purpose === "improvement_group")
      return ok(completion(JSON.stringify([{ op: "create", lessons: ["L"] }])));
    if (params.purpose === "improvement_edits") return ok(completion(JSON.stringify(proposal)));
    if (params.purpose === "improvement_comment_reply")
      return ok(
        completion(
          JSON.stringify({
            reply: "返信",
            edits: null,
            title: null,
            body: null,
            loosensVerification: false,
            justification: null,
          }),
        ),
      );
    return defaultReply(params);
  });
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await respond(`/improvement-items/${item.id}/comments`, { body: "質問" });
  await f.runner.improvements.idle();
  const defaultSessions = f.agent.opened.filter((params) => params.readOnlyTools !== undefined);
  expect(defaultSessions.length).toBeGreaterThanOrEqual(3);
  for (const opened of defaultSessions)
    expect({
      model: opened.model,
      effort: opened.effort,
      agent: opened.agent,
      apiProvider: opened.apiProvider,
    }).toEqual({ model: null, effort: undefined, agent: "claude", apiProvider: "default" });

  await rejectItem(item.id, "不要");
  setting("default_api_provider", "ollama-cloud");
  setting("default_model", "deepseek-v4.1-flash:1214");
  lesson("M");
  const before = f.agent.opened.length;
  sessions.set((params) => {
    if (params.purpose === "improvement_group")
      return ok(completion(JSON.stringify([{ op: "create", lessons: ["M"] }])));
    if (params.purpose === "improvement_edits")
      return ok(
        completion(
          JSON.stringify({
            ...proposal,
            edits: [{ path: "docs/other.md", op: "create", content: "索引を確かめる\n" }],
          }),
        ),
      );
    return defaultReply(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  const cloudSessions = f.agent.opened
    .slice(before)
    .filter((params) => params.readOnlyTools !== undefined);
  expect(cloudSessions.length).toBeGreaterThanOrEqual(2);
  for (const opened of cloudSessions)
    expect({
      model: opened.model,
      effort: opened.effort,
      agent: opened.agent,
      apiProvider: opened.apiProvider,
    }).toEqual({
      model: "deepseek-v4.1-flash:1214",
      effort: "max",
      agent: "claude",
      apiProvider: "ollama-cloud",
    });
});

it("変更の単位の採用と取り消しは、状態が変わるときだけ改善案のできごとに残る", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  await adoptItem(item.id);
  await adoptItem(item.id, false);
  await adoptItem(item.id, false);
  expect(eventSummary(row!.id)).toEqual([
    { kind: "adopted", path: null, detail: null, count: null, failures: null },
    { kind: "created", path: null, detail: null, count: 1, failures: null },
    {
      kind: "unadopted",
      path: null,
      detail: null,
      count: null,
      failures: null,
    },
  ]);
});

it("回のできごととして、作った改善案・足した改善案・除外した教訓・失敗した基準の見直しを記録する", async () => {
  prepare();
  seedPersonalGroups({ id: "M", statement: "再起動の確認を足す" });
  lesson("S", "personal", "S の教訓");
  f.db
    .insert(improvements)
    .values({
      id: "old-rej",
      source: "lessons",
      target: "project",
      projectId: "p",
      repositoryPath: f.home,
      defaultBranch: "main",
      branch: null,
      baseCommit: null,
      headCommit: null,
      title: "古い案",
      body: "",
      loosensVerification: false,
      justification: null,
      judgments: null,
      state: "rejected",
      rejectReason: "要らない",
      appliedCommit: null,
      appliedAt: null,
      createdAt: 1,
      updatedAt: 5,
    })
    .run();
  const attachedProposal = {
    title: "A を足す案",
    body: "A を足す本文",
    commitType: "docs",
    changeType: "behavioral",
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
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_group") {
      if (params.prompt.includes('"id":"M"'))
        return ok(
          completion(
            JSON.stringify([
              {
                op: "attach",
                lessons: ["M"],
                improvement: rows().find((row) => row.state === "open")!.id,
              },
              {
                op: "skip",
                lesson: "S",
                skip: "project_specific",
                duplicateOf: null,
                path: null,
                reason: "1 つのプロジェクトだけの話",
              },
            ]),
          ),
        );
      return ok(completion(JSON.stringify(firstGroupActions())));
    }
    if (params.purpose === "improvement_edits")
      return ok(
        completion(
          JSON.stringify(
            params.prompt.includes("再起動の確認を足す") ? attachedProposal : proposal,
          ),
        ),
      );
    if (params.purpose === "criteria_update") return err({ kind: "execution", message: "壊れた" });
    return previous(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  const existing = rows().find((row) => row.title === attachedProposal.title)!;
  expect(
    rows()
      .filter((row) => row.state !== "rejected")
      .map((row) => [row.id, row.title]),
  ).toEqual([[existing.id, attachedProposal.title]]);
  expect(improvementState()!.lastError).toBe("エージェントでの実行に失敗しました。");
  expect(eventSummary(existing.id)).toEqual([
    { kind: "created", path: null, detail: null, count: 1, failures: null },
    { kind: "lessons_added", path: null, detail: null, count: 1, failures: null },
  ]);
  const stateRow = f.db.select().from(settings).where(eq(settings.key, "improvement_state")).get()!
    .value as { lastStartedAt: number };
  expect(roundEvents().every((event) => event.roundStartedAt === stateRow.lastStartedAt)).toBe(
    true,
  );
  expect(
    roundEventSummary().filter(
      (event) =>
        event.step === "propose" &&
        [
          "step_started",
          "step_finished",
          "proposal_created",
          "proposal_attached",
          "criteria_failed",
        ].includes(event.kind),
    ),
  ).toEqual(
    sortRound([
      {
        step: "propose",
        kind: "step_started",
        refId: null,
        subject: null,
        detail: null,
        count: null,
        total: 103,
      },
      {
        step: "propose",
        kind: "proposal_created",
        refId: existing.id,
        subject: proposal.title,
        detail: null,
        count: 1,
        total: null,
      },
      {
        step: "propose",
        kind: "proposal_attached",
        refId: existing.id,
        subject: attachedProposal.title,
        detail: null,
        count: 1,
        total: null,
      },
      {
        step: "propose",
        kind: "criteria_failed",
        refId: null,
        subject: null,
        detail: "エージェントでの実行に失敗しました。",
        count: null,
        total: null,
      },
      {
        step: "propose",
        kind: "step_finished",
        refId: null,
        subject: null,
        detail: null,
        count: 103,
        total: 103,
      },
    ]),
  );
  expect(
    roundEventSummary().filter((event) => event.kind === "lesson_skipped" && event.refId === "S"),
  ).toEqual([
    {
      step: "propose",
      kind: "lesson_skipped",
      refId: "S",
      subject: "S の教訓",
      detail: "1 つのプロジェクトだけの話",
      count: null,
      total: null,
    },
  ]);
});

it("基準を見直して変えないときと変えるときの回のできごとを残す", async () => {
  prepare();
  lesson("L");
  f.db
    .insert(improvements)
    .values({
      id: "old-rej",
      source: "lessons",
      target: "project",
      projectId: "p",
      repositoryPath: f.home,
      defaultBranch: "main",
      branch: "mantra/improve-old-rej",
      baseCommit: "b",
      headCommit: "h",
      title: "古い案",
      body: "",
      loosensVerification: false,
      justification: null,
      judgments: null,
      state: "rejected",
      rejectReason: "要らない",
      appliedCommit: null,
      appliedAt: null,
      createdAt: 1,
      updatedAt: 5,
    })
    .run();
  f.db
    .insert(improvementItems)
    .values({
      id: "old-rej-item",
      improvementId: "old-rej",
      path: "docs/old.md",
      replyingSince: null,
      conflictResolved: false,
      error: null,
      createdAt: 1,
      updatedAt: 5,
    })
    .run();
  let change = false;
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_group")
      return err({ kind: "execution", message: "壊れた" });
    if (params.purpose === "criteria_update")
      return ok(
        completion(
          JSON.stringify(
            change
              ? {
                  change: true,
                  title: "基準を直す",
                  body: "却下の理由を反映する。",
                  commitType: "docs",
                  changeType: "behavioral",
                  edits: [
                    {
                      path: "docs/improvement-criteria.md",
                      op: "replace",
                      old: "## 改善案を作る基準",
                      new: "## 改善案を作る基準 (直した)",
                    },
                  ],
                }
              : { change: false },
          ),
        ),
      );
    return previous(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(
    roundEvents()
      .filter((event) => event.kind === "proposal_failed")
      .map(({ subject, count, detail }) => ({ subject, count, detail })),
  ).toEqual([
    {
      subject: lessonRow("L").statement,
      count: 1,
      detail: "エージェントでの実行に失敗しました。",
    },
  ]);
  expect(
    roundEvents()
      .filter((event) => event.kind === "criteria_unchanged")
      .map((event) => event.kind),
  ).toEqual(["criteria_unchanged"]);
  expect(rows().filter((row) => row.source === "criteria")).toEqual([]);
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
  change = true;
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  const criteria = rows().find((row) => row.source === "criteria")!;
  expect(eventSummary(criteria.id)).toEqual([
    { kind: "created", path: null, detail: null, count: null, failures: null },
  ]);
  expect(
    roundEvents()
      .filter((event) => event.kind === "criteria_changed")
      .map(({ refId, subject }) => ({ refId, subject })),
  ).toEqual([{ refId: criteria.id, subject: "基準を直す" }]);
  expect(roundEvents().filter((event) => event.kind === "criteria_unchanged")).toEqual([]);
});

it("新しい回が始まると、前の失敗した回のできごとを消す", async () => {
  prepare();
  lesson("L");
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_group")
      return err({ kind: "execution", message: "壊れた" });
    return previous(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  const first = roundEvents();
  expect(first.length).toBeGreaterThan(0);
  const firstStartedAt = first[0]!.roundStartedAt;
  const secondStartedAt = f.runner.runtime.options.clock.now() + 1000;
  f.setTime(secondStartedAt);
  const release = deferred();
  sessions.set(async (params) => {
    if (params.purpose === "improvement_group") {
      await release.promise;
      return err({ kind: "execution", message: "壊れた" });
    }
    return defaultReply(params);
  });
  f.runner.lessons.manual();
  await vi.waitFor(
    () => {
      const events = roundEvents();
      expect(events.length).toBeGreaterThan(0);
      expect(events.every((event) => event.roundStartedAt === secondStartedAt)).toBe(true);
    },
    { interval: 1 },
  );
  expect(roundEvents().some((event) => event.roundStartedAt === firstStartedAt)).toBe(false);
  release.resolve();
  await f.runner.lessons.idle();
});

it("ランナーは 5 分おきに既定ブランチの先端を確かめ、進んでいれば機械的な rebase で載せ替え、差分が変わらなければ知らせず土台だけを更新する", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  await waitImprovementNotices(row!.id, 1);
  const noticesBefore = improvementNotices(row!.id).length;
  f.git.commitOnRemote(f.home, "main", "別の変更", { "other.md": "別\n" });
  f.runner.improvements.rebase.start();
  await f.advanceTo(f.runner.runtime.options.clock.now() + 5 * 60 * 1000);
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect(after.state).toBe("open");
  expect(itemsOf(row!.id).map((item) => [item.before, item.after, item.conflictResolved])).toEqual([
    [original, "# 規約\n- 既存\n- 索引を確かめる\n", false],
  ]);
  expect(f.db.select().from(improvementComments).all()).toEqual([]);
  expect(eventSummary(row!.id)).toEqual([
    { kind: "created", path: null, detail: null, count: 1, failures: null },
  ]);
  insertImprovementRow({
    id: "other",
    repositoryPath: f.home,
    createdAt: row!.createdAt + 1,
    path: "docs/other.md",
    before: null,
    after: "別\n",
  });
  await adoptItem("other-item");
  await waitImprovementNotices("other", 1);
  expect(improvementNotices(row!.id)).toHaveLength(noticesBefore);
});

it("載せ替えで衝突したファイルは AI に直させ、差分が変わった変更の単位だけ conflict_resolved を真にして open に戻し、採用を取り消す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  f.git.commitOnRemote(f.home, "main", "同じ行", {
    "docs/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_rebase")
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
                old: `# 規約\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 索引を確かめる\n>>>>>>> theirs\n`,
                new: "# 規約\n- 既存\n- 衝突を直した\n- 別\n- 索引を確かめる\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  const afterItem = itemsOf(row!.id)[0]!;
  expect([after.state, after.appliedCommit]).toEqual(["open", null]);
  expect([afterItem.before, afterItem.after]).toEqual([
    "# 規約\n- 既存\n- 別\n",
    "# 規約\n- 既存\n- 衝突を直した\n- 別\n- 索引を確かめる\n",
  ]);
  expect([afterItem.conflictResolved, afterItem.error]).toEqual([true, "衝突した箇所を直した"]);
  expect(
    f.db
      .select()
      .from(improvementComments)
      .where(eq(improvementComments.itemId, item.id))
      .all()
      .map((comment) => [comment.author, comment.body, comment.changedDiff]),
  ).toEqual([["ai", "衝突した箇所を直した", true]]);
  expect(eventSummary(row!.id)).toEqual([
    { kind: "adopted", path: null, detail: null, count: null, failures: null },
    { kind: "conflict_resolved", path: "docs/rule.md", detail: null, count: null, failures: null },
    { kind: "created", path: null, detail: null, count: 1, failures: null },
    { kind: "unadopted", path: null, detail: null, count: null, failures: null },
  ]);
});

it("載せ替えで衝突を AI が直したときは、差分が変わった変更の単位だけ conflict_resolved と注意とコメントを付け、変わっていない変更の単位には付けない", async () => {
  prepare();
  lesson();
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_edits")
      return ok(
        completion(
          JSON.stringify({
            title: "二つのファイルを直す",
            body: "本文",
            commitType: "docs",
            changeType: "behavioral",
            loosensVerification: false,
            justification: null,
            edits: [
              {
                path: "docs/rule.md",
                op: "replace",
                old: "- 既存\n",
                new: "- 既存\n- 索引を確かめる\n",
              },
              { path: "docs/notes.md", op: "create", content: "手順\n" },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await round();
  const [row] = rows();
  const items = itemsOf(row!.id);
  expect(items.map((item) => item.path)).toEqual(["docs/notes.md", "docs/rule.md"]);
  await adoptItem(items[0]!.id);
  f.git.commitOnRemote(f.home, "main", "同じ行", {
    "docs/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_rebase")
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
                old: "# 規約\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 索引を確かめる\n>>>>>>> theirs\n",
                new: "# 規約\n- 既存\n- 衝突を直した\n- 別\n- 索引を確かめる\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect(after.state).toBe("open");
  const notes = itemsOf(row!.id).find((item) => item.path === "docs/notes.md")!;
  const rule = itemsOf(row!.id).find((item) => item.path === "docs/rule.md")!;
  expect([notes.conflictResolved, notes.error]).toEqual([false, null]);
  expect([rule.before, rule.after]).toEqual([
    "# 規約\n- 既存\n- 別\n",
    "# 規約\n- 既存\n- 衝突を直した\n- 別\n- 索引を確かめる\n",
  ]);
  expect([rule.conflictResolved, rule.error]).toEqual([true, "衝突した箇所を直した"]);
  expect(
    f.db
      .select()
      .from(improvementComments)
      .all()
      .map((comment) => [comment.itemId, comment.author, comment.body]),
  ).toEqual([[rule.id, "ai", "衝突した箇所を直した"]]);
  expect(eventSummary(row!.id).filter((event) => event.kind === "conflict_resolved")).toEqual([
    { kind: "conflict_resolved", path: "docs/rule.md", detail: null, count: null, failures: null },
  ]);
});

it("載せ替えで衝突しない検証ファイルの削除が残るときは、AI が緩めないと申告しても全体の新しい差分で判定し直し、根拠を求めてから保存する", async () => {
  const { harness, items } = await harnessTwoFileImprovement();
  await adoptItem(items[0]!.id);
  f.git.commitOnRemote(harness, "main", "同じ行", {
    "harness/guidelines/core/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_rebase")
      return ok(
        completion(
          JSON.stringify({
            comment: "衝突を直した",
            loosensVerification: false,
            justification: null,
            edits: [
              {
                path: "harness/guidelines/core/rule.md",
                op: "replace",
                old: "# 規約\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 索引を確かめる\n>>>>>>> theirs\n",
                new: "# 規約\n- 既存\n- 衝突を直した\n- 別\n- 索引を確かめる\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect([after.state, after.loosensVerification, after.justification]).toEqual([
    "open",
    true,
    missingJustification,
  ]);
  expect(
    itemsOf(after.id).find((item) => item.path === "harness/agents/review-impl.md")!.after,
  ).toBe("# 観点\n- 残す\n");
  const calls = sessions.calls.filter((call) => call.purpose === "improvement_rebase");
  expect(calls).toHaveLength(2);
  expect(calls[1]!.sessionId).toBe(calls[0]!.sessionId);
});

it("コメントの返信で別のファイルだけを変えたときも、衝突しない検証ファイルの削除が残るなら全体の新しい差分で判定し直し、AI の根拠を保つ", async () => {
  const { items } = await harnessTwoFileImprovement();
  const rule = items.find((item) => item.path === "harness/guidelines/core/rule.md")!;
  sessions.wrap((params, previous) => {
    if (params.purpose !== "improvement_comment_reply") return previous(params);
    const old = "- 既存\n";
    const replacement = "- 既存\n- 索引を確かめる\n- 追加\n";
    if (params.prompt.includes("前の回答の修正点"))
      return ok(
        completion(
          JSON.stringify({
            reply: "直しました",
            edits: [
              { path: "harness/guidelines/core/rule.md", op: "replace", old, new: replacement },
            ],
            title: null,
            body: null,
            loosensVerification: true,
            justification: "残す観点を消したままにする根拠",
          }),
        ),
      );
    return ok(
      completion(
        JSON.stringify({
          reply: "直しました",
          edits: [
            { path: "harness/guidelines/core/rule.md", op: "replace", old, new: replacement },
          ],
          title: null,
          body: null,
          loosensVerification: false,
          justification: null,
        }),
      ),
    );
  });
  expect(await respond(`/improvement-items/${rule.id}/comments`, { body: "直して" })).toMatchObject(
    { status: 202 },
  );
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect([after.loosensVerification, after.justification]).toEqual([
    true,
    "残す観点を消したままにする根拠",
  ]);
  expect(
    itemsOf(after.id).find((item) => item.path === "harness/agents/review-impl.md")!.after,
  ).toBe("# 観点\n- 残す\n");
  const calls = sessions.calls.filter((call) => call.purpose === "improvement_comment_reply");
  expect(calls).toHaveLength(2);
  expect(calls[1]!.sessionId).toBe(calls[0]!.sessionId);
});

it("失敗を AI と直す返信で別のファイルだけを変えたときも、衝突しない検証ファイルの削除が残るなら全体の新しい差分で判定し直して根拠を求める", async () => {
  const { items } = await harnessTwoFileImprovement();
  await adoptItem(items[0]!.id);
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: items[0]!.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  sessions.wrap((params, previous) => {
    if (params.purpose !== "improvement_failure_reply") return previous(params);
    return ok(
      completion(
        JSON.stringify({
          reply: "直しました",
          edits: [
            {
              path: "harness/guidelines/core/rule.md",
              op: "replace",
              old: "- 既存\n",
              new: "- 既存\n- 索引を確かめる\n- 追加\n",
            },
          ],
          title: null,
          body: null,
          loosensVerification: false,
          justification: null,
        }),
      ),
    );
  });
  expect(await respond(`/improvements/apply/${run.id}/messages`, { body: "直して" })).toMatchObject(
    { status: 202 },
  );
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect([after.state, after.loosensVerification, after.justification]).toEqual([
    "open",
    true,
    missingJustification,
  ]);
  expect(
    itemsOf(after.id).find((item) => item.path === "harness/agents/review-impl.md")!.after,
  ).toBe("# 観点\n- 残す\n");
  const calls = sessions.calls.filter((call) => call.purpose === "improvement_failure_reply");
  expect(calls).toHaveLength(2);
  expect(calls[1]!.sessionId).toBe(calls[0]!.sessionId);
});

it("失敗を AI と直す会話で差分から消えたファイルの変更の単位は一覧から消す", async () => {
  const { row, items } = await twoFileImprovement();
  await adoptItem(items[0]!.id);
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: items[0]!.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  sessions.wrap((params, previous) => {
    if (params.purpose !== "improvement_failure_reply") return previous(params);
    return ok(
      completion(
        JSON.stringify({
          reply: "notes を元に戻しました",
          edits: [{ path: "docs/notes.md", op: "delete" }],
          title: null,
          body: null,
          loosensVerification: false,
          justification: null,
        }),
      ),
    );
  });
  expect(
    await respond(`/improvements/apply/${run.id}/messages`, { body: "notes を消して" }),
  ).toMatchObject({ status: 202 });
  await f.runner.improvements.idle();
  expect(itemsOf(row.id).map((item) => item.path)).toEqual(["docs/rule.md"]);
});

it("載せ替えで検証ファイルが rename され削除が畳まれても、AI が緩めないと申告すれば全体の新しい差分で判定し直して根拠を求める", async () => {
  const { harness, items } = await harnessVerificationProposal(
    [
      { path: "harness/agents/review-impl.md", op: "delete" },
      { path: "harness/scripts/check.mjs", op: "create", content: "# 観点\n- 残す\n" },
      {
        path: "harness/guidelines/core/rule.md",
        op: "replace",
        old: "- 既存\n",
        new: "- 既存\n- 索引を確かめる\n",
      },
    ],
    { title: "検証を移す", loosensVerification: true, justification: "元の根拠" },
  );
  await adoptItem(items[0]!.id);
  f.git.commitOnRemote(harness, "main", "同じ行", {
    "harness/guidelines/core/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_rebase")
      return ok(
        completion(
          JSON.stringify({
            comment: "衝突を直した",
            loosensVerification: false,
            justification: null,
            edits: [
              {
                path: "harness/guidelines/core/rule.md",
                op: "replace",
                old: "# 規約\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 索引を確かめる\n>>>>>>> theirs\n",
                new: "# 規約\n- 既存\n- 衝突を直した\n- 別\n- 索引を確かめる\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect([after.state, after.loosensVerification, after.justification]).toEqual([
    "open",
    true,
    missingJustification,
  ]);
  const byPath = new Map(itemsOf(after.id).map((item) => [item.path, item]));
  expect(byPath.get("harness/agents/review-impl.md")!.after).toBeNull();
  expect(byPath.get("harness/scripts/check.mjs")!.before).toBeNull();
  expect(byPath.get("harness/scripts/check.mjs")!.after).toBe("# 観点\n- 残す\n");
  const calls = sessions.calls.filter((call) => call.purpose === "improvement_rebase");
  expect(calls).toHaveLength(2);
  expect(calls[1]!.sessionId).toBe(calls[0]!.sessionId);
});

it("コメントの返信で別のファイルだけを変えたときも、rename された検証ファイルの削除を拾って根拠を求める", async () => {
  const { items } = await harnessVerificationProposal(
    [
      { path: "harness/agents/review-impl.md", op: "delete" },
      { path: "harness/scripts/check.mjs", op: "create", content: "# 観点\n- 残す\n" },
      {
        path: "harness/guidelines/core/rule.md",
        op: "replace",
        old: "- 既存\n",
        new: "- 既存\n- 索引を確かめる\n",
      },
    ],
    { title: "検証を移す", loosensVerification: true, justification: "元の根拠" },
  );
  const rule = items.find((item) => item.path === "harness/guidelines/core/rule.md")!;
  sessions.wrap((params, previous) => {
    if (params.purpose !== "improvement_comment_reply") return previous(params);
    return ok(
      completion(
        JSON.stringify({
          reply: "直しました",
          edits: [
            {
              path: "harness/guidelines/core/rule.md",
              op: "replace",
              old: "- 既存\n",
              new: "- 既存\n- 索引を確かめる\n- 追加\n",
            },
          ],
          title: null,
          body: null,
          loosensVerification: false,
          justification: null,
        }),
      ),
    );
  });
  expect(await respond(`/improvement-items/${rule.id}/comments`, { body: "直して" })).toMatchObject(
    {
      status: 202,
    },
  );
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect([after.loosensVerification, after.justification]).toEqual([true, missingJustification]);
  const byPath = new Map(itemsOf(after.id).map((item) => [item.path, item]));
  expect(byPath.get("harness/agents/review-impl.md")!.after).toBeNull();
  expect(byPath.get("harness/scripts/check.mjs")!.before).toBeNull();
  expect(byPath.get("harness/scripts/check.mjs")!.after).toBe("# 観点\n- 残す\n");
  const calls = sessions.calls.filter((call) => call.purpose === "improvement_comment_reply");
  expect(calls).toHaveLength(2);
  expect(calls[1]!.sessionId).toBe(calls[0]!.sessionId);
});

it("失敗を AI と直す返信で別のファイルだけを変えたときも、rename された検証ファイルの削除を拾って根拠を求める", async () => {
  const { items } = await harnessVerificationProposal(
    [
      { path: "harness/agents/review-impl.md", op: "delete" },
      { path: "harness/scripts/check.mjs", op: "create", content: "# 観点\n- 残す\n" },
      {
        path: "harness/guidelines/core/rule.md",
        op: "replace",
        old: "- 既存\n",
        new: "- 既存\n- 索引を確かめる\n",
      },
    ],
    { title: "検証を移す", loosensVerification: true, justification: "元の根拠" },
  );
  await adoptItem(items[0]!.id);
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: items[0]!.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  sessions.wrap((params, previous) => {
    if (params.purpose !== "improvement_failure_reply") return previous(params);
    return ok(
      completion(
        JSON.stringify({
          reply: "直しました",
          edits: [
            {
              path: "harness/guidelines/core/rule.md",
              op: "replace",
              old: "- 既存\n",
              new: "- 既存\n- 索引を確かめる\n- 追加\n",
            },
          ],
          title: null,
          body: null,
          loosensVerification: false,
          justification: null,
        }),
      ),
    );
  });
  expect(await respond(`/improvements/apply/${run.id}/messages`, { body: "直して" })).toMatchObject(
    { status: 202 },
  );
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect([after.state, after.loosensVerification, after.justification]).toEqual([
    "open",
    true,
    missingJustification,
  ]);
  const byPath = new Map(itemsOf(after.id).map((item) => [item.path, item]));
  expect(byPath.get("harness/agents/review-impl.md")!.after).toBeNull();
  expect(byPath.get("harness/scripts/check.mjs")!.before).toBeNull();
  expect(byPath.get("harness/scripts/check.mjs")!.after).toBe("# 観点\n- 残す\n");
  const calls = sessions.calls.filter((call) => call.purpose === "improvement_failure_reply");
  expect(calls).toHaveLength(2);
  expect(calls[1]!.sessionId).toBe(calls[0]!.sessionId);
});

it("新規作成の検証ファイルを含む改善案は、別ファイルの衝突を直しても削除と取り違えず検証を緩める印を付けない", async () => {
  const { harness, items } = await harnessVerificationProposal(
    [
      {
        path: "harness/scripts/new-check.mjs",
        op: "create",
        content: "#!/usr/bin/env node\nconsole.log('check')\n",
      },
      {
        path: "harness/guidelines/core/rule.md",
        op: "replace",
        old: "- 既存\n",
        new: "- 既存\n- 索引を確かめる\n",
      },
    ],
    { title: "検証を足す", loosensVerification: false, justification: null },
  );
  await adoptItem(items[0]!.id);
  f.git.commitOnRemote(harness, "main", "同じ行", {
    "harness/guidelines/core/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_rebase")
      return ok(
        completion(
          JSON.stringify({
            comment: "衝突を直した",
            loosensVerification: false,
            justification: null,
            edits: [
              {
                path: "harness/guidelines/core/rule.md",
                op: "replace",
                old: "# 規約\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 索引を確かめる\n>>>>>>> theirs\n",
                new: "# 規約\n- 既存\n- 衝突を直した\n- 別\n- 索引を確かめる\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect([after.state, after.loosensVerification, after.justification]).toEqual([
    "open",
    false,
    null,
  ]);
  expect(
    itemsOf(after.id).find((item) => item.path === "harness/scripts/new-check.mjs")!.after,
  ).toBe("#!/usr/bin/env node\nconsole.log('check')\n");
  expect(sessions.calls.filter((call) => call.purpose === "improvement_rebase")).toHaveLength(1);
});

it("ハーネスの衝突を AI が直したとき、直した後の差分で検証を緩めないと判定すれば、根拠を尋ねずにそのまま保存する", async () => {
  await harnessReviewConflict();
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_rebase")
      return ok(
        completion(
          JSON.stringify({
            comment: "衝突を直した",
            loosensVerification: false,
            justification: null,
            edits: [
              {
                path: "harness/agents/review-impl.md",
                op: "replace",
                old: "# 観点\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 足した\n>>>>>>> theirs\n- 残す\n",
                new: "# 観点\n- 既存\n- 別\n- 衝突を直した\n- 足した\n- 残す\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect([after.state, after.loosensVerification, after.justification]).toEqual([
    "open",
    false,
    null,
  ]);
  expect(sessions.calls.filter((call) => call.purpose === "improvement_rebase")).toHaveLength(1);
});

it("ハーネスの衝突を AI が直して検証を緩める差分になったときは、根拠を尋ねてから保存する", async () => {
  await harnessReviewConflict();
  sessions.wrap((params, previous) => {
    if (params.purpose !== "improvement_rebase") return previous(params);
    const old = "# 観点\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 足した\n>>>>>>> theirs\n- 残す\n";
    if (params.prompt.includes("前の回答の修正点"))
      return ok(
        completion(
          JSON.stringify({
            comment: "衝突を直した",
            loosensVerification: true,
            justification: "残す観点は別の規則に書いてある",
            edits: [
              {
                path: "harness/agents/review-impl.md",
                op: "replace",
                old,
                new: "# 観点\n- 既存\n- 別\n- 足した\n",
              },
            ],
          }),
        ),
      );
    return ok(
      completion(
        JSON.stringify({
          comment: "衝突を直した",
          loosensVerification: false,
          justification: null,
          edits: [
            {
              path: "harness/agents/review-impl.md",
              op: "replace",
              old,
              new: "# 観点\n- 既存\n- 別\n- 足した\n",
            },
          ],
        }),
      ),
    );
  });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect([after.state, after.loosensVerification, after.justification]).toEqual([
    "open",
    true,
    "残す観点は別の規則に書いてある",
  ]);
  const calls = sessions.calls.filter((call) => call.purpose === "improvement_rebase");
  expect(calls).toHaveLength(2);
  expect(calls[1]!.sessionId).toBe(calls[0]!.sessionId);
  expect(calls[1]!.prompt).toContain("前の回答の修正点");
});

it("載せ替えの AI が 2 回とも当てられないか呼び出しに失敗したときは、状態を変えず次の機会にやり直す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  await adoptItem(itemsOf(row!.id)[0]!.id);
  f.git.commitOnRemote(f.home, "main", "同じ行", {
    "docs/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  sessions.set((params) => {
    if (params.purpose === "improvement_rebase") return ok(completion("not json"));
    return defaultReply(params);
  });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  expect(sessions.calls.filter((call) => call.purpose === "improvement_rebase")).toHaveLength(2);
  expect([rows()[0]!.state, rows()[0]!.baseCommit, rows()[0]!.headCommit]).toEqual([
    "adopted",
    row!.baseCommit,
    row!.headCommit,
  ]);
  sessions.set((params) => {
    if (params.purpose === "improvement_rebase") return err({ kind: "execution", message: "失敗" });
    return defaultReply(params);
  });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  expect([rows()[0]!.state, rows()[0]!.baseCommit, rows()[0]!.headCommit]).toEqual([
    "adopted",
    row!.baseCommit,
    row!.headCommit,
  ]);
  sessions.set((params) => {
    if (params.purpose === "improvement_rebase")
      return ok(
        completion(
          JSON.stringify({
            comment: "直した",
            loosensVerification: false,
            justification: null,
            edits: [
              {
                path: "docs/rule.md",
                op: "replace",
                old: `# 規約\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 索引を確かめる\n>>>>>>> theirs\n`,
                new: "# 規約\n- 既存\n- 直した\n- 別\n- 索引を確かめる\n",
              },
            ],
          }),
        ),
      );
    return defaultReply(params);
  });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  expect(rows()[0]!.state).toBe("open");
  expect(itemsOf(row!.id).map((item) => [item.before, item.after])).toEqual([
    ["# 規約\n- 既存\n- 別\n", "# 規約\n- 既存\n- 直した\n- 別\n- 索引を確かめる\n"],
  ]);
});

it("衝突が無く機械的に当てた結果が提案の内容と同じなら、状態を変えず conflict_resolved も AI のコメントも書かず、差分から消えたファイルの変更の単位を消して diffHash が変わったときだけ知らせる", async () => {
  const { row } = await twoFileImprovement();
  await adoptItem(itemsOf(row.id)[0]!.id);
  await waitImprovementNotices(row.id, 2);
  const noticesBefore = improvementNotices(row.id).length;
  const tip = f.git.commitOnRemote(f.home, "main", "同じ変更", { "docs/notes.md": "手順\n" });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect([after.state, after.headCommit === tip, after.appliedCommit]).toEqual([
    "adopted",
    false,
    null,
  ]);
  expect(itemsOf(row.id).map((item) => [item.path, item.conflictResolved, item.error])).toEqual([
    ["docs/rule.md", false, null],
  ]);
  expect(f.db.select().from(improvementComments).all()).toEqual([]);
  expect(eventSummary(row.id)).toEqual([
    { kind: "adopted", path: null, detail: null, count: null, failures: null },
    { kind: "created", path: null, detail: null, count: 1, failures: null },
  ]);
  await waitImprovementNotices(row.id, noticesBefore + 1);
  expect(improvementNotices(row.id)).toHaveLength(noticesBefore + 1);
});

it("反映の当て直しで衝突したファイルを AI が直しても変更後の内容が提案の内容と同じなら、open に戻さず conflict_resolved も AI のコメントも書かずにそのまま反映する", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  f.git.commitOnRemote(f.home, "main", "同じ行", {
    "docs/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_reapply_edits")
      return ok(
        completion(
          JSON.stringify({
            comment: "当て直した",
            loosensVerification: false,
            justification: null,
            edits: [
              {
                path: "docs/rule.md",
                op: "replace",
                old: `# 規約\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 索引を確かめる\n>>>>>>> theirs\n`,
                new: "# 規約\n- 既存\n- 索引を確かめる\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  const afterItem = itemsOf(row!.id)[0]!;
  expect(after.state).toBe("applied");
  expect([afterItem.before, afterItem.after]).toEqual([
    "# 規約\n- 既存\n- 別\n",
    "# 規約\n- 既存\n- 索引を確かめる\n",
  ]);
  expect([afterItem.conflictResolved, afterItem.error]).toEqual([false, null]);
  expect(f.db.select().from(improvementComments).all()).toEqual([]);
  const pushed = f.git.commits.get(f.git.remoteHeadOf(f.home, "main")!)!;
  expect(pushed.files["docs/rule.md"]).toBe("# 規約\n- 既存\n- 索引を確かめる\n");
  expect(pushed.message).toBe(
    [
      `📝 docs: [BEHAVIORAL] ${proposal.title}`,
      "",
      proposal.body,
      "",
      "背景:",
      "- 検索を足す設計では索引を確かめる",
      "  当てはまる場面: 検索を足すとき",
      "",
      "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
      "",
      "Co-Authored-By: Claude <noreply@anthropic.com>",
    ].join("\n"),
  );
  expect(eventSummary(row!.id)).toEqual([
    { kind: "adopted", path: null, detail: null, count: null, failures: null },
    { kind: "apply_started", path: null, detail: null, count: 1, failures: null },
    { kind: "apply_succeeded", path: null, detail: null, count: 1, failures: null },
    { kind: "created", path: null, detail: null, count: 1, failures: null },
  ]);
});

it("載せ替えで衝突を AI が直した結果が提案の内容と同じなら、状態と conflict_resolved を変えず AI のコメントと error を書かず、diffHash が変わったときだけ知らせる", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  await waitImprovementNotices(row!.id, 2);
  const noticesBefore = improvementNotices(row!.id).length;
  f.git.commitOnRemote(f.home, "main", "同じ行", {
    "docs/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  const hashBefore = diffHashFromItems(itemsOf(row!.id));
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_rebase")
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
                old: `# 規約\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 索引を確かめる\n>>>>>>> theirs\n`,
                new: "# 規約\n- 既存\n- 索引を確かめる\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  const afterItem = itemsOf(row!.id)[0]!;
  expect(after.state).toBe("adopted");
  expect([afterItem.before, afterItem.after]).toEqual([
    "# 規約\n- 既存\n- 別\n",
    "# 規約\n- 既存\n- 索引を確かめる\n",
  ]);
  expect([afterItem.conflictResolved, afterItem.error]).toEqual([false, null]);
  expect(f.db.select().from(improvementComments).all()).toEqual([]);
  expect(eventSummary(row!.id)).toEqual([
    { kind: "adopted", path: null, detail: null, count: null, failures: null },
    { kind: "created", path: null, detail: null, count: 1, failures: null },
  ]);
  expect(diffHashFromItems(itemsOf(row!.id))).not.toBe(hashBefore);
  await waitImprovementNotices(row!.id, noticesBefore + 1);
  expect(improvementNotices(row!.id)).toHaveLength(noticesBefore + 1);
});

it("載せ替えで衝突を AI が直した結果が提案の内容と同じでも、判定し直した検証を緩める印と根拠を保存する", async () => {
  prepare();
  const harness = appRepository();
  f.git.init(harness, {
    files: {
      "docs/improvement-criteria.md": defaultCriteria,
      "harness/agents/review-impl.md": "# 観点\n- 残す\n",
      "harness/guidelines/core/rule.md": original,
    },
  });
  f.git.addRemote(harness);
  setImprovementState();
  insertImprovementRow({
    id: "target",
    target: "harness",
    repositoryPath: harness,
    state: "adopted",
    path: "harness/agents/review-impl.md",
    before: "# 観点\n- 残す\n",
    after: "# 観点\n- 残す\n- 足す\n",
  });
  f.git.commitOnRemote(harness, "main", "同じ行", {
    "harness/agents/review-impl.md": "# 観点\n- 残す\n- 別\n",
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_rebase")
      return ok(
        completion(
          JSON.stringify({
            comment: "衝突した箇所を直した",
            loosensVerification: true,
            justification: "既定ブランチが変えた行を消す差分になったため",
            edits: [
              {
                path: "harness/agents/review-impl.md",
                op: "replace",
                old: "# 観点\n- 残す\n<<<<<<< ours\n- 別\n=======\n- 足す\n>>>>>>> theirs\n",
                new: "# 観点\n- 残す\n- 足す\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  const after = rows().find((row) => row.id === "target")!;
  expect([after.state, after.loosensVerification, after.justification]).toEqual([
    "adopted",
    true,
    "既定ブランチが変えた行を消す差分になったため",
  ]);
  expect(
    itemsOf("target").map((item) => [item.before, item.after, item.conflictResolved, item.error]),
  ).toEqual([["# 観点\n- 残す\n- 別\n", "# 観点\n- 残す\n- 足す\n", false, null]]);
});

it("作業場所を作るときの差分の当て直しで衝突を AI が直した結果が提案の内容と同じでも、判定し直した検証を緩める印と根拠を保存する", async () => {
  prepare();
  const harness = appRepository();
  f.git.init(harness, {
    files: {
      "docs/improvement-criteria.md": defaultCriteria,
      "harness/agents/review-impl.md": "# 観点\n- 残す\n",
      "harness/guidelines/core/rule.md": original,
    },
  });
  f.git.addRemote(harness);
  setImprovementState();
  insertImprovementRow({
    id: "older",
    target: "harness",
    repositoryPath: harness,
    state: "adopted",
    createdAt: 1,
    path: "harness/agents/review-impl.md",
    before: "# 観点\n- 残す\n",
    after: "# 観点\n- 残す\n- 足す\n",
  });
  insertImprovementRow({
    id: "target",
    target: "harness",
    repositoryPath: harness,
    createdAt: 2,
    path: "harness/guidelines/core/rule.md",
    before: original,
    after: "# 規約\n- 既存\n- 索引を確かめる\n",
  });
  f.git.commitOnRemote(harness, "main", "同じ行", {
    "harness/agents/review-impl.md": "# 観点\n- 残す\n- 別\n",
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_rebase")
      return ok(
        completion(
          JSON.stringify({
            comment: "衝突した箇所を直した",
            loosensVerification: true,
            justification: "既定ブランチが変えた行を消す差分になったため",
            edits: [
              {
                path: "harness/agents/review-impl.md",
                op: "replace",
                old: "# 観点\n- 残す\n<<<<<<< ours\n- 別\n=======\n- 足す\n>>>>>>> theirs\n",
                new: "# 観点\n- 残す\n- 足す\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  expect(await respond("/improvement-items/target-item/comments", { body: "質問" })).toMatchObject({
    status: 202,
  });
  await f.runner.improvements.idle();
  const after = rows().find((row) => row.id === "older")!;
  expect([after.state, after.loosensVerification, after.justification]).toEqual([
    "adopted",
    true,
    "既定ブランチが変えた行を消す差分になったため",
  ]);
  expect(
    itemsOf("older").map((item) => [item.before, item.after, item.conflictResolved, item.error]),
  ).toEqual([["# 観点\n- 残す\n- 別\n", "# 観点\n- 残す\n- 足す\n", false, null]]);
});

it("載せ替えで変更後の内容が提案の内容と同じで差分が空になった改善案は、確認した時点の既定ブランチの先頭を applied_commit にして反映済みにし、当て直す前の変えるファイルから強さを決める", async () => {
  prepare();
  lesson();
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_edits")
      return ok(
        completion(
          JSON.stringify({
            ...proposal,
            edits: [{ path: "scripts/check.sh", op: "create", content: "#!/bin/sh\necho ok\n" }],
          }),
        ),
      );
    return previous(params);
  });
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  await waitImprovementNotices(row!.id, 2);
  const noticesBefore = improvementNotices(row!.id).length;
  f.git.commitOnRemote(f.home, "main", "先の変更", {
    "scripts/check.sh": "#!/bin/sh\necho ok\n",
  });
  const tip = f.git.commitOnRemote(f.home, "main", "後の変更", { "other.md": "別\n" });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  const now = f.runner.runtime.options.clock.now();
  expect([after.state, after.appliedCommit, after.appliedAt]).toEqual(["applied", tip, now]);
  expect(itemsOf(row!.id)).toEqual([]);
  expect([lessonRow().appliedAt, lessonRow().strength]).toEqual([now, "check"]);
  expect(eventSummary(row!.id)).toEqual([
    { kind: "adopted", path: null, detail: null, count: null, failures: null },
    { kind: "apply_succeeded", path: null, detail: null, count: 1, failures: null },
    { kind: "created", path: null, detail: null, count: 1, failures: null },
  ]);
  await waitImprovementNotices(row!.id, noticesBefore + 1);
  expect(improvementNotices(row!.id)).toHaveLength(noticesBefore + 1);
});

it("載せ替えで変更後の内容が提案の内容と違って変更の単位が空になった改善案は、変更 0 件のまま open に戻して採用を取り消す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  f.git.commitOnRemote(f.home, "main", "同じ行", {
    "docs/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_rebase")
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
                old: `# 規約\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 索引を確かめる\n>>>>>>> theirs\n`,
                new: "# 規約\n- 既存\n- 別\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect([after.state, after.appliedCommit]).toEqual(["open", null]);
  expect(itemsOf(row!.id)).toEqual([]);
  expect(f.db.select().from(improvementComments).all()).toEqual([]);
  expect(eventSummary(row!.id)).toEqual([
    { kind: "adopted", path: null, detail: null, count: null, failures: null },
    { kind: "created", path: null, detail: null, count: 1, failures: null },
    { kind: "unadopted", path: null, detail: null, count: null, failures: null },
  ]);
});

it("同じリポジトリの採用した改善案を 1 つのコミット列にまとめて 1 回だけ push する", async () => {
  prepare();
  f.git.commitOnRemote(f.home, "main", "二つ目", { "docs/two.md": "T\n" });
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
  for (const [id, title, path, before, after, createdAt] of [
    ["imp1", "改善1", "docs/rule.md", original, "# 規約\n- 既存\n- 一つ目\n", 1],
    ["imp2", "改善2", "docs/two.md", "T\n", "T2\n", 2],
  ] as const) {
    f.db
      .insert(improvements)
      .values({
        id,
        source: "lessons",
        target: "project",
        projectId: "p",
        repositoryPath: f.home,
        defaultBranch: "main",
        branch: null,
        baseCommit: null,
        headCommit: null,
        title,
        body: "",
        loosensVerification: false,
        justification: null,
        judgments: null,
        state: "open",
        rejectReason: null,
        appliedCommit: null,
        appliedAt: null,
        createdAt,
        updatedAt: 1,
      })
      .run();
    f.db
      .insert(improvementItems)
      .values({
        id: `${id}-item`,
        improvementId: id,
        path,
        before,
        after,
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
  }
  await adoptItem("imp1-item");
  await adoptItem("imp2-item");
  const before = f.git.calls.length;
  await applyItems([{ itemId: "imp1-item" }, { itemId: "imp2-item" }]);
  await f.runner.improvements.idle();
  expect(
    f.git.calls.slice(before).filter((call) => call.method === "improvement.push"),
  ).toHaveLength(1);
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect([run.state, run.appliedCount, run.failures]).toEqual(["done", 2, []]);
  const imp1 = rows().find((row) => row.id === "imp1")!;
  const imp2 = rows().find((row) => row.id === "imp2")!;
  expect([imp1.state, imp2.state]).toEqual(["applied", "applied"]);
  expect(imp1.appliedCommit).not.toBe(imp2.appliedCommit);
  expect(f.git.remoteHeadOf(f.home, "main")).toBe(imp2.appliedCommit);
  const pushed = f.git.commits.get(imp2.appliedCommit!)!;
  expect([pushed.files["docs/rule.md"], pushed.files["docs/two.md"]]).toEqual([
    "# 規約\n- 既存\n- 一つ目\n",
    "T2\n",
  ]);
});

it("列の組み立てで衝突して差分が変わった改善案だけ open に戻し、残りの改善案は反映する", async () => {
  prepare();
  f.git.commitOnRemote(f.home, "main", "同じ行", {
    "docs/rule.md": "# 規約\n- 既存\n- 別\n",
    "docs/two.md": "T\n",
  });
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
  for (const [id, title, path, before, after, createdAt] of [
    ["imp1", "改善1", "docs/rule.md", original, "# 規約\n- 既存\n- 一つ目\n", 1],
    ["imp2", "改善2", "docs/two.md", "T\n", "T2\n", 2],
  ] as const) {
    f.db
      .insert(improvements)
      .values({
        id,
        source: "lessons",
        target: "project",
        projectId: "p",
        repositoryPath: f.home,
        defaultBranch: "main",
        branch: null,
        baseCommit: null,
        headCommit: null,
        title,
        body: "",
        loosensVerification: false,
        justification: null,
        judgments: null,
        state: "open",
        rejectReason: null,
        appliedCommit: null,
        appliedAt: null,
        createdAt,
        updatedAt: 1,
      })
      .run();
    f.db
      .insert(improvementItems)
      .values({
        id: `${id}-item`,
        improvementId: id,
        path,
        before,
        after,
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
  }
  await adoptItem("imp1-item");
  await adoptItem("imp2-item");
  sessions.wrap((params, previous) => {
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
                old: `# 規約\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 一つ目\n>>>>>>> theirs\n`,
                new: "# 規約\n- 既存\n- 衝突を直した\n- 別\n- 一つ目\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await applyItems([{ itemId: "imp1-item" }, { itemId: "imp2-item" }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect([run.state, run.appliedCount, run.failures]).toEqual(["done", 1, []]);
  const imp1 = rows().find((row) => row.id === "imp1")!;
  const imp2 = rows().find((row) => row.id === "imp2")!;
  expect([imp1.state, imp2.state]).toEqual(["open", "applied"]);
  expect(itemsOf("imp1").find((item) => item.id === "imp1-item")!.conflictResolved).toBe(true);
  expect(f.git.remoteHeadOf(f.home, "main")).toBe(imp2.appliedCommit);
});

it("列の組み立てで変更後の内容が提案の内容と同じで差分が空になった改善案は、列に積まずに列の先頭のコミットを applied_commit にして反映済みにする", async () => {
  prepare();
  lesson("L2");
  const tip = f.git.remoteHeadOf(f.home, "main")!;
  for (const [id, title, createdAt] of [
    ["imp1", "改善1", 1],
    ["imp2", "改善2", 2],
  ] as const) {
    f.db
      .insert(improvements)
      .values({
        id,
        source: "lessons",
        target: "project",
        projectId: "p",
        repositoryPath: f.home,
        defaultBranch: "main",
        branch: null,
        baseCommit: null,
        headCommit: null,
        title,
        body: "",
        loosensVerification: false,
        justification: null,
        judgments: null,
        state: "open",
        rejectReason: null,
        appliedCommit: null,
        appliedAt: null,
        createdAt,
        updatedAt: 1,
      })
      .run();
  }
  for (const [id, improvementId, path, before, after] of [
    ["imp1-rule", "imp1", "docs/rule.md", original, "# 規約\n- 既存\n- 一つ目\n"],
    ["imp1-script", "imp1", "scripts/check.sh", null, "#!/bin/sh\necho ok\n"],
    ["imp2-script", "imp2", "scripts/check.sh", null, "#!/bin/sh\necho ok\n"],
  ] as const) {
    f.db
      .insert(improvementItems)
      .values({
        id,
        improvementId,
        path,
        before,
        after,
        replyingSince: null,
        conflictResolved: false,
        error: null,
        session: null,
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
  }
  f.db.insert(improvementLessons).values({ improvementId: "imp2", lessonId: "L2" }).run();
  await adoptItem("imp1-rule");
  await adoptItem("imp2-script");
  await applyItems([{ itemId: "imp1-rule" }, { itemId: "imp2-script" }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect([run.state, run.appliedCount, run.failures]).toEqual(["done", 2, []]);
  const imp1 = rows().find((row) => row.id === "imp1")!;
  const imp2 = rows().find((row) => row.id === "imp2")!;
  expect([imp1.state, imp2.state]).toEqual(["applied", "applied"]);
  expect(imp1.appliedCommit).not.toBe(tip);
  expect(imp2.appliedCommit).toBe(imp1.appliedCommit);
  expect(itemsOf("imp2")).toEqual([]);
  const now = f.runner.runtime.options.clock.now();
  expect([lessonRow("L2").appliedAt, lessonRow("L2").strength]).toEqual([now, "check"]);
  expect(eventSummary("imp2")).toEqual([
    { kind: "adopted", path: null, detail: null, count: null, failures: null },
    { kind: "apply_started", path: null, detail: null, count: 1, failures: null },
    { kind: "apply_succeeded", path: null, detail: null, count: 1, failures: null },
  ]);
});

it("push を拒まれ続けて既定ブランチの先頭が 3 回とも動いたときは、列を捨てて作り直すのを 3 回で止めて失敗にする", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  await adoptItem(itemsOf(row!.id)[0]!.id);
  let moved = 0;
  f.git.before("improvement.push", () => {
    moved++;
    f.git.commitOnRemote(f.home, "main", `動いた ${moved}`, { [`extra${moved}.md`]: `${moved}\n` });
  });
  f.git.failUntilCleared("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: itemsOf(row!.id)[0]!.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect([run.state, rows()[0]!.state, run.failures.map((failure) => failure.reason)]).toEqual([
    "failed",
    "adopted",
    ["既定ブランチが動き続けたので、反映できませんでした。もう一度反映してください"],
  ]);
  expect(f.git.calls.filter((call) => call.method === "improvement.push")).toHaveLength(3);
});

it("反映の回で 1 つの改善案を反映して既定ブランチが進んだときも、同じリポジトリの残りの未反映の改善案を載せ替える", async () => {
  prepare();
  f.git.commitOnRemote(f.home, "main", "二つ目", { "docs/two.md": "T\n" });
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
  for (const [id, title, path, before, after, createdAt] of [
    ["imp1", "改善1", "docs/rule.md", original, "# 規約\n- 既存\n- 一つ目\n", 1],
    ["imp2", "改善2", "docs/two.md", "T\n", "T2\n", 2],
  ] as const) {
    f.db
      .insert(improvements)
      .values({
        id,
        source: "lessons",
        target: "project",
        projectId: "p",
        repositoryPath: f.home,
        defaultBranch: "main",
        branch: null,
        baseCommit: null,
        headCommit: null,
        title,
        body: "",
        loosensVerification: false,
        justification: null,
        judgments: null,
        state: "open",
        rejectReason: null,
        appliedCommit: null,
        appliedAt: null,
        createdAt,
        updatedAt: 1,
      })
      .run();
    f.db
      .insert(improvementItems)
      .values({
        id: `${id}-item`,
        improvementId: id,
        path,
        before,
        after,
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
  }
  await adoptItem("imp1-item");
  await applyItems([{ itemId: "imp1-item" }]);
  await f.runner.improvements.idle();
  const imp1 = rows().find((row) => row.id === "imp1")!;
  const imp2 = rows().find((row) => row.id === "imp2")!;
  expect(imp1.state).toBe("applied");
  expect(imp2.state).toBe("open");
  expect(f.git.remoteHeadOf(f.home, "main")).toBe(imp1.appliedCommit);
  expect(itemsOf(imp2.id).map((item) => [item.before, item.after, item.conflictResolved])).toEqual([
    ["T\n", "T2\n", false],
  ]);
  expect(f.git.branches(f.home)).toEqual(["main"]);
});

it("載せ替えの手順を行っているあいだ、その改善案の採用・却下・コメント・反映を 409 で断る", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  f.git.commitOnRemote(f.home, "main", "同じ行", {
    "docs/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  const release = deferred();
  let entered = false;
  sessions.wrap(async (params, previous) => {
    if (params.purpose === "improvement_rebase") {
      entered = true;
      await release.promise;
      return err({ kind: "execution", message: "失敗" });
    }
    return previous(params);
  });
  const checking = f.runner.improvements.rebase.checkTips();
  await vi.waitFor(() => expect(entered).toBe(true), { interval: 1 });
  const rebasing = {
    error: {
      code: "conflict",
      message: "改善案を最新の内容に合わせています。終わるまで待ってください",
    },
  };
  expect(await adoptItem(item.id)).toEqual({ status: 409, body: rebasing });
  expect(await rejectItem(item.id, "いらない")).toEqual({ status: 409, body: rebasing });
  expect(await respond(`/improvement-items/${item.id}/comments`, { body: "質問" })).toEqual({
    status: 409,
    body: rebasing,
  });
  expect(await applyItems([{ itemId: item.id }])).toEqual({ status: 409, body: rebasing });
  release.resolve();
  await checking;
  await f.runner.improvements.idle();
  expect(rows()[0]!.state).toBe("open");
});

it("画面が返す diffHash は、内容が ++ / -- で始まる行を含む差分でも、そのまま反映の要求に使える", async () => {
  f.git.init(f.home, {
    files: { "docs/rule.md": original, "notes.sql": "-- old comment\nkeep\n" },
  });
  f.git.addRemote(f.home);
  setImprovementState();
  lesson();
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_edits")
      return ok(
        completion(
          JSON.stringify({
            title: "SQL の注記を直す",
            body: "本文",
            commitType: "docs",
            changeType: "behavioral",
            loosensVerification: false,
            justification: null,
            edits: [
              {
                path: "notes.sql",
                op: "replace",
                old: "-- old comment\n",
                new: "++ new line\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  const reader = createImprovementReader(() => f.opened);
  const listed = await reader.list();
  const found = listed.find((entry) => entry.id === row!.id)!;
  expect(
    await respond("/improvements/apply", {
      improvements: [{ improvementId: row!.id, diffHash: found.diffHash }],
    }),
  ).toEqual({
    status: 202,
    body: { runId: expect.any(String), state: "applying" },
  });
  await f.runner.improvements.idle();
  expect(rows()[0]!.state).toBe("applied");
});

it("載せ替えで差分が変わらなければ diffHash は変わらず、画面が持つ diffHash のまま反映できる", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  const ref = await improvementRef(item.id);
  f.git.commitOnRemote(f.home, "main", "別の変更", { "other.md": "別\n" });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  expect(await respond("/improvements/apply", { improvements: [ref] })).toEqual({
    status: 202,
    body: { runId: expect.any(String), state: "applying" },
  });
  await f.runner.improvements.idle();
  expect(rows()[0]!.state).toBe("applied");
});

it("載せ替えで差分から消えたファイルの変更の単位は一覧から消す", async () => {
  const { row, items } = await twoFileImprovement();
  expect(items.map((item) => item.path)).toEqual(["docs/notes.md", "docs/rule.md"]);
  f.git.commitOnRemote(f.home, "main", "同じ変更", { "docs/notes.md": "手順\n" });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  expect(itemsOf(row.id).map((item) => item.path)).toEqual(["docs/rule.md"]);
});

it("反映の当て直しで差分から消えたファイルの変更の単位は一覧から消し、変更後の内容が同じならそのまま反映する", async () => {
  const { row, items } = await twoFileImprovement();
  await adoptItem(items[0]!.id);
  f.git.commitOnRemote(f.home, "main", "同じ変更", { "docs/notes.md": "手順\n" });
  await applyItems([{ itemId: items[0]!.id }]);
  await f.runner.improvements.idle();
  expect([rows()[0]!.state, itemsOf(row.id).map((item) => item.path)]).toEqual([
    "applied",
    ["docs/rule.md"],
  ]);
});

it("基準を直す案の反映で当て直した結果差分が変わったときは失敗にせず open に戻して次の改善案の反映へ進む", async () => {
  const appRepo = appRepository();
  f.git.init(appRepo, {
    files: {
      "docs/improvement-criteria.md": "# 基準\n- 既存\n",
      "docs/rule.md": "# 規約\n- 既存\n",
    },
  });
  f.git.addRemote(appRepo);
  f.git.commitOnRemote(appRepo, "main", "同じ行", {
    "docs/improvement-criteria.md": "# 基準\n- 既存\n- 別\n",
  });
  setImprovementState();
  f.db
    .insert(improvements)
    .values([
      {
        id: "crit",
        source: "criteria",
        target: "app",
        projectId: null,
        repositoryPath: appRepo,
        defaultBranch: "main",
        title: "基準を直す",
        body: "本文",
        loosensVerification: false,
        justification: null,
        judgments: [],
        state: "open",
        rejectReason: null,
        appliedCommit: null,
        appliedAt: null,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "app",
        source: "lessons",
        target: "app",
        projectId: null,
        repositoryPath: appRepo,
        defaultBranch: "main",
        title: "アプリを直す",
        body: "本文",
        loosensVerification: false,
        justification: null,
        judgments: null,
        state: "open",
        rejectReason: null,
        appliedCommit: null,
        appliedAt: null,
        createdAt: 2,
        updatedAt: 1,
      },
    ])
    .run();
  f.db
    .insert(improvementItems)
    .values([
      {
        id: "crit-item",
        improvementId: "crit",
        path: "docs/improvement-criteria.md",
        before: "# 基準\n- 既存\n",
        after: "# 基準\n- 既存\n- 直した\n",
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "app-item",
        improvementId: "app",
        path: "docs/rule.md",
        before: "# 規約\n- 既存\n",
        after: "# 規約\n- 既存\n- 索引を確かめる\n",
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    .run();
  await adoptItem("crit-item");
  await adoptItem("app-item");
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_reapply_edits")
      return ok(
        completion(
          JSON.stringify({
            comment: "衝突した箇所を直した",
            loosensVerification: false,
            justification: null,
            edits: [
              {
                path: "docs/improvement-criteria.md",
                op: "replace",
                old: `# 基準\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 直した\n>>>>>>> theirs\n`,
                new: "# 基準\n- 既存\n- 衝突を直した\n- 別\n- 直した\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  await applyItems([{ itemId: "crit-item" }, { itemId: "app-item" }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect([run.state, run.failures, run.appliedCount]).toEqual(["done", [], 1]);
  const crit = rows().find((row) => row.id === "crit")!;
  const app = rows().find((row) => row.id === "app")!;
  expect([crit.state, crit.appliedCommit]).toEqual(["open", null]);
  const critItem = itemsOf("crit").find((item) => item.id === "crit-item")!;
  expect([critItem.before, critItem.after, critItem.conflictResolved]).toEqual([
    "# 基準\n- 既存\n- 別\n",
    "# 基準\n- 既存\n- 衝突を直した\n- 別\n- 直した\n",
    true,
  ]);
  expect(app.state).toBe("applied");
  expect(f.git.remoteHeadOf(appRepo, "main")).toBe(app.appliedCommit);
  expect(f.git.commits.get(app.appliedCommit!)!.files["docs/rule.md"]).toBe(
    "# 規約\n- 既存\n- 索引を確かめる\n",
  );
});

it("基準を直す案の反映で変更後の内容が提案の内容と同じで差分が空になったときは、確認した時点の tip を applied_commit にして反映済みにする", async () => {
  const appRepo = appRepository();
  f.git.init(appRepo, {
    files: {
      "docs/improvement-criteria.md": "# 基準\n- 既存\n",
      "docs/rule.md": original,
    },
  });
  f.git.addRemote(appRepo);
  const tip = f.git.commitOnRemote(appRepo, "main", "同じ変更", {
    "docs/improvement-criteria.md": "# 基準\n- 既存\n- 直した\n",
  });
  setImprovementState();
  f.db
    .insert(improvements)
    .values({
      id: "crit",
      source: "criteria",
      target: "app",
      projectId: null,
      repositoryPath: appRepo,
      defaultBranch: "main",
      branch: null,
      baseCommit: null,
      headCommit: null,
      title: "基準を直す",
      body: "本文",
      loosensVerification: false,
      justification: null,
      judgments: [],
      state: "open",
      rejectReason: null,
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
      before: "# 基準\n- 既存\n",
      after: "# 基準\n- 既存\n- 直した\n",
      replyingSince: null,
      conflictResolved: false,
      error: null,
      session: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  await adoptItem("crit-item");
  await applyItems([{ itemId: "crit-item" }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect([run.state, run.appliedCount, run.failures]).toEqual(["done", 1, []]);
  const crit = rows().find((row) => row.id === "crit")!;
  const now = f.runner.runtime.options.clock.now();
  expect([crit.state, crit.appliedCommit, crit.appliedAt]).toEqual(["applied", tip, now]);
  expect(itemsOf("crit")).toEqual([]);
  expect(eventSummary("crit")).toEqual([
    { kind: "adopted", path: null, detail: null, count: null, failures: null },
    { kind: "apply_started", path: null, detail: null, count: 1, failures: null },
    { kind: "apply_succeeded", path: null, detail: null, count: 1, failures: null },
  ]);
});

it("載せ替えの AI のセッションの応答が 10 分を過ぎたら止めて失敗にし、状態を変えず次の機会にやり直す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  f.git.commitOnRemote(f.home, "main", "同じ行", {
    "docs/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  let abortedAt: number | undefined;
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_rebase")
      return new Promise<SessionMockReply>((resolve) => {
        params.signal.addEventListener(
          "abort",
          () => {
            abortedAt = f.runner.runtime.options.clock.now();
            resolve(err({ kind: "execution", message: "aborted" }));
          },
          { once: true },
        );
      });
    return previous(params);
  });
  const startedAt = f.runner.runtime.options.clock.now();
  const checking = f.runner.improvements.rebase.checkTips();
  await vi.waitFor(
    () => expect(sessions.calls.some((call) => call.purpose === "improvement_rebase")).toBe(true),
    { interval: 1 },
  );
  const expiresAt = startedAt + 10 * 60 * 1000;
  await f.advanceTo(expiresAt - 1);
  await new Promise((resolve) => setImmediate(resolve));
  expect(abortedAt).toBeUndefined();
  await f.advanceTo(expiresAt);
  await checking;
  await f.runner.improvements.idle();
  expect(abortedAt).toBe(expiresAt);
  expect([rows()[0]!.state, rows()[0]!.baseCommit]).toEqual(["open", row!.baseCommit]);
});

it("採用した改善案が複数のリポジトリにまたがるときは、リポジトリごとに 1 つのコミット列にして反映する", async () => {
  prepare();
  const other = join(f.home, "other");
  f.git.init(other, { files: { "docs/rule.md": original } });
  f.git.addRemote(other);
  f.db
    .insert(projects)
    .values({ workspaceId: "w", id: "q", name: "別の確認", path: other, defaultBranch: "main" })
    .run();
  setImprovementState();
  f.db
    .insert(improvements)
    .values([
      {
        id: "imp1",
        source: "lessons",
        target: "project",
        projectId: "p",
        repositoryPath: f.home,
        defaultBranch: "main",
        title: "改善1",
        body: "",
        loosensVerification: false,
        justification: null,
        judgments: null,
        state: "open",
        rejectReason: null,
        appliedCommit: null,
        appliedAt: null,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "imp2",
        source: "lessons",
        target: "project",
        projectId: "q",
        repositoryPath: other,
        defaultBranch: "main",
        title: "改善2",
        body: "",
        loosensVerification: false,
        justification: null,
        judgments: null,
        state: "open",
        rejectReason: null,
        appliedCommit: null,
        appliedAt: null,
        createdAt: 2,
        updatedAt: 1,
      },
    ])
    .run();
  f.db
    .insert(improvementItems)
    .values([
      {
        id: "imp1-item",
        improvementId: "imp1",
        path: "docs/rule.md",
        before: original,
        after: "# 規約\n- 既存\n- 一つ目\n",
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: "imp2-item",
        improvementId: "imp2",
        path: "docs/rule.md",
        before: original,
        after: "# 規約\n- 既存\n- 二つ目\n",
        replyingSince: null,
        conflictResolved: false,
        error: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ])
    .run();
  await adoptItem("imp1-item");
  await adoptItem("imp2-item");
  const before = f.git.calls.length;
  await applyItems([{ itemId: "imp1-item" }, { itemId: "imp2-item" }]);
  await f.runner.improvements.idle();
  expect(
    f.git.calls.slice(before).filter((call) => call.method === "improvement.push"),
  ).toHaveLength(2);
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect([run.state, run.appliedCount]).toEqual(["done", 2]);
  expect([
    rows().find((row) => row.id === "imp1")!.state,
    rows().find((row) => row.id === "imp2")!.state,
  ]).toEqual(["applied", "applied"]);
  expect(f.git.commits.get(f.git.remoteHeadOf(f.home, "main")!)!.files["docs/rule.md"]).toBe(
    "# 規約\n- 既存\n- 一つ目\n",
  );
  expect(f.git.commits.get(f.git.remoteHeadOf(other, "main")!)!.files["docs/rule.md"]).toBe(
    "# 規約\n- 既存\n- 二つ目\n",
  );
});

function insertImprovementRow(input: {
  id: string;
  source?: "lessons" | "criteria";
  target?: "project" | "harness" | "personal" | "app";
  projectId?: string | null;
  repositoryPath: string;
  defaultBranch?: string;
  state?: "open" | "adopted" | "applying" | "applied" | "rejected";
  appliedCommit?: string | null;
  createdAt?: number;
  path?: string;
  lessonId?: string;
  before?: string | null;
  after?: string | null;
}) {
  const target = input.target ?? "project";
  f.db
    .insert(improvements)
    .values({
      id: input.id,
      source: input.source ?? "lessons",
      target,
      projectId: target === "project" ? (input.projectId ?? "p") : null,
      repositoryPath: input.repositoryPath,
      defaultBranch: input.defaultBranch ?? "main",
      branch: null,
      baseCommit: null,
      headCommit: null,
      title: `改善案 ${input.id}`,
      body: "本文",
      loosensVerification: false,
      justification: null,
      judgments: input.source === "criteria" ? [] : null,
      state: input.state ?? "open",
      rejectReason: null,
      appliedCommit: input.appliedCommit ?? null,
      appliedAt: null,
      createdAt: input.createdAt ?? 1,
      updatedAt: 1,
    })
    .run();
  f.db
    .insert(improvementItems)
    .values({
      id: `${input.id}-item`,
      improvementId: input.id,
      path: input.path ?? "docs/rule.md",
      before: input.before === undefined ? original : input.before,
      after: input.after === undefined ? "# 規約\n- 既存\n- 索引を確かめる\n" : input.after,
      replyingSince: null,
      conflictResolved: false,
      error: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  if (input.lessonId)
    f.db
      .insert(improvementLessons)
      .values({ improvementId: input.id, lessonId: input.lessonId })
      .run();
  return { itemId: `${input.id}-item` };
}

function landRow(row: { id: string; title: string }, repositoryPath = f.home, branch = "main") {
  const base = f.git.remoteHeadOf(repositoryPath, branch)!;
  const files: Record<string, string | null> = {};
  for (const item of itemsOf(row.id)) files[item.path] = item.after;
  const commit = f.git.commitObject(base, commitRuleMessage(row.title), files);
  f.git.pushCommit(repositoryPath, branch, commit);
  return commit;
}

it("起動時の後始末で、既定ブランチに変更がすでに入っている open の改善案は当て直さずに反映済みにし、未反映の一覧から消し、教訓も反映済みにする", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const landed = landRow(row!);
  f.db
    .update(improvements)
    .set({ appliedCommit: landed })
    .where(eq(improvements.id, row!.id))
    .run();
  const before = f.git.calls.length;
  await f.runner.improvements.recover();
  const after = rows()[0]!;
  const now = f.runner.runtime.options.clock.now();
  expect([after.state, after.appliedCommit, after.appliedAt]).toEqual(["applied", landed, now]);
  expect([lessonRow().appliedAt, lessonRow().strength]).toEqual([now, "text"]);
  expect(eventSummary(row!.id)).toEqual([
    { kind: "apply_succeeded", path: null, detail: null, count: 1, failures: null },
    { kind: "created", path: null, detail: null, count: 1, failures: null },
  ]);
  expect(rows().filter((entry) => ["open", "adopted", "applying"].includes(entry.state))).toEqual(
    [],
  );
  expect(f.git.calls.slice(before).filter((call) => call.method === "improvement.push")).toEqual(
    [],
  );
  expect(
    f.git.calls.slice(before).filter((call) => call.method === "improvement.fetchTip"),
  ).toHaveLength(1);
});

it("起動時の後始末で、既定ブランチに変更がすでに入っている applying の改善案と入っていない改善案があるとき、反映済みにした件数を applied_count に書き、失敗の回にする", async () => {
  prepare();
  lesson("L1");
  lesson("L2");
  const base = f.git.remoteHeadOf(f.home, "main")!;
  const head1 = f.git.commitObject(base, "改善1", { "docs/one.md": "1\n" });
  const head2 = f.git.commitObject(base, "改善2", { "docs/two.md": "2\n" });
  const first = insertImprovementRow({
    id: "imp1",
    repositoryPath: f.home,
    state: "applying",
    appliedCommit: head1,
    path: "docs/one.md",
    lessonId: "L1",
    createdAt: 1,
  });
  const second = insertImprovementRow({
    id: "imp2",
    repositoryPath: f.home,
    state: "applying",
    appliedCommit: head2,
    path: "docs/two.md",
    lessonId: "L2",
    createdAt: 2,
  });
  f.db
    .insert(improvementApplyRuns)
    .values({
      id: "run-mixed",
      threadId: null,
      state: "applying",
      itemIds: [first.itemId, second.itemId],
      failures: [],
      appliedCount: 0,
      createdAt: 1,
      finishedAt: null,
    })
    .run();
  f.git.pushCommit(f.home, "main", head1);
  const before = f.git.calls.length;
  await f.runner.improvements.recover();
  const run = f.db
    .select()
    .from(improvementApplyRuns)
    .all()
    .find((entry) => entry.id === "run-mixed")!;
  expect([run.state, run.appliedCount, run.failures.map((failure) => failure.reason)]).toEqual([
    "failed",
    1,
    ["反映の途中でランナーが止まりました。もう一度反映してください"],
  ]);
  expect(rows().map((row) => [row.id, row.state, row.appliedCommit])).toEqual([
    ["imp1", "applied", head1],
    ["imp2", "adopted", head2],
  ]);
  expect([lessonRow("L1").appliedAt, lessonRow("L2").appliedAt]).toEqual([
    f.runner.runtime.options.clock.now(),
    null,
  ]);
  expect(
    improvementEventsList()
      .filter((event) => event.kind === "apply_failed")
      .map((event) => [event.improvementId, event.failures?.map((failure) => failure.reason)]),
  ).toEqual([["imp2", ["反映の途中でランナーが止まりました。もう一度反映してください"]]]);
  expect(
    f.git.calls.slice(before).filter((call) => call.method === "improvement.fetchTip"),
  ).toHaveLength(1);
});

it("起動時の後始末で open の改善案の確認に失敗したときは状態を変えずにログに残し、次の起動でやり直す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const landed = landRow(row!);
  f.db
    .update(improvements)
    .set({ appliedCommit: landed })
    .where(eq(improvements.id, row!.id))
    .run();
  f.git.failNext("improvement.fetchTip", "fatal: fetch failed");
  await f.runner.improvements.recover();
  expect(rows()[0]!.state).toBe("open");
  expect(f.logs.join("\n")).toContain(
    `改善案 ${row!.id} の変更が既定ブランチに入っているかを確かめられませんでした。`,
  );
  await f.runner.improvements.recover();
  expect([rows()[0]!.state, rows()[0]!.appliedCommit]).toEqual(["applied", landed]);
});

it("起動時の後始末で applying の改善案の確認に失敗したときは、その改善案の失敗として理由を残す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  const base = f.git.remoteHeadOf(f.home, "main")!;
  const commit = f.git.commitObject(base, commitRuleMessage(row!.title), {
    "docs/rule.md": "# 規約\n- 既存\n- 索引を確かめる\n",
  });
  f.db
    .update(improvements)
    .set({ state: "applying", appliedCommit: commit })
    .where(eq(improvements.id, row!.id))
    .run();
  f.db
    .insert(improvementApplyRuns)
    .values({
      id: "run-check-failed",
      threadId: null,
      state: "applying",
      itemIds: [item.id],
      failures: [],
      appliedCount: 0,
      createdAt: 1,
      finishedAt: null,
    })
    .run();
  f.git.failNext("improvement.fetchTip", "fatal: fetch failed");
  await f.runner.improvements.recover();
  const run = f.db
    .select()
    .from(improvementApplyRuns)
    .all()
    .find((entry) => entry.id === "run-check-failed")!;
  const reason =
    "既定ブランチに変更が入っているかを確かめられませんでした: fatal: fetch failed。時間をおいて、もう一度反映してください";
  expect([
    rows()[0]!.state,
    run.state,
    run.appliedCount,
    run.failures.map((failure) => failure.reason),
  ]).toEqual(["adopted", "failed", 0, [reason]]);
});

it("起動時の後始末で、基準を直す案の merge 済みの PR の headRefOid が applied_commit と同じなら反映済みにし、origin のブランチも消す", async () => {
  const appRepo = appRepository();
  f.git.addRemote(appRepo);
  const seeded = seedCriteriaImprovement("crit-landed");
  const base = f.git.remoteHeadOf(appRepo, "main")!;
  const head = f.git.commitObject(base, commitRuleMessage("基準を直す"), {
    "docs/improvement-criteria.md": "# 基準\n- 直した\n",
  });
  f.git.branch(appRepo, seeded.branch, head);
  f.git.pushCommit(appRepo, seeded.branch, head);
  f.db
    .update(improvements)
    .set({ appliedCommit: head })
    .where(eq(improvements.id, "crit-landed"))
    .run();
  const merged = vi.fn(async () => ok({ mergeCommit: "merge-sha", headRefOid: head }));
  github.impl = { ...defaultGithub().impl, mergedPullRequest: merged };
  await f.runner.improvements.recover();
  const after = rows().find((row) => row.id === "crit-landed")!;
  expect([after.state, after.appliedCommit]).toEqual(["applied", "merge-sha"]);
  expect(f.git.branchHead(appRepo, seeded.branch)).toBeNull();
  expect(f.git.remoteBranches(appRepo).includes(seeded.branch)).toBe(false);
  expect(merged).toHaveBeenCalledWith(appRepo, seeded.branch);
  expect(
    improvementEventsList()
      .filter((event) => event.improvementId === "crit-landed" && event.kind === "apply_succeeded")
      .map((event) => event.count),
  ).toEqual([1]);
});

it("載せ替えで、既定ブランチに変更がすでに入っている改善案は当て直さずに反映済みにし、未反映の一覧から消し、教訓も反映済みにする", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const landed = landRow(row!);
  f.db
    .update(improvements)
    .set({ appliedCommit: landed })
    .where(eq(improvements.id, row!.id))
    .run();
  const before = f.git.calls.length;
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  const after = rows()[0]!;
  expect([after.state, after.appliedCommit]).toEqual(["applied", landed]);
  expect(lessonRow().appliedAt).not.toBeNull();
  expect(sessions.calls.filter((call) => call.purpose === "improvement_rebase")).toEqual([]);
  expect(f.git.calls.slice(before).filter((call) => call.method === "improvement.push")).toEqual(
    [],
  );
});

it("載せ替えで、既定ブランチに変更がすでに入ってから後の変更が積まれていても、反映済みにする", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const landed = landRow(row!);
  f.db
    .update(improvements)
    .set({ appliedCommit: landed })
    .where(eq(improvements.id, row!.id))
    .run();
  f.git.commitOnRemote(f.home, "main", "あとの変更", { "other.md": "後\n" });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  expect([rows()[0]!.state, rows()[0]!.appliedCommit]).toEqual(["applied", landed]);
});

it("載せ替えで確認に失敗したときは状態を変えずにログに残し、次の機会にやり直す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const base = f.git.remoteHeadOf(f.home, "main")!;
  const landed = f.git.commitObject(base, commitRuleMessage(row!.title), {
    "docs/rule.md": "# 規約\n- 既存\n- 索引を確かめる\n",
  });
  f.db
    .update(improvements)
    .set({ appliedCommit: landed })
    .where(eq(improvements.id, row!.id))
    .run();
  f.git.pushCommit(f.home, "main", landed);
  f.git.failNext("improvement.isAncestor", "fatal: bad revision");
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  expect([rows()[0]!.state, rows()[0]!.appliedCommit]).toEqual(["open", landed]);
  expect(f.logs.join("\n")).toContain(
    `改善案 ${row!.id} の変更が既定ブランチに入っているかを確かめられませんでした。`,
  );
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  expect([rows()[0]!.state, rows()[0]!.appliedCommit]).toEqual(["applied", landed]);
});

it("載せ替えで、基準を直す案の merge 済みの PR の headRefOid が applied_commit と同じなら反映済みにする", async () => {
  const appRepo = appRepository();
  f.git.addRemote(appRepo);
  const seeded = seedCriteriaImprovement("crit-rebase-landed");
  const base = f.git.remoteHeadOf(appRepo, "main")!;
  const head = f.git.commitObject(base, commitRuleMessage("基準を直す"), {
    "docs/improvement-criteria.md": "# 基準\n- 直した\n",
  });
  f.git.branch(appRepo, seeded.branch, head);
  f.db
    .update(improvements)
    .set({ appliedCommit: head })
    .where(eq(improvements.id, "crit-rebase-landed"))
    .run();
  const merged = vi.fn(async () => ok({ mergeCommit: "merge-sha", headRefOid: head }));
  github.impl = { ...defaultGithub().impl, mergedPullRequest: merged };
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  const after = rows().find((row) => row.id === "crit-rebase-landed")!;
  expect([after.state, after.appliedCommit]).toEqual(["applied", "merge-sha"]);
  expect(f.git.branchHead(appRepo, seeded.branch)).toBeNull();
  expect(merged).toHaveBeenCalledWith(appRepo, seeded.branch);
});

it("載せ替えで基準を直す案の merge 済みの PR を確かめられないときは、状態を変えずにログに残す", async () => {
  const appRepo = appRepository();
  f.git.addRemote(appRepo);
  seedCriteriaImprovement("crit-rebase-failed");
  const base = f.git.remoteHeadOf(appRepo, "main")!;
  const head = f.git.commitObject(base, commitRuleMessage("基準を直す"), {
    "docs/improvement-criteria.md": "# 基準\n- 直した\n",
  });
  f.db
    .update(improvements)
    .set({ appliedCommit: head })
    .where(eq(improvements.id, "crit-rebase-failed"))
    .run();
  github.impl = {
    ...defaultGithub().impl,
    mergedPullRequest: vi.fn(async () => err({ message: "gh: 500" })),
  };
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  expect(rows().find((row) => row.id === "crit-rebase-failed")!.state).toBe("open");
  expect(f.logs.join("\n")).toContain("gh: 500");
});

it("反映の当て直しで、既定ブランチに変更がすでに入っている改善案は当て直さずに反映済みにし、applied_count に数える", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  const landed = landRow(row!);
  f.db
    .update(improvements)
    .set({ appliedCommit: landed })
    .where(eq(improvements.id, row!.id))
    .run();
  const before = f.git.calls.length;
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  const after = rows()[0]!;
  expect([run.state, run.appliedCount, after.state, after.appliedCommit]).toEqual([
    "done",
    1,
    "applied",
    landed,
  ]);
  expect(lessonRow().appliedAt).not.toBeNull();
  expect(f.git.calls.slice(before).filter((call) => call.method === "improvement.push")).toEqual(
    [],
  );
  expect(sessions.calls.filter((call) => call.purpose === "improvement_reapply_edits")).toEqual([]);
  expect(
    f.git.calls.slice(before).filter((call) => call.method === "improvement.fetchTip"),
  ).toHaveLength(1);
});

it("反映の当て直しで既定ブランチに入っていたコミットから教訓の強さを決める", async () => {
  const harness = f.appRepository;
  f.git.init(harness, {
    files: {
      "docs/improvement-criteria.md": defaultCriteria,
      "harness/agents/review-impl.md": "# 観点\n- 残す\n",
    },
  });
  f.git.addRemote(harness);
  setImprovementState();
  const base = f.git.remoteHeadOf(harness, "main")!;
  const head = f.git.commitObject(base, "観点を直す", {
    "harness/agents/review-impl.md": "# 観点\n- 残す\n- 足す\n",
  });
  lesson("H", "harness");
  const seeded = insertImprovementRow({
    id: "h",
    target: "harness",
    repositoryPath: harness,
    state: "adopted",
    appliedCommit: head,
    path: "harness/agents/review-impl.md",
    lessonId: "H",
    before: "# 観点\n- 残す\n",
    after: "# 観点\n- 残す\n- 足す\n",
  });
  f.git.pushCommit(harness, "main", head);
  await applyItems([{ itemId: seeded.itemId }]);
  await f.runner.improvements.idle();
  expect([rows()[0]!.state, rows()[0]!.appliedCommit, lessonRow("H").strength]).toEqual([
    "applied",
    head,
    "review",
  ]);
});

it("反映の当て直しで確認に失敗したときは、その改善案を採用済みに戻して失敗の一覧に理由を残す", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  const base = f.git.remoteHeadOf(f.home, "main")!;
  const commit = f.git.commitObject(base, commitRuleMessage(row!.title), {
    "docs/rule.md": "# 規約\n- 既存\n- 索引を確かめる\n",
  });
  f.db
    .update(improvements)
    .set({ appliedCommit: commit })
    .where(eq(improvements.id, row!.id))
    .run();
  f.git.failNext("improvement.isAncestor", "fatal: bad revision");
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  const reason =
    "既定ブランチに変更が入っているかを確かめられませんでした: fatal: bad revision。時間をおいて、もう一度反映してください";
  expect([
    run.state,
    run.appliedCount,
    rows()[0]!.state,
    run.failures.map((failure) => failure.reason),
  ]).toEqual(["failed", 0, "adopted", [reason]]);
  expect(
    improvementEventsList()
      .filter((event) => event.kind === "apply_failed")
      .map((event) => event.failures?.map((failure) => failure.reason)),
  ).toEqual([[reason]]);
});

it("基準を直す案の反映で、merge 済みの PR の headRefOid が applied_commit と同じなら当て直さずに反映済みにし、origin のブランチも消す", async () => {
  const appRepo = appRepository();
  f.git.addRemote(appRepo);
  const seeded = seedCriteriaImprovement("crit-apply-landed");
  const base = f.git.remoteHeadOf(appRepo, "main")!;
  const head = f.git.commitObject(base, commitRuleMessage("基準を直す"), {
    "docs/improvement-criteria.md": "# 基準\n- 直した\n",
  });
  f.git.branch(appRepo, seeded.branch, head);
  f.git.pushCommit(appRepo, seeded.branch, head);
  f.db
    .update(improvements)
    .set({ appliedCommit: head })
    .where(eq(improvements.id, "crit-apply-landed"))
    .run();
  const merged = vi.fn(async () => ok({ mergeCommit: "merge-sha", headRefOid: head }));
  github.impl = { ...defaultGithub().impl, mergedPullRequest: merged };
  await adoptItem(seeded.itemId);
  const before = f.git.calls.length;
  await applyItems([{ itemId: seeded.itemId }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  const after = rows().find((row) => row.id === "crit-apply-landed")!;
  expect([run.state, run.appliedCount, after.state, after.appliedCommit]).toEqual([
    "done",
    1,
    "applied",
    "merge-sha",
  ]);
  expect(f.git.branchHead(appRepo, seeded.branch)).toBeNull();
  expect(f.git.remoteBranches(appRepo).includes(seeded.branch)).toBe(false);
  expect(
    f.git.calls.slice(before).filter((call) => call.method === "improvement.pushBranch"),
  ).toEqual([]);
  expect(merged).toHaveBeenCalledWith(appRepo, seeded.branch);
});

it("基準を直す案の反映で、merge 済みの PR の headRefOid が applied_commit と違うときは反映済みにせず、通常どおり反映する", async () => {
  const appRepo = appRepository();
  f.git.addRemote(appRepo);
  const seeded = seedCriteriaImprovement("crit-apply-mismatch");
  f.db
    .update(improvements)
    .set({ appliedCommit: "different-head" })
    .where(eq(improvements.id, "crit-apply-mismatch"))
    .run();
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
        mergeCommit: merged ? "new-merge" : null,
      }),
    ),
    mergePullRequest: vi.fn(async () => {
      merged = true;
      const head = pushedHead();
      if (head) f.git.pushCommit(appRepo, "main", head);
      return ok(undefined);
    }),
    mergedPullRequest: vi.fn(async () => ok({ mergeCommit: "old-merge", headRefOid: "old-head" })),
  };
  await adoptItem(seeded.itemId);
  const before = f.git.calls.length;
  await applyItems([{ itemId: seeded.itemId }]);
  await f.runner.improvements.idle();
  const after = rows().find((row) => row.id === "crit-apply-mismatch")!;
  expect([after.state, after.appliedCommit]).toEqual(["applied", "new-merge"]);
  expect(
    f.git.calls.slice(before).filter((call) => call.method === "improvement.pushBranch"),
  ).toHaveLength(1);
});

it("基準を直す案の反映で merge 済みの PR を確かめられないときは、その改善案を採用済みに戻して失敗の一覧に理由を残す", async () => {
  const appRepo = appRepository();
  f.git.addRemote(appRepo);
  const seeded = seedCriteriaImprovement("crit-apply-failed");
  const base = f.git.remoteHeadOf(appRepo, "main")!;
  const head = f.git.commitObject(base, commitRuleMessage("基準を直す"), {
    "docs/improvement-criteria.md": "# 基準\n- 直した\n",
  });
  f.db
    .update(improvements)
    .set({ appliedCommit: head })
    .where(eq(improvements.id, "crit-apply-failed"))
    .run();
  github.impl = {
    ...defaultGithub().impl,
    mergedPullRequest: vi.fn(async () => err({ message: "gh: 500" })),
  };
  await adoptItem(seeded.itemId);
  await applyItems([{ itemId: seeded.itemId }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  const reason =
    "既定ブランチに変更が入っているかを確かめられませんでした: gh: 500。時間をおいて、もう一度反映してください";
  expect([
    run.state,
    run.appliedCount,
    rows().find((row) => row.id === "crit-apply-failed")!.state,
    run.failures.map((failure) => failure.reason),
  ]).toEqual(["failed", 0, "adopted", [reason]]);
});

it("差分が変わった改善案は、前に反映したときのコミットが既定ブランチに入っていても反映済みにせず未反映のままにする", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  const landed = landRow(row!);
  f.db
    .update(improvements)
    .set({ appliedCommit: landed })
    .where(eq(improvements.id, row!.id))
    .run();
  sessions.set((params) => {
    if (params.purpose === "improvement_comment_reply")
      return ok(
        completion(
          JSON.stringify({
            reply: "直しました",
            edits: [
              {
                path: "docs/rule.md",
                op: "replace",
                old: "# 規約\n- 既存\n- 索引を確かめる\n",
                new: "# 規約\n- 既存\n- 索引を確かめる\n- 追加\n",
              },
            ],
            title: null,
            body: null,
            loosensVerification: false,
            justification: null,
          }),
        ),
      );
    return defaultReply(params);
  });
  await respond(`/improvement-items/${item.id}/comments`, { body: "追加して" });
  await f.runner.improvements.idle();
  const changed = rows()[0]!;
  expect([changed.appliedCommit, changed.state]).toEqual([null, "open"]);
  await f.runner.improvements.recover();
  expect([rows()[0]!.state, rows()[0]!.appliedCommit]).toEqual(["open", null]);
});

it("（US-104）会話の AI のツールで、改善案の一覧と詳細を見て、採用・採用の取り消し・理由を書いた却下ができる", async () => {
  prepare();
  lesson();
  await round();
  seedConversation("c1", 50, "c1");
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;

  const listed = await callTool("improvement_list", {});
  expect(listed.isError).toBe(false);
  const listedJson = listed.json as {
    improvements: {
      id: string;
      title: string;
      state: string;
      items: { id: string; path: string }[];
    }[];
  };
  expect(
    listedJson.improvements.map(({ id, title, state, items }) => ({
      id,
      title,
      state,
      items: items.map(({ id: itemId, path }) => ({ id: itemId, path })),
    })),
  ).toEqual([
    {
      id: row!.id,
      title: proposal.title,
      state: "open",
      items: [{ id: item.id, path: "docs/rule.md" }],
    },
  ]);

  const view = await callTool("improvement_view", { id: row!.id });
  expect(view.isError).toBe(false);
  const viewJson = view.json as { id: string; body: string; items: unknown[] };
  expect({ id: viewJson.id, body: viewJson.body, items: viewJson.items.length }).toEqual({
    id: row!.id,
    body: proposal.body,
    items: 1,
  });

  expect(await callTool("improvement_adopt", { id: row!.id, adopted: true })).toEqual({
    isError: false,
    text: JSON.stringify({ id: row!.id, state: "adopted" }),
    json: { id: row!.id, state: "adopted" },
  });
  expect(rows()[0]!.state).toBe("adopted");
  expect(await callTool("improvement_adopt", { id: row!.id, adopted: false })).toEqual({
    isError: false,
    text: JSON.stringify({ id: row!.id, state: "open" }),
    json: { id: row!.id, state: "open" },
  });
  expect(rows()[0]!.state).toBe("open");
  expect(await callTool("improvement_reject", { id: row!.id, reason: "規則が重なる" })).toEqual({
    isError: false,
    text: JSON.stringify({ id: row!.id, state: "rejected" }),
    json: { id: row!.id, state: "rejected" },
  });
  expect([rows()[0]!.state, rows()[0]!.rejectReason]).toEqual(["rejected", "規則が重なる"]);
});

it("（US-104）改善案のツールの一覧は、既定で反映していない改善案を返し、状態を指定するとその状態だけを返す。前回の反映の結果も返す", async () => {
  prepare();
  seedConversation("c1", 50, "c1");
  expect((await callTool("improvement_list", {})).json).toEqual({
    improvements: [],
    lastApply: null,
  });
  for (const [id, state, createdAt] of [
    ["open-old", "open", 10],
    ["adopted", "adopted", 30],
    ["applying", "applying", 40],
    ["applied", "applied", 50],
    ["rejected", "rejected", 60],
    ["open-new", "open", 20],
  ] as const) {
    f.db
      .insert(improvements)
      .values({
        id,
        source: "lessons",
        target: "project",
        projectId: "p",
        repositoryPath: f.home,
        defaultBranch: "main",
        branch: `mantra/improve-${id}`,
        baseCommit: "base",
        headCommit: "head",
        title: id,
        body: "本文",
        loosensVerification: false,
        justification: null,
        judgments: null,
        state,
        rejectReason: null,
        appliedCommit: null,
        appliedAt: null,
        createdAt,
        updatedAt: createdAt,
      })
      .run();
  }
  f.db
    .insert(improvementApplyRuns)
    .values({
      id: "r1",
      threadId: "r1",
      state: "failed",
      itemIds: ["i1"],
      failures: [
        {
          repository: "確認",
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
  f.db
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
  const listed = await callTool("improvement_list", {});
  expect(listed.isError).toBe(false);
  expect(listed.json).toEqual({
    improvements: [
      {
        id: "applying",
        title: "applying",
        state: "applying",
        source: "lessons",
        target: "project",
        project: { id: "p", name: "確認" },
        repository: "確認",
        loosensVerification: false,
        lessons: 0,
        items: [],
        createdAt: 40,
      },
      {
        id: "adopted",
        title: "adopted",
        state: "adopted",
        source: "lessons",
        target: "project",
        project: { id: "p", name: "確認" },
        repository: "確認",
        loosensVerification: false,
        lessons: 0,
        items: [],
        createdAt: 30,
      },
      {
        id: "open-new",
        title: "open-new",
        state: "open",
        source: "lessons",
        target: "project",
        project: { id: "p", name: "確認" },
        repository: "確認",
        loosensVerification: false,
        lessons: 0,
        items: [],
        createdAt: 20,
      },
      {
        id: "open-old",
        title: "open-old",
        state: "open",
        source: "lessons",
        target: "project",
        project: { id: "p", name: "確認" },
        repository: "確認",
        loosensVerification: false,
        lessons: 0,
        items: [],
        createdAt: 10,
      },
    ],
    lastApply: {
      id: "r1",
      state: "failed",
      appliedCount: 0,
      failures: [
        {
          repository: "確認",
          path: "a.md",
          range: { start: 1, end: 2 },
          reason: "push を拒まれました",
        },
      ],
      replying: false,
      createdAt: 20,
      finishedAt: 21,
    },
  });
  const applied = await callTool("improvement_list", { state: "applied" });
  expect(applied.isError).toBe(false);
  expect(
    (applied.json as { improvements: { id: string }[] }).improvements.map((entry) => entry.id),
  ).toEqual(["applied"]);
});

it("（US-104）会話の AI のツールで、手動の回 (拾う会話の件数を指定できる) とやり直しの回を始められる", async () => {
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
    ["c1", 50],
    ["c2", 100],
    ["c3", 200],
  ] as const)
    seedConversation(id, at, id);
  expect(await callTool("improvement_round", { action: "start", pick_limit: 1 })).toEqual({
    isError: false,
    text: '{"started":true}',
    json: { started: true },
  });
  await f.runner.lessons.idle();
  expect(prompts.map((prompt) => /1 user_message (c\d)/.exec(prompt)?.[1])).toEqual(["c1"]);
  expect(improvementState()!.lastKind).toBe("manual");

  lesson("L");
  pendingCandidate("C1");
  seedRetry(["C1"], ["L"]);
  f.agent.complete = async (params) => {
    if (params.purpose === "lesson_consolidate")
      return ok(
        completion(JSON.stringify([{ op: "discard", candidate: "C1", reason: "一度きり" }])),
      );
    return ok(completion("[]"));
  };
  expect(await callTool("improvement_round", { action: "retry" })).toEqual({
    isError: false,
    text: '{"started":true}',
    json: { started: true },
  });
  await f.runner.lessons.idle();
  expect(improvementState()!.lastKind).toBe("retry");
  expect(improvementState()!.lastError).toBeNull();
  expect(rows()).toHaveLength(1);
  expect(retryItems()).toEqual([]);
});

it("（US-104）改善案のツールの詳細は、画面と同じ改善案の詳細 (本文・変更の背景・差分・コメント・教訓) を返す", async () => {
  prepare();
  lesson();
  await round();
  seedConversation("c1", 50, "c1");
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  addDeveloperComment(item.id);
  const view = await callTool("improvement_view", { id: row!.id });
  expect(view.isError).toBe(false);
  const reader = createImprovementReader(() => f.opened);
  expect(view.json).toEqual(await reader.detail(row!.id));
  const detail = view.json as {
    id: string;
    title: string;
    body: string;
    state: string;
    why: string;
    lessons: { id: string; improvementKind: string }[];
    items: {
      id: string;
      path: string;
      comments: { author: string; body: string }[];
      diff: { path: string; hunks: { lines: { kind: string; text: string }[] }[] };
    }[];
  };
  expect({
    id: detail.id,
    title: detail.title,
    body: detail.body,
    state: detail.state,
    why: detail.why,
    lessons: detail.lessons.map(({ id, improvementKind }) => ({ id, improvementKind })),
    items: detail.items.map((entry) => ({
      id: entry.id,
      path: entry.path,
      comments: entry.comments.map(({ author, body }) => ({ author, body })),
      diff: {
        path: entry.diff.path,
        lines: entry.diff.hunks.flatMap((hunk) =>
          hunk.lines.map(({ kind, text }) => ({ kind, text })),
        ),
      },
    })),
  }).toEqual({
    id: row!.id,
    title: proposal.title,
    body: proposal.body,
    state: "open",
    why: expect.stringContaining("検索を足す設計では索引を確かめる"),
    lessons: [{ id: "L", improvementKind: "add" }],
    items: [
      {
        id: item.id,
        path: "docs/rule.md",
        comments: [{ author: "developer", body: "質問です" }],
        diff: {
          path: "docs/rule.md",
          lines: [
            { kind: "ctx", text: "# 規約" },
            { kind: "ctx", text: "- 既存" },
            { kind: "add", text: "- 索引を確かめる" },
          ],
        },
      },
    ],
  });
});

it("（US-089）反映の回を閉じると閉じた時刻を保存して返し、同じ回は何度閉じても最初の時刻のままで、新しく閉じたときだけ知らせ improvement_apply を出し、次に反映すると新しい回のブロックが出る", async () => {
  prepare();
  lesson("L");
  lesson("M", "project", "索引の順を確かめる");
  sessions.wrap((params, previous) => {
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
      const second = params.prompt.includes("索引の順を確かめる");
      return ok(
        completion(
          JSON.stringify(
            second
              ? {
                  ...proposal,
                  edits: [{ path: "docs/other.md", op: "create", content: "索引を確かめる\n" }],
                }
              : proposal,
          ),
        ),
      );
    }
    return previous(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  expect(rows()).toHaveLength(2);
  const first = rows().find((row) => itemsOf(row.id).some((item) => item.path === "docs/rule.md"))!;
  const second = rows().find((row) =>
    itemsOf(row.id).some((item) => item.path === "docs/other.md"),
  )!;
  const [firstItem] = itemsOf(first.id);
  const [secondItem] = itemsOf(second.id);
  const reader = createImprovementReader(() => f.opened);
  await adoptItem(firstItem!.id);
  await applyItems([{ itemId: firstItem!.id }]);
  await f.runner.improvements.idle();
  const firstRun = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect(reader.lastApply()).toMatchObject({ id: firstRun.id, closedAt: null });

  const closedAt = f.runner.runtime.options.clock.now();
  f.notices.length = 0;
  expect(await respond(`/improvements/apply/${firstRun.id}/close`)).toEqual({
    status: 200,
    body: { closedAt },
  });
  await f.waitNotice(() => f.notices.some((notice) => notice.kind === "improvement_apply"));
  expect(
    f.db.select().from(improvementApplyRuns).where(eq(improvementApplyRuns.id, firstRun.id)).get()!
      .closedAt,
  ).toBe(closedAt);
  expect(reader.lastApply()).toMatchObject({ id: firstRun.id, closedAt });
  expect(f.notices.filter((notice) => notice.kind === "improvement_apply")).toHaveLength(1);

  f.setTime(closedAt + 5000);
  f.notices.length = 0;
  expect(await respond(`/improvements/apply/${firstRun.id}/close`)).toEqual({
    status: 200,
    body: { closedAt },
  });
  expect(
    f.db.select().from(improvementApplyRuns).where(eq(improvementApplyRuns.id, firstRun.id)).get()!
      .closedAt,
  ).toBe(closedAt);
  expect(f.notices.filter((notice) => notice.kind === "improvement_apply")).toEqual([]);

  await adoptItem(secondItem!.id);
  await applyItems([{ itemId: secondItem!.id }]);
  await f.runner.improvements.idle();
  const secondRun = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect(secondRun.id).not.toBe(firstRun.id);
  expect(reader.lastApply()).toMatchObject({ id: secondRun.id, closedAt: null });
  f.notices.length = 0;
  const [left, right] = await Promise.all([
    respond(`/improvements/apply/${secondRun.id}/close`),
    respond(`/improvements/apply/${secondRun.id}/close`),
  ]);
  expect([left.status, right.status]).toEqual([200, 200]);
  expect(left.body.closedAt).toBe(right.body.closedAt);
  await f.waitNotice(() => f.notices.some((notice) => notice.kind === "improvement_apply"));
  expect(f.notices.filter((notice) => notice.kind === "improvement_apply")).toHaveLength(1);
  expect(
    f.db.select().from(improvementApplyRuns).where(eq(improvementApplyRuns.id, secondRun.id)).get()!
      .closedAt,
  ).toBe(left.body.closedAt);
});

it("（US-089）反映中の回を閉じようとすると 409、存在しない回は 404 を返し、閉じた時刻を書かず知らせ improvement_apply を出さない", async () => {
  prepare();
  f.db
    .insert(improvementApplyRuns)
    .values({
      id: "run-applying",
      threadId: null,
      state: "applying",
      itemIds: [],
      failures: [],
      appliedCount: 0,
      createdAt: 1,
      finishedAt: null,
    })
    .run();
  f.notices.length = 0;
  expect(await respond("/improvements/apply/run-applying/close")).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "反映しています。終わるまで待ってください" } },
  });
  expect(await respond("/improvements/apply/missing/close")).toEqual({
    status: 404,
    body: { error: { code: "not_found", message: "反映の回が見つかりません。" } },
  });
  expect(
    f.db
      .select()
      .from(improvementApplyRuns)
      .where(eq(improvementApplyRuns.id, "run-applying"))
      .get()!.closedAt,
  ).toBeNull();
  expect(f.notices.filter((notice) => notice.kind === "improvement_apply")).toEqual([]);
});

it("（US-089）失敗した反映の回も閉じられ、失敗を AI と直す会話が返信中でも閉じられる", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  expect(run.state).toBe("failed");
  const { release } = hold("improvement_failure_reply");
  await respond(`/improvements/apply/${run.id}/messages`, { body: "直して" });
  const closedAt = f.runner.runtime.options.clock.now();
  expect(await respond(`/improvements/apply/${run.id}/close`)).toEqual({
    status: 200,
    body: { closedAt },
  });
  release();
  await f.runner.improvements.idle();
  const closed = f.db
    .select()
    .from(improvementApplyRuns)
    .where(eq(improvementApplyRuns.id, run.id))
    .get()!;
  expect([closed.state, closed.closedAt, closed.replyingSince]).toEqual(["failed", closedAt, null]);
});

it("教訓が 2 件以上ある改善案のコミットの背景には、すべての教訓の文と当てはまる場面を作った時刻の古い順に並べる", async () => {
  prepare();
  lesson("L", "project", "先の教訓");
  lesson("M", "project", "後の教訓");
  f.db.update(lessons).set({ createdAt: 20 }).where(eq(lessons.id, "L")).run();
  f.db.update(lessons).set({ createdAt: 10 }).where(eq(lessons.id, "M")).run();
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_group")
      return ok(completion(JSON.stringify([{ op: "create", lessons: ["L", "M"] }])));
    return previous(params);
  });
  f.runner.lessons.manual();
  await f.runner.lessons.idle();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const applied = rows()[0]!;
  expect(f.git.commits.get(applied.appliedCommit!)!.message).toBe(
    [
      `📝 docs: [BEHAVIORAL] ${proposal.title}`,
      "",
      proposal.body,
      "",
      "背景:",
      "- 後の教訓",
      "  当てはまる場面: 検索を足すとき",
      "- 先の教訓",
      "  当てはまる場面: 検索を足すとき",
      "",
      "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
      "",
      "Co-Authored-By: Claude <noreply@anthropic.com>",
    ].join("\n"),
  );
});

it("直した理由は、変更の単位のファイルの順に重複なく並べ、コメントへの返信の文を含める", async () => {
  const { row, items } = await twoFileImprovement();
  const byPath = new Map(items.map((item) => [item.path, item]));
  f.db
    .update(improvements)
    .set({ commitType: "feat", changeType: "structural" })
    .where(eq(improvements.id, row.id))
    .run();
  f.db
    .update(improvementItems)
    .set({ error: "先の注意" })
    .where(eq(improvementItems.id, byPath.get("docs/notes.md")!.id))
    .run();
  f.db
    .update(improvementItems)
    .set({ error: "後の注意" })
    .where(eq(improvementItems.id, byPath.get("docs/rule.md")!.id))
    .run();
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_comment_reply")
      return ok(
        completion(
          JSON.stringify({
            reply: "返信の注意",
            edits: [
              {
                path: "docs/rule.md",
                op: "replace",
                old: "# 規約\n- 既存\n",
                new: "# 規約\n- 既存\n- 索引を確かめる\n- 足した\n",
              },
            ],
            title: "新しい題",
            body: "新しい本文",
            loosensVerification: false,
            justification: null,
          }),
        ),
      );
    return previous(params);
  });
  const item = byPath.get("docs/rule.md")!;
  await respond(`/improvement-items/${item.id}/comments`, { body: "直して" });
  await f.runner.improvements.idle();
  const after = rows().find((entry) => entry.id === row.id)!;
  expect([after.title, after.body, after.commitType, after.changeType]).toEqual([
    "新しい題",
    "新しい本文",
    "feat",
    "structural",
  ]);
  await adoptItem(item.id);
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const applied = rows().find((entry) => entry.id === row.id)!;
  expect(f.git.commits.get(applied.appliedCommit!)!.message).toBe(
    [
      "✨ feat: [STRUCTURAL] 新しい題",
      "",
      "新しい本文",
      "",
      "背景:",
      "- 検索を足す設計では索引を確かめる",
      "  当てはまる場面: 検索を足すとき",
      "",
      "直した理由: 先の注意",
      "返信の注意",
      "",
      "🤖 Generated with [Claude Code](https://claude.com/claude-code)",
      "",
      "Co-Authored-By: Claude <noreply@anthropic.com>",
    ].join("\n"),
  );
});

function seedOldBranchProposal(input: {
  id: string;
  lessonId?: string;
  base: string;
  head: string;
  branch: string;
  state?: "open" | "adopted" | "applying" | "rejected";
  createdAt?: number;
}) {
  f.db
    .insert(improvements)
    .values({
      id: input.id,
      source: "lessons",
      target: "project",
      projectId: "p",
      repositoryPath: f.home,
      defaultBranch: "main",
      branch: input.branch,
      baseCommit: input.base,
      headCommit: input.head,
      title: `旧い案 ${input.id}`,
      body: "本文",
      loosensVerification: false,
      justification: null,
      judgments: null,
      state: input.state ?? "open",
      rejectReason: input.state === "rejected" ? "却下" : null,
      appliedCommit: null,
      appliedAt: null,
      createdAt: input.createdAt ?? 1,
      updatedAt: 1,
    })
    .run();
  f.db
    .insert(improvementItems)
    .values({
      id: `${input.id}-item`,
      improvementId: input.id,
      path: "docs/rule.md",
      before: null,
      after: null,
      replyingSince: null,
      conflictResolved: false,
      error: null,
      createdAt: 1,
      updatedAt: 1,
    })
    .run();
  if (input.lessonId)
    f.db
      .insert(improvementLessons)
      .values({ improvementId: input.id, lessonId: input.lessonId })
      .run();
  return { itemId: `${input.id}-item` };
}

it("起動時の後始末で、旧い案ごとのブランチの未反映の案は差分に移行され、旧いブランチと branch・base_commit・head_commit の値が消える", async () => {
  prepare();
  lesson("L");
  const base = f.git.remoteHeadOf(f.home, "main")!;
  const head = f.git.commitObject(base, commitRuleMessage("旧い案"), {
    "docs/rule.md": "# 規約\n- 既存\n- 索引を確かめる\n",
    "docs/added.md": "追加\n",
  });
  f.git.branch(f.home, "mantra/improve-old", head);
  const seeded = seedOldBranchProposal({
    id: "old",
    lessonId: "L",
    base,
    head,
    branch: "mantra/improve-old",
  });
  await f.runner.improvements.recover();
  const row = rows().find((entry) => entry.id === "old")!;
  expect([row.state, row.branch, row.baseCommit, row.headCommit]).toEqual([
    "open",
    null,
    null,
    null,
  ]);
  expect(
    itemsOf("old")
      .map((item) => [item.path, item.before, item.after])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  ).toEqual([
    ["docs/added.md", null, "追加\n"],
    ["docs/rule.md", original, "# 規約\n- 既存\n- 索引を確かめる\n"],
  ]);
  expect(itemsOf("old").find((item) => item.id === seeded.itemId)!.before).toBe(original);
  expect(f.git.branchHead(f.home, "mantra/improve-old")).toBeNull();
  expect(f.logs.join("\n")).not.toContain("移行に失敗しました");
});

it("5 分おきの確認で旧い案のブランチを消せなかったときはログに残し、次の機会に消し直す", async () => {
  prepare();
  lesson("L");
  const base = f.git.remoteHeadOf(f.home, "main")!;
  const head = f.git.commitObject(base, commitRuleMessage("旧い案"), {
    "docs/rule.md": "# 規約\n- 既存\n- 索引を確かめる\n",
  });
  f.git.branch(f.home, "mantra/improve-old", head);
  seedOldBranchProposal({ id: "old", lessonId: "L", base, head, branch: "mantra/improve-old" });
  f.git.failNext("improvement.removeBranch", "error: cannot delete branch");
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  const row = rows().find((entry) => entry.id === "old")!;
  expect([row.state, row.branch, row.baseCommit, row.headCommit]).toEqual([
    "open",
    "mantra/improve-old",
    null,
    null,
  ]);
  expect(f.git.branchHead(f.home, "mantra/improve-old")).toBe(head);
  expect(f.logs.join("\n")).toContain(
    "改善案 old の旧いブランチ mantra/improve-old を消せませんでした。",
  );
  expect(itemsOf("old").find((item) => item.path === "docs/rule.md")!.after).toBe(
    "# 規約\n- 既存\n- 索引を確かめる\n",
  );
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  expect(rows().find((entry) => entry.id === "old")!.branch).toBeNull();
  expect(f.git.branchHead(f.home, "mantra/improve-old")).toBeNull();
});

it("旧い案の差分にバイナリのファイルがあるときは移行を失敗にしてログに残し、終わるまでそのリポジトリの未反映の案の採用・コメント・反映は 409 で断り、却下はできる", async () => {
  prepare();
  lesson("L");
  const base = f.git.remoteHeadOf(f.home, "main")!;
  const head = f.git.commitObject(base, commitRuleMessage("旧い案"), {
    "docs/bin.dat": "a\0b",
    "docs/rule.md": "# 規約\n- 既存\n- 索引を確かめる\n",
  });
  f.git.branch(f.home, "mantra/improve-old", head);
  seedOldBranchProposal({ id: "old", lessonId: "L", base, head, branch: "mantra/improve-old" });
  const fresh = insertImprovementRow({
    id: "fresh",
    repositoryPath: f.home,
    createdAt: 2,
    path: "docs/rule.md",
    before: original,
    after: "# 規約\n- 既存\n- 別\n",
  });
  await f.runner.improvements.recover();
  expect(f.logs.join("\n")).toContain(`改善案 ${f.home} の差分への移行に失敗しました。`);
  expect(f.logs.join("\n")).toContain("docs/bin.dat はバイナリのファイルです。");
  const old = rows().find((entry) => entry.id === "old")!;
  expect([old.state, old.branch, old.baseCommit, old.headCommit]).toEqual([
    "open",
    "mantra/improve-old",
    base,
    head,
  ]);
  expect(itemsOf("old").map((item) => [item.before, item.after])).toEqual([[null, null]]);
  expect(await adoptItem(fresh.itemId)).toMatchObject({
    status: 409,
    body: { error: { message: improvementErrors.migrating.message } },
  });
  expect(
    await respond(`/improvement-items/${fresh.itemId}/comments`, { body: "直して" }),
  ).toMatchObject({
    status: 409,
    body: { error: { message: improvementErrors.migrating.message } },
  });
  expect(await applyItems([{ itemId: fresh.itemId }])).toMatchObject({
    status: 409,
    body: { error: { message: improvementErrors.migrating.message } },
  });
  expect(await rejectItem("old-item", "移行できない")).toMatchObject({ status: 200 });
  expect(rows().find((entry) => entry.id === "old")!.state).toBe("rejected");
  await f.runner.improvements.recover();
  expect(rows().find((entry) => entry.id === "old")!.branch).toBeNull();
  expect(f.git.branchHead(f.home, "mantra/improve-old")).toBeNull();
  expect(await adoptItem(fresh.itemId)).toMatchObject({
    status: 200,
    body: { state: "adopted" },
  });
});

it("組分けの既存案の一覧には、直す先が違う改善案を入れない", async () => {
  prepare();
  prepareHarness();
  lesson("L", "project", "L の教訓");
  lesson("H", "harness", "H の教訓");
  let appFetches = 0;
  f.git.before("improvement.fetchTip", async (repositoryPath: string) => {
    if (repositoryPath !== f.appRepository) return;
    appFetches++;
    if (appFetches === 1) return;
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0), { interval: 1 });
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_group") {
      if (params.prompt.includes('"id":"H"'))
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
      return ok(completion(JSON.stringify([{ op: "create", lessons: ["L"] }])));
    }
    return previous(params);
  });
  await round();
  const [projectImprovement] = rows();
  const prompts = sessions.calls
    .filter((call) => call.purpose === "improvement_group")
    .map((call) => call.prompt);
  expect(prompts.length).toBeGreaterThan(1);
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
  lesson("L", "project", "L の教訓", "p");
  lesson("Q", "project", "Q の教訓", "q");
  f.git.before("improvement.fetchTip", async (repositoryPath: string) => {
    if (repositoryPath !== other) return;
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0), { interval: 1 });
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_group") {
      if (params.prompt.includes('"id":"Q"'))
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
      return ok(completion(JSON.stringify([{ op: "create", lessons: ["L"] }])));
    }
    return previous(params);
  });
  await round();
  const [projectImprovement] = rows();
  const prompts = sessions.calls
    .filter((call) => call.purpose === "improvement_group")
    .map((call) => call.prompt);
  expect(prompts.length).toBeGreaterThan(1);
  expect(prompts.every((prompt) => !prompt.includes(projectImprovement!.id))).toBe(true);
  expect(lessonRow("Q").mergedInto).toBeNull();
});

it("作業場所を作るときの差分の当て直しで衝突したファイルを AI が 2 回とも直せないときは、作成なら組を飛ばして教訓を次の回に回す", async () => {
  prepare();
  lesson("L", "project", "L の教訓");
  lesson("M", "project", "M の教訓");
  sessions.wrap((params, previous) => {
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
      if (params.prompt.includes("L の教訓"))
        f.git.commitOnRemote(f.home, "main", "同じ行", {
          "docs/rule.md": "# 規約\n- 既存\n- 別\n",
        });
      return previous(params);
    }
    if (params.purpose === "improvement_rebase") return ok(completion("not json"));
    return previous(params);
  });
  await round();
  expect(sessions.calls.filter((call) => call.purpose === "improvement_rebase")).toHaveLength(2);
  expect(rows().map((row) => row.title)).toEqual([proposal.title]);
  expect(retryItems()).toEqual([{ kind: "lesson", refId: "M" }]);
  expect(improvementState()!.lastError).toBe(
    "最新の内容に変更を当て直せませんでした。もう一度反映するか、AI と話して直してください",
  );
});

it("作業場所を作るときの差分の当て直しで衝突したファイルを AI が 2 回とも直せないときは、コメントへの返信に理由を残す", async () => {
  prepare();
  insertImprovementRow({ id: "older", repositoryPath: f.home, createdAt: 1 });
  insertImprovementRow({
    id: "target",
    repositoryPath: f.home,
    createdAt: 2,
    path: "docs/other.md",
    before: null,
    after: "別\n",
  });
  f.git.commitOnRemote(f.home, "main", "同じ行", {
    "docs/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_rebase") return ok(completion("not json"));
    return previous(params);
  });
  expect(await respond("/improvement-items/target-item/comments", { body: "質問" })).toMatchObject({
    status: 202,
  });
  await f.runner.improvements.idle();
  expect(sessions.calls.filter((call) => call.purpose === "improvement_rebase")).toHaveLength(2);
  expect(
    f.db
      .select()
      .from(improvementComments)
      .where(eq(improvementComments.itemId, "target-item"))
      .all()
      .map((comment) => [comment.author, comment.body, comment.failed]),
  ).toEqual([
    ["developer", "質問", false],
    [
      "ai",
      "返信できませんでした: 最新の内容に変更を当て直せませんでした。もう一度反映するか、AI と話して直してください",
      true,
    ],
  ]);
  expect(itemsOf("older").map((item) => [item.before, item.after])).toEqual([
    [original, "# 規約\n- 既存\n- 索引を確かめる\n"],
  ]);
});

it("作業場所を作るときの差分の当て直しで衝突したファイルを AI が 2 回とも直せないときは、基準の見直しで criteriaCheckedAt を進めない", async () => {
  prepare();
  prepareHarness();
  lesson("H", "harness");
  f.db
    .insert(improvements)
    .values({
      id: "old-rej",
      source: "lessons",
      target: "project",
      projectId: "p",
      repositoryPath: f.home,
      defaultBranch: "main",
      branch: null,
      baseCommit: null,
      headCommit: null,
      title: "古い案",
      body: "",
      loosensVerification: false,
      justification: null,
      judgments: null,
      state: "rejected",
      rejectReason: "要らない",
      appliedCommit: null,
      appliedAt: null,
      createdAt: 1,
      updatedAt: 5,
    })
    .run();
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_edits" && params.prompt.includes('"target":"harness"'))
      f.git.commitOnRemote(f.appRepository, "main", "同じ行", {
        "harness/guidelines/core/rule.md": "# 規約\n- 既存\n- 別\n",
      });
    if (params.purpose === "improvement_rebase") return ok(completion("not json"));
    return previous(params);
  });
  await round();
  expect(sessions.calls.filter((call) => call.purpose === "improvement_rebase")).toHaveLength(2);
  expect(improvementState()!.criteriaCheckedAt).toBeNull();
  expect(improvementState()!.lastError).toBe(
    "最新の内容に変更を当て直せませんでした。もう一度反映するか、AI と話して直してください",
  );
  expect(
    rows()
      .filter((row) => row.state !== "rejected")
      .map((row) => row.target),
  ).toEqual(["harness"]);
});

it("作業場所を作るときの差分の当て直しで衝突したファイルを AI が 2 回とも直せないときは、失敗を AI と直す会話に理由を残す", async () => {
  prepare();
  lesson("L");
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  insertImprovementRow({ id: "older", repositoryPath: f.home, createdAt: 1 });
  f.git.commitOnRemote(f.home, "main", "同じ行", {
    "docs/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_rebase") return ok(completion("not json"));
    return previous(params);
  });
  expect(await respond(`/improvements/apply/${run.id}/messages`, { body: "直して" })).toMatchObject(
    { status: 202 },
  );
  await f.runner.improvements.idle();
  expect(sessions.calls.filter((call) => call.purpose === "improvement_rebase")).toHaveLength(2);
  expect(
    f.db
      .select()
      .from(improvementFailureMessages)
      .where(eq(improvementFailureMessages.threadId, run.id))
      .all()
      .map((message) => [message.author, message.body, message.failed]),
  ).toEqual([
    ["developer", "直して", false],
    [
      "ai",
      "返信できませんでした: 最新の内容に変更を当て直せませんでした。もう一度反映するか、AI と話して直してください",
      true,
    ],
  ]);
  expect(
    f.db.select().from(improvementApplyRuns).where(eq(improvementApplyRuns.id, run.id)).get()!
      .replyingSince,
  ).toBeNull();
  expect(itemsOf("older").map((entry) => [entry.before, entry.after])).toEqual([
    [original, "# 規約\n- 既存\n- 索引を確かめる\n"],
  ]);
});

it("作業場所を作るときの差分の当て直しで返信中の案の差分が衝突したときは、その案を直さずに操作を中止する", async () => {
  prepare();
  insertImprovementRow({ id: "older", repositoryPath: f.home, createdAt: 1 });
  f.db
    .update(improvementItems)
    .set({ replyingSince: 1 })
    .where(eq(improvementItems.id, "older-item"))
    .run();
  insertImprovementRow({
    id: "target",
    repositoryPath: f.home,
    createdAt: 2,
    path: "docs/other.md",
    before: null,
    after: "別\n",
  });
  f.git.commitOnRemote(f.home, "main", "同じ行", {
    "docs/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  expect(await respond("/improvement-items/target-item/comments", { body: "質問" })).toMatchObject({
    status: 202,
  });
  await f.runner.improvements.idle();
  expect(sessions.calls.filter((call) => call.purpose === "improvement_rebase")).toEqual([]);
  expect(itemsOf("older").map((item) => [item.before, item.after, item.replyingSince])).toEqual([
    [original, "# 規約\n- 既存\n- 索引を確かめる\n", 1],
  ]);
  expect(
    f.db
      .select()
      .from(improvementComments)
      .where(eq(improvementComments.itemId, "target-item"))
      .all()
      .map((comment) => [comment.author, comment.body, comment.failed]),
  ).toEqual([
    ["developer", "質問", false],
    ["ai", "返信できませんでした: 返信中の改善案の差分が衝突しました。", true],
  ]);
});

it("作業場所を作るときの差分の当て直しで変更後の内容が提案の内容と同じなら、状態を変えず diffHash が変わったときだけ知らせ improvement を出す", async () => {
  prepare();
  insertImprovementRow({ id: "older", repositoryPath: f.home, createdAt: 1 });
  insertImprovementRow({
    id: "target",
    repositoryPath: f.home,
    createdAt: 2,
    path: "docs/other.md",
    before: null,
    after: "別\n",
  });
  f.git.commitOnRemote(f.home, "main", "同じ行", {
    "docs/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  sessions.wrap((params, previous) => {
    if (params.purpose === "improvement_rebase")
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
                old: `# 規約\n- 既存\n<<<<<<< ours\n- 別\n=======\n- 索引を確かめる\n>>>>>>> theirs\n`,
                new: "# 規約\n- 既存\n- 索引を確かめる\n",
              },
            ],
          }),
        ),
      );
    return previous(params);
  });
  const noticesBefore = f.notices.filter(
    (notice) => notice.kind === "improvement" && notice.improvement_id === "older",
  ).length;
  const hashBefore = diffHashFromItems(itemsOf("older"));
  expect(await respond("/improvement-items/target-item/comments", { body: "質問" })).toMatchObject({
    status: 202,
  });
  await f.runner.improvements.idle();
  expect(rows().find((row) => row.id === "older")!.state).toBe("open");
  expect(
    itemsOf("older").map((item) => [item.before, item.after, item.conflictResolved, item.error]),
  ).toEqual([["# 規約\n- 既存\n- 別\n", "# 規約\n- 既存\n- 索引を確かめる\n", false, null]]);
  expect(
    f.db
      .select()
      .from(improvementComments)
      .all()
      .map((comment) => [comment.itemId, comment.author, comment.body, comment.failed]),
  ).toEqual([
    ["target-item", "developer", "質問", false],
    ["target-item", "ai", "直しました", false],
  ]);
  expect(diffHashFromItems(itemsOf("older"))).not.toBe(hashBefore);
  await f.waitNotice(
    () =>
      f.notices.filter(
        (notice) => notice.kind === "improvement" && notice.improvement_id === "older",
      ).length >=
      noticesBefore + 1,
  );
  expect(
    f.notices.filter(
      (notice) => notice.kind === "improvement" && notice.improvement_id === "older",
    ),
  ).toHaveLength(noticesBefore + 1);
  expect(
    await respond("/improvement-items/target-item/comments", { body: "もう一度" }),
  ).toMatchObject({ status: 202 });
  await f.runner.improvements.idle();
  await adoptItem("target-item");
  await f.waitNotice(() =>
    f.notices.some((notice) => notice.kind === "improvement" && notice.improvement_id === "target"),
  );
  expect(
    f.notices.filter(
      (notice) => notice.kind === "improvement" && notice.improvement_id === "older",
    ),
  ).toHaveLength(noticesBefore + 1);
});

it("作業場所を作るときの差分の当て直しで変更後の内容が提案の内容と同じで差分が空になった改善案は、変更がすでに入っているものとして反映済みにする", async () => {
  prepare();
  lesson("L");
  insertImprovementRow({ id: "older", repositoryPath: f.home, createdAt: 1, lessonId: "L" });
  insertImprovementRow({
    id: "target",
    repositoryPath: f.home,
    createdAt: 2,
    path: "docs/other.md",
    before: null,
    after: "別\n",
  });
  const tip = f.git.commitOnRemote(f.home, "main", "同じ変更", {
    "docs/rule.md": "# 規約\n- 既存\n- 索引を確かめる\n",
  });
  const noticesBefore = f.notices.filter(
    (notice) => notice.kind === "improvement" && notice.improvement_id === "older",
  ).length;
  expect(await respond("/improvement-items/target-item/comments", { body: "質問" })).toMatchObject({
    status: 202,
  });
  await f.runner.improvements.idle();
  const older = rows().find((row) => row.id === "older")!;
  const now = f.runner.runtime.options.clock.now();
  expect([older.state, older.appliedCommit, older.appliedAt]).toEqual(["applied", tip, now]);
  expect(itemsOf("older")).toEqual([]);
  expect([lessonRow("L").appliedAt, lessonRow("L").strength]).toEqual([now, "text"]);
  expect(eventSummary("older")).toEqual([
    { kind: "apply_succeeded", path: null, detail: null, count: 1, failures: null },
  ]);
  await f.waitNotice(
    () =>
      f.notices.filter(
        (notice) => notice.kind === "improvement" && notice.improvement_id === "older",
      ).length >=
      noticesBefore + 1,
  );
  expect(
    f.notices.filter(
      (notice) => notice.kind === "improvement" && notice.improvement_id === "older",
    ),
  ).toHaveLength(noticesBefore + 1);
  expect(
    f.db
      .select()
      .from(improvementComments)
      .where(eq(improvementComments.itemId, "target-item"))
      .all()
      .map((comment) => [comment.author, comment.body, comment.failed]),
  ).toEqual([
    ["developer", "質問", false],
    ["ai", "直しました", false],
  ]);
});

it("失敗を AI と直す会話の返信中は、載せ替えと反映を 409 にする", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  const item = itemsOf(row!.id)[0]!;
  await adoptItem(item.id);
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: item.id }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  const { release } = hold("improvement_failure_reply");
  await respond(`/improvements/apply/${run.id}/messages`, { body: "直して" });
  expect(
    await respond("/improvements/apply", { improvements: [await improvementRef(item.id)] }),
  ).toEqual({
    status: 409,
    body: { error: { code: "conflict", message: "AI が返信しています。終わるまで待ってください" } },
  });
  release();
  await f.runner.improvements.idle();
  expect(
    f.db.select().from(improvementApplyRuns).where(eq(improvementApplyRuns.id, run.id)).get()!
      .replyingSince,
  ).toBeNull();
  f.db
    .update(improvementApplyRuns)
    .set({ replyingSince: 1 })
    .where(eq(improvementApplyRuns.id, run.id))
    .run();
  f.git.commitOnRemote(f.home, "main", "同じ行", {
    "docs/rule.md": "# 規約\n- 既存\n- 別\n",
  });
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  expect(sessions.calls.filter((call) => call.purpose === "improvement_rebase")).toEqual([]);
  expect(itemsOf(row!.id).map((entry) => [entry.before, entry.after])).toEqual([
    [original, "# 規約\n- 既存\n- 索引を確かめる\n"],
  ]);
});

it("（US-089）反映していない改善案があるあいだは、毎日の回と急ぎの回を見送り、却下すると次の回を始められる", async () => {
  prepare();
  const originalComplete = f.runner.runtime.options.agent.complete.bind(
    f.runner.runtime.options.agent,
  );
  f.runner.runtime.options.agent.complete = async (params) => {
    if (params.purpose === "lesson_consolidate")
      return ok(
        completion(JSON.stringify([{ op: "discard", candidate: "hi", reason: "一度きり" }])),
      );
    return originalComplete(params);
  };
  pendingCandidate("hi", 5, { urgency: "high" });
  f.runner.lessons.start();
  insertImprovementRow({ id: "pending", repositoryPath: f.home, createdAt: 1 });
  const before = sessions.calls.length;
  const rawState = () =>
    f.db.select().from(settings).where(eq(settings.key, "improvement_state")).get()!.value as {
      lastKind: string | null;
      lastStartedAt: number | null;
      lastError: string | null;
    };
  const now = f.runner.runtime.options.clock.now();
  await f.advanceTo(now + 300000);
  await f.runner.lessons.idle();
  expect([
    rawState().lastKind,
    rawState().lastStartedAt,
    sessions.calls.length,
    roundEvents(),
  ]).toEqual([null, null, before, []]);
  await f.advanceTo(nextFourFrom(now));
  await f.runner.lessons.idle();
  expect([
    rawState().lastKind,
    rawState().lastStartedAt,
    sessions.calls.length,
    roundEvents(),
  ]).toEqual([null, null, before, []]);
  await rejectItem("pending-item", "不要");
  await f.advanceTo(nextFourFrom(f.runner.runtime.options.clock.now()));
  await f.runner.lessons.idle();
  expect(rawState().lastKind).toBe("daily");
  expect(rawState().lastStartedAt).toBe(f.runner.runtime.options.clock.now());
  expect(rawState().lastError).toBeNull();
  expect(
    f.db.select().from(lessonCandidates).where(eq(lessonCandidates.id, "hi")).get()!.discardReason,
  ).not.toBeNull();
});

it("ランナーの起動後の最初の確認では、停止中に進んだ既定ブランチへ未反映の改善案を載せ替える", async () => {
  prepare();
  lesson();
  await round();
  const [row] = rows();
  f.git.commitOnRemote(f.home, "main", "別の変更", {
    "docs/rule.md": "# 規約2\n- 既存\n",
  });
  await f.restart();
  await f.runner.improvements.rebase.checkTips();
  await f.runner.improvements.idle();
  expect(itemsOf(row!.id).map((item) => [item.before, item.after])).toEqual([
    ["# 規約2\n- 既存\n", "# 規約2\n- 既存\n- 索引を確かめる\n"],
  ]);
  expect(rows()[0]!.state).toBe("open");
});

it("旧い案の移行でファイルが移動しているときは、移動前のパスを削除の変更の単位として保存する", async () => {
  prepare();
  lesson("L");
  const base = f.git.remoteHeadOf(f.home, "main")!;
  const head = f.git.commitObject(base, commitRuleMessage("移動"), {
    "docs/rule.md": null,
    "docs/moved.md": original,
  });
  f.git.branch(f.home, "mantra/improve-old", head);
  seedOldBranchProposal({ id: "old", lessonId: "L", base, head, branch: "mantra/improve-old" });
  await f.runner.improvements.recover();
  expect(
    itemsOf("old")
      .map((item) => [item.path, item.before, item.after])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  ).toEqual([
    ["docs/moved.md", null, original],
    ["docs/rule.md", original, null],
  ]);
});

it("失敗を AI と直す会話で複数の改善案を直したとき、検証を緩める印と根拠はその改善案だけに付く", async () => {
  const harness = f.appRepository;
  f.git.init(harness, {
    files: {
      "docs/improvement-criteria.md": defaultCriteria,
      "harness/skills/dev-spec/SKILL.md": "---\nname: dev-spec\ndescription: 設計\n---\n",
      "harness/guidelines/core/rule.md": original,
      "harness/agents/review-impl.md": "# 観点\n- 残す\n- 消す\n",
    },
  });
  f.git.addRemote(harness);
  setImprovementState();
  insertImprovementRow({
    id: "imp1",
    target: "harness",
    repositoryPath: harness,
    path: "harness/agents/review-impl.md",
    before: "# 観点\n- 残す\n- 消す\n",
    after: "# 観点\n- 残す\n",
    createdAt: 1,
  });
  insertImprovementRow({
    id: "imp2",
    target: "harness",
    repositoryPath: harness,
    path: "harness/guidelines/core/rule.md",
    before: original,
    after: "# 規約\n- 既存\n- 索引を確かめる\n",
    createdAt: 2,
  });
  await adoptItem("imp1-item");
  await adoptItem("imp2-item");
  f.git.failNext("improvement.push", "! [rejected] non-fast-forward");
  await applyItems([{ itemId: "imp1-item" }, { itemId: "imp2-item" }]);
  await f.runner.improvements.idle();
  const run = f.db.select().from(improvementApplyRuns).all().at(-1)!;
  sessions.wrap((params, previous) => {
    if (params.purpose !== "improvement_failure_reply") return previous(params);
    return ok(
      completion(
        JSON.stringify({
          reply: "両方を直しました",
          edits: [
            {
              path: "harness/agents/review-impl.md",
              op: "replace",
              old: "# 観点\n- 残す\n- 消す\n",
              new: "# 観点\n",
            },
            {
              path: "harness/guidelines/core/rule.md",
              op: "replace",
              old: "- 既存\n",
              new: "- 既存\n- 追加\n",
            },
          ],
          title: null,
          body: null,
          loosensVerification: false,
          justification: null,
        }),
      ),
    );
  });
  expect(await respond(`/improvements/apply/${run.id}/messages`, { body: "直して" })).toMatchObject(
    { status: 202 },
  );
  await f.runner.improvements.idle();
  const imp1 = rows().find((row) => row.id === "imp1")!;
  const imp2 = rows().find((row) => row.id === "imp2")!;
  expect([imp1.state, imp1.loosensVerification, imp1.justification]).toEqual([
    "open",
    true,
    missingJustification,
  ]);
  expect([imp2.state, imp2.loosensVerification, imp2.justification]).toEqual(["open", false, null]);
  const calls = sessions.calls.filter((call) => call.purpose === "improvement_failure_reply");
  expect(calls).toHaveLength(2);
  expect(calls[1]!.sessionId).toBe(calls[0]!.sessionId);
});

it("改善案を作る手順と載せ替えの確認は、同じ clone の Git の操作を順番に行う", async () => {
  prepare();
  lesson("L", "project", "L の教訓");
  lesson("M", "project", "M の教訓");
  let releaseM!: () => void;
  const mReleased = new Promise<void>((resolve) => {
    releaseM = resolve;
  });
  let editing = false;
  let fetchedWhileEditing = false;
  f.git.before("improvement.fetchTip", () => {
    if (editing) fetchedWhileEditing = true;
  });
  sessions.wrap(async (params, previous) => {
    if (params.purpose === "improvement_group")
      return ok(
        completion(
          JSON.stringify([
            { op: "create", lessons: ["L"] },
            { op: "create", lessons: ["M"] },
          ]),
        ),
      );
    if (params.purpose === "improvement_edits" && params.prompt.includes("M の教訓")) {
      f.git.commitOnRemote(f.home, "main", "同じ行", {
        "docs/rule.md": "# 規約\n- 既存\n- 別\n",
      });
      editing = true;
      await mReleased;
      editing = false;
      return ok(
        completion(
          JSON.stringify({
            ...proposal,
            title: "M の案",
            edits: [{ path: "docs/other.md", op: "create", content: "M\n" }],
          }),
        ),
      );
    }
    return previous(params);
  });
  const rounding = round();
  await vi.waitFor(() => expect(editing).toBe(true), { interval: 1 });
  const checking = f.runner.improvements.rebase.checkTips();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(fetchedWhileEditing).toBe(false);
  releaseM();
  await rounding;
  await checking;
  await f.runner.improvements.idle();
  expect(
    rows()
      .map((row) => row.title)
      .sort(),
  ).toEqual([proposal.title, "M の案"].sort());
});

it("改善案を作る手順は、app と harness の教訓が同じ回にあるときも同じ clone の fetchTip を重ねない", async () => {
  const appRepo = f.appRepository;
  f.git.init(appRepo, {
    files: {
      "docs/improvement-criteria.md": defaultCriteria,
      "harness/skills/dev-spec/SKILL.md": "---\nname: dev-spec\ndescription: 設計\n---\n",
      "harness/guidelines/core/rule.md": original,
      "docs/rule.md": original,
    },
  });
  f.git.addRemote(appRepo);
  setImprovementState();
  lesson("A", "app");
  lesson("H", "harness");
  let active = 0;
  let overlapped = false;
  f.git.before("improvement.fetchTip", async () => {
    active++;
    if (active > 1) overlapped = true;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    active--;
  });
  await round();
  const fetches = f.git.calls.filter(
    (call) => call.method === "improvement.fetchTip" && call.args[0] === appRepo,
  );
  expect(fetches.length).toBeGreaterThan(1);
  expect(overlapped).toBe(false);
  expect(
    rows()
      .map((row) => [row.target, row.repositoryPath])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  ).toEqual([
    ["app", appRepo],
    ["harness", appRepo],
  ]);
});

it("改善案の載せ替えの確認と基準の見直しは、同じ clone の Git の操作を順番に行う", async () => {
  prepare();
  prepareHarness();
  insertImprovementRow({
    id: "rejected-app",
    target: "app",
    repositoryPath: f.appRepository,
    createdAt: 1,
  });
  f.db
    .update(improvements)
    .set({ state: "rejected", rejectReason: "いらない", updatedAt: 5 })
    .where(eq(improvements.id, "rejected-app"))
    .run();
  lesson("H", "harness");
  let criteriaRunning = false;
  let fetchWhileCriteria = false;
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  sessions.wrap(async (params, previous) => {
    if (params.purpose === "criteria_update") {
      criteriaRunning = true;
      await released;
      criteriaRunning = false;
    }
    return previous(params);
  });
  f.git.before("improvement.fetchTip", (repositoryPath: string) => {
    if (criteriaRunning && repositoryPath === f.appRepository) fetchWhileCriteria = true;
  });
  f.runner.lessons.manual();
  await vi.waitFor(
    () => expect(sessions.calls.some((call) => call.purpose === "criteria_update")).toBe(true),
    { interval: 1 },
  );
  const fetchesBefore = f.git.calls.filter(
    (call) => call.method === "improvement.fetchTip" && call.args[0] === f.appRepository,
  ).length;
  const checking = f.runner.improvements.rebase.checkTips();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(
    f.git.calls.filter(
      (call) => call.method === "improvement.fetchTip" && call.args[0] === f.appRepository,
    ).length,
  ).toBe(fetchesBefore);
  release();
  await checking;
  await f.runner.lessons.idle();
  await f.runner.improvements.idle();
  expect(fetchWhileCriteria).toBe(false);
  expect(
    f.git.calls.filter(
      (call) => call.method === "improvement.fetchTip" && call.args[0] === f.appRepository,
    ).length,
  ).toBeGreaterThan(fetchesBefore);
});

it("起動時の後始末は、同じ clone の Git の操作を他の操作と重ねない", async () => {
  prepare();
  insertImprovementRow({
    id: "landed-check",
    repositoryPath: f.home,
    createdAt: 1,
    appliedCommit: "0000000000000000000000000000000000000000",
  });
  let entered = 0;
  let gateOpen = false;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.git.before("improvement.fetchTip", async (repositoryPath: string) => {
    if (repositoryPath !== f.home) return;
    entered++;
    if (!gateOpen) await gate;
  });
  const recovering = f.runner.improvements.recover();
  await vi.waitFor(() => expect(entered).toBe(1), { interval: 1 });
  const checking = f.runner.improvements.rebase.checkTips();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  expect(entered).toBe(1);
  gateOpen = true;
  release();
  await recovering;
  await checking;
  await f.runner.improvements.idle();
  expect(entered).toBeGreaterThan(1);
});
