import { mkdirSync, mkdtempSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { expect, it } from "vite-plus/test";
import { err, ok, type Result } from "neverthrow";
import type { SelfUpdateGit } from "../domain/self-update-ports";
import type { SelfUpdateResponse, SelfUpdateSupervisor } from "../domain/self-update-ports";
import type { SelfUpdateWorktree } from "../domain/self-update-ports";
import { createUpdateGate } from "../../../../shared/settings/update-gate";
import { selfUpdateFailureWaitMs } from "../domain/self-update-plan";
import { createRunnerIdleCheck, type RunnerIdleDeps } from "../../../app";
import { createSelfUpdate } from "./self-update";
import { createAiActivity, withAiActivity } from "../../conversation/domain/ai-activity";
import { startBackup } from "./backup";
import { createImprovementQueue } from "../../flow/usecase/improvement-queue";
import { createTaskCategoryClassifier } from "../../conversation/usecase/classify-task-categories";
import { parseTimelineOps } from "../../../../shared/progress/timeline-replay";
import type {
  AgentOutput,
  AgentPort,
  AgentSession,
  OpenParams,
} from "../../conversation/domain/agent-port";
import { ConversationRuntime } from "../../conversation/usecase/runtime";
import { AsyncQueue } from "../../../../shared/async-queue";
import type { AgentScript } from "../../../../shared/agent-script";
import { ulid } from "ulid";
import {
  createTempHome,
  openMigratedDatabase,
  removeTempHome,
  createAutoUpdateSettings,
  createUpdateResultStore,
  SqliteConversationStore,
  createImageStore,
  ScriptedAgent,
  noUsageWindows,
  turnEnd,
  createMergeApprovalStore,
  createSelfUpdateWorktree,
} from "../../../../test/self-update-fixture";
import { createMergeApproval } from "../../conversation/usecase/merge-approval";
import { createPrMerge } from "../../conversation/usecase/pr-merge";
import { createLessonRound } from "../../flow/usecase/lesson-round";
import { TimelineReports } from "../../conversation/usecase/timeline-reports";

const FROM = "1".repeat(40);
const TARGET = "2".repeat(40);
const OTHER = "3".repeat(40);
const MINUTE = 60_000;

function createClock() {
  let now = 1_000_000;
  const timers = new Map<() => unknown, number>();
  return {
    clock: {
      now: () => now,
      setTimeout: (callback: () => unknown, delay: number) => {
        timers.set(callback, now + delay);
        return () => {
          timers.delete(callback);
        };
      },
    },
    setNow(value: number) {
      now = value;
    },
    async advance(ms: number) {
      now += ms;
      for (const [callback, at] of timers) {
        if (at > now) continue;
        timers.delete(callback);
        await callback();
      }
    },
    timerCount: () => timers.size,
  };
}

function fakeGit(initial: Partial<FakeGitState> = {}) {
  const calls: string[] = [];
  const state: FakeGitState = {
    branch: "main",
    currentBranch: "main",
    trackedChanges: false,
    fetched: true,
    localTip: FROM,
    originTip: TARGET,
    relations: new Set([`${FROM}->${TARGET}`, `HEAD->${TARGET}`]),
    verify: { ok: true },
    dependencyChanged: false,
    ...initial,
  };
  const git: SelfUpdateGit = {
    async defaultBranch(repo) {
      calls.push(`defaultBranch:${repo}`);
      return state.branch;
    },
    async currentBranch(repo) {
      calls.push(`currentBranch:${repo}`);
      return state.currentBranch;
    },
    async hasTrackedChanges(repo) {
      calls.push(`hasTrackedChanges:${repo}`);
      return state.trackedChanges;
    },
    async fetchOrigin(repo, branch) {
      calls.push(`fetchOrigin:${repo}:${branch}`);
      return state.fetched;
    },
    async tip(_repo, ref) {
      calls.push(`tip:${ref}`);
      if (ref.includes("refs/remotes/")) return state.originTip;
      return state.localTip;
    },
    async isAncestor(_repo, ancestor, descendant) {
      calls.push(`isAncestor:${ancestor}->${descendant}`);
      return state.relations.has(`${ancestor}->${descendant}`);
    },
    async dependencyDefinitionChanged(_repo, from, target) {
      calls.push(`dependencyDefinitionChanged:${from}->${target}`);
      return state.dependencyChanged;
    },
    async verifySwitchable(_repo, branch, target) {
      calls.push(`verifySwitchable:${branch}->${target}`);
      return state.verify;
    },
  };
  return { git, state, calls };
}

type FakeGitState = {
  branch: string;
  currentBranch: string | null;
  trackedChanges: boolean;
  fetched: boolean;
  localTip: string | null;
  originTip: string | null;
  relations: Set<string>;
  verify: { ok: true } | { ok: false; reason: string };
  dependencyChanged: boolean;
};

function fakeWorktree(prepare: SelfUpdateWorktree["prepare"] = async () => ({ ok: true })) {
  const calls: string[] = [];
  const worktree: SelfUpdateWorktree = {
    async cleanupLeftover() {
      calls.push("cleanupLeftover");
    },
    async prepare(input) {
      calls.push(`prepare:${input.from}->${input.target}`);
      return prepare(input);
    },
    async cleanup() {
      calls.push("cleanup");
    },
  };
  return { worktree, calls };
}

function fakeSupervisor(response: SelfUpdateResponse = "accepted") {
  const requests: { from: string; target: string }[] = [];
  const state = { response };
  const supervisor: SelfUpdateSupervisor = {
    async request(input) {
      requests.push(input);
      return state.response;
    },
  };
  return { supervisor, requests, state };
}

function setup(
  options: {
    git?: Partial<FakeGitState>;
    prepare?: SelfUpdateWorktree["prepare"];
    response?: SelfUpdateResponse;
    runningCommit?: string | null;
    idle?: Partial<Omit<RunnerIdleDeps, "sqlite">>;
  } = {},
) {
  const home = createTempHome();
  const database = openMigratedDatabase(home);
  database.sqlite.pragma("foreign_keys = OFF");
  database.sqlite
    .prepare(
      "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES (?, ?, ?, ?, ?)",
    )
    .run("p", "確認", home, "main", "w");
  const clock = createClock();
  const gate = createUpdateGate();
  const git = fakeGit(options.git);
  const worktree = fakeWorktree(options.prepare);
  const supervisor = fakeSupervisor(options.response);
  const result = createUpdateResultStore(home);
  const logs: { message: string; level: string }[] = [];
  const memory = {
    runtimeBusy: false,
    completeCount: 0,
    classifierBusy: false,
    backupBusy: false,
    improvementQueueBusy: false,
    mergeApprovalBusy: false,
    lessonRoundBusy: false,
  };
  const idle = createRunnerIdleCheck({
    sqlite: database.sqlite,
    runtimeBusy: options.idle?.runtimeBusy ?? (() => memory.runtimeBusy),
    completeCount: options.idle?.completeCount ?? (() => memory.completeCount),
    classifierBusy: options.idle?.classifierBusy ?? (() => memory.classifierBusy),
    backupBusy: options.idle?.backupBusy ?? (() => memory.backupBusy),
    improvementQueueBusy: options.idle?.improvementQueueBusy ?? (() => memory.improvementQueueBusy),
    mergeApprovalBusy: options.idle?.mergeApprovalBusy ?? (() => memory.mergeApprovalBusy),
    lessonRoundBusy: options.idle?.lessonRoundBusy ?? (() => memory.lessonRoundBusy),
  });
  const update = createSelfUpdate({
    clock: clock.clock,
    repository: home,
    runningCommit: options.runningCommit === undefined ? FROM : options.runningCommit,
    intervalMinutes: () => createAutoUpdateSettings(database.sqlite).intervalMinutes(),
    gate,
    isIdle: idle,
    git: git.git,
    worktree: worktree.worktree,
    supervisor: supervisor.supervisor,
    result,
    log: (message, level = "info") => logs.push({ message, level }),
  });
  return {
    home,
    database,
    clock,
    gate,
    git,
    worktree,
    supervisor,
    result,
    logs,
    memory,
    idle,
    update,
    async cleanup() {
      await update.stop();
      database.close();
      removeTempHome(home);
    },
  };
}

it("起動直後には確認せず、起動から 30 分後に最初の確認をし、そのあとは前の確認が終わってから 30 分ごとに確かめる", async () => {
  const f = setup({ git: { localTip: FROM, originTip: FROM, relations: new Set() } });
  try {
    f.update.start();
    expect(f.git.calls).toEqual([]);
    await f.clock.advance(30 * MINUTE - 1);
    expect(f.git.calls).toEqual([]);
    await f.clock.advance(1);
    const afterFirst = f.git.calls.length;
    expect(afterFirst).toBeGreaterThan(0);
    await f.clock.advance(30 * MINUTE - 1);
    expect(f.git.calls.length).toBe(afterFirst);
    await f.clock.advance(1);
    expect(f.git.calls.length).toBeGreaterThan(afterFirst);
  } finally {
    await f.cleanup();
  }
});

it("設定を変えると、次に確認を予約するときから新しい間隔を使う", async () => {
  const f = setup({ git: { localTip: FROM, originTip: FROM, relations: new Set() } });
  try {
    f.database.sqlite
      .prepare("INSERT INTO settings (key, value) VALUES ('auto_update_interval_minutes', ?)")
      .run("10");
    f.update.start();
    f.database.sqlite
      .prepare("UPDATE settings SET value = ? WHERE key = 'auto_update_interval_minutes'")
      .run("20");
    await f.clock.advance(10 * MINUTE);
    const afterFirst = f.git.calls.length;
    expect(afterFirst).toBeGreaterThan(0);
    await f.clock.advance(19 * MINUTE);
    expect(f.git.calls.length).toBe(afterFirst);
    await f.clock.advance(1 * MINUTE);
    expect(f.git.calls.length).toBeGreaterThan(afterFirst);
  } finally {
    await f.cleanup();
  }
});

it("差があり、AI とアプリの作業がすべて止まっていれば、ゲートを取って準備し、親に更新を依頼する", async () => {
  const f = setup();
  try {
    await f.update.checkNow();
    expect(f.worktree.calls).toContain(`prepare:${FROM}->${TARGET}`);
    expect(f.git.calls).toContain(`verifySwitchable:main->${TARGET}`);
    expect(f.supervisor.requests).toEqual([{ from: FROM, target: TARGET }]);
    expect(f.gate.isActive()).toBe(true);
    expect(f.result.read()).toBeUndefined();
  } finally {
    await f.cleanup();
  }
});

it("動いている版が分からず、差も無いときは準備しない", async () => {
  const unknown = setup({ runningCommit: null });
  try {
    await unknown.update.checkNow();
    expect(unknown.git.calls).toEqual([]);
    expect(unknown.supervisor.requests).toEqual([]);
    expect(unknown.gate.isActive()).toBe(false);
  } finally {
    await unknown.cleanup();
  }
  const same = setup({ git: { localTip: FROM, originTip: FROM, relations: new Set() } });
  try {
    await same.update.checkNow();
    expect(same.worktree.calls.filter((call) => call.startsWith("prepare"))).toEqual([]);
    expect(same.gate.isActive()).toBe(false);
  } finally {
    await same.cleanup();
  }
});

it("既定ブランチでない・追跡しているファイルに変更がある・分かれているときは更新せず、差があるときだけ理由をログに出す", async () => {
  const cases: {
    name: string;
    git: Partial<FakeGitState>;
    reason: string | null;
  }[] = [
    {
      name: "別のブランチで差がある",
      git: { currentBranch: "work", localTip: FROM, originTip: TARGET },
      reason: "既定ブランチで動いていないので、自動の更新をしません。",
    },
    {
      name: "別のブランチで差が無い",
      git: { currentBranch: "work", localTip: FROM, originTip: FROM, relations: new Set() },
      reason: null,
    },
    {
      name: "追跡しているファイルに変更があり差がある",
      git: { trackedChanges: true },
      reason: "追跡しているファイルに変更があるので、自動の更新をしません。",
    },
    {
      name: "追跡しているファイルに変更があり差が無い",
      git: { trackedChanges: true, localTip: FROM, originTip: FROM, relations: new Set() },
      reason: null,
    },
    {
      name: "既定ブランチと origin が分かれている",
      git: {
        localTip: OTHER,
        originTip: TARGET,
        relations: new Set([`HEAD->${TARGET}`]),
      },
      reason: "既定ブランチと origin の既定ブランチが分かれているので、自動の更新をしません。",
    },
  ];
  for (const testCase of cases) {
    const f = setup({ git: testCase.git });
    try {
      await f.update.checkNow();
      expect(f.worktree.calls.filter((call) => call.startsWith("prepare"))).toEqual([]);
      expect(f.supervisor.requests).toEqual([]);
      expect(f.gate.isActive()).toBe(false);
      expect(
        f.logs.map((entry) => entry.message).filter((message) => message === testCase.reason),
      ).toEqual(testCase.reason === null ? [] : [testCase.reason]);
    } finally {
      await f.cleanup();
    }
  }
});

it("origin を取得できなければ手元の既定ブランチで判断する", async () => {
  const advanced = setup({
    git: {
      fetched: false,
      localTip: TARGET,
      originTip: OTHER,
      relations: new Set([`${FROM}->${TARGET}`, `HEAD->${TARGET}`]),
    },
  });
  try {
    await advanced.update.checkNow();
    expect(advanced.supervisor.requests).toEqual([{ from: FROM, target: TARGET }]);
  } finally {
    await advanced.cleanup();
  }
  const same = setup({
    git: {
      fetched: false,
      localTip: FROM,
      originTip: TARGET,
      relations: new Set([`${FROM}->${TARGET}`, `HEAD->${TARGET}`]),
    },
  });
  try {
    await same.update.checkNow();
    expect(same.supervisor.requests).toEqual([]);
  } finally {
    await same.cleanup();
  }
});

it("対象が動いている版か HEAD の子孫でなければ更新せず、理由をログに出す", async () => {
  const notDescendant = setup({
    runningCommit: OTHER,
    git: {
      localTip: FROM,
      originTip: TARGET,
      relations: new Set([`${FROM}->${TARGET}`, `HEAD->${TARGET}`]),
    },
  });
  try {
    await notDescendant.update.checkNow();
    expect(notDescendant.supervisor.requests).toEqual([]);
    expect(notDescendant.logs.map((entry) => entry.message)).toContain(
      "最新の既定ブランチが動いている版の子孫ではないので、自動の更新をしません。",
    );
  } finally {
    await notDescendant.cleanup();
  }
  const notHeadDescendant = setup({
    git: { relations: new Set([`${FROM}->${TARGET}`]) },
  });
  try {
    await notHeadDescendant.update.checkNow();
    expect(notHeadDescendant.supervisor.requests).toEqual([]);
    expect(notHeadDescendant.logs.map((entry) => entry.message)).toContain(
      "最新の既定ブランチが HEAD の子孫ではないので、自動の更新をしません。",
    );
  } finally {
    await notHeadDescendant.cleanup();
  }
});

it("準備に失敗したら後始末をしてゲートを外し、失敗を記録し、30 分たつか既定ブランチが進むまでやり直さない", async () => {
  let fail = true;
  const f = setup({
    prepare: async () => (fail ? { ok: false, reason: "ビルドに失敗しました" } : { ok: true }),
  });
  try {
    await f.update.checkNow();
    expect(f.gate.isActive()).toBe(false);
    expect(f.worktree.calls).toContain("cleanup");
    expect(f.result.read()).toEqual({
      target: TARGET,
      from: FROM,
      at: 1_000_000,
      reason: "ビルドに失敗しました",
    });
    expect(f.logs.map((entry) => entry.message)).toContain(
      "更新の準備に失敗しました: ビルドに失敗しました",
    );
    const preparesAfterFailure = f.worktree.calls.filter((call) =>
      call.startsWith("prepare"),
    ).length;
    await f.clock.advance(1 * MINUTE);
    await f.update.checkNow();
    expect(f.worktree.calls.filter((call) => call.startsWith("prepare")).length).toBe(
      preparesAfterFailure,
    );
    fail = false;
    await f.clock.advance(selfUpdateFailureWaitMs);
    await f.update.checkNow();
    expect(f.worktree.calls.filter((call) => call.startsWith("prepare")).length).toBe(
      preparesAfterFailure + 1,
    );
    expect(f.result.read()).toBeUndefined();
    expect(f.supervisor.requests).toHaveLength(1);
  } finally {
    await f.cleanup();
  }
});

it("失敗した対象のコミットのままでも既定ブランチが進めば、記録を消して新しい対象で準備する", async () => {
  const f = setup({ prepare: async () => ({ ok: false, reason: "ビルドに失敗しました" }) });
  try {
    await f.update.checkNow();
    expect(f.result.read()?.target).toBe(TARGET);
    f.git.state.localTip = FROM;
    f.git.state.originTip = OTHER;
    f.git.state.relations = new Set([`${FROM}->${OTHER}`, `HEAD->${OTHER}`]);
    await f.clock.advance(1 * MINUTE);
    await f.update.checkNow();
    expect(f.supervisor.requests).toEqual([]);
    expect(f.result.read()?.target).toBe(OTHER);
    expect(f.worktree.calls.filter((call) => call.startsWith("prepare")).at(-1)).toBe(
      `prepare:${FROM}->${OTHER}`,
    );
  } finally {
    await f.cleanup();
  }
});

it("切り替える前に開発者の編集があれば、子を止めずに後始末をしてゲートを外す", async () => {
  const f = setup({
    git: {
      verify: { ok: false, reason: "追跡しているファイルに変更があるので、切り替えをやめます。" },
    },
  });
  try {
    await f.update.checkNow();
    expect(f.supervisor.requests).toEqual([]);
    expect(f.worktree.calls).toContain("cleanup");
    expect(f.gate.isActive()).toBe(false);
    expect(f.result.read()).toBeUndefined();
    expect(f.logs.map((entry) => entry.message)).toContain(
      "追跡しているファイルに変更があるので、切り替えをやめます。",
    );
  } finally {
    await f.cleanup();
  }
});

it.each(["denied", "unavailable"] as const)(
  "親が更新を受け付けなければ（%s）後始末をしてゲートを外す",
  async (response) => {
    const f = setup({ response });
    try {
      await f.update.checkNow();
      expect(f.worktree.calls).toContain("cleanup");
      expect(f.gate.isActive()).toBe(false);
      expect(f.result.read()).toBeUndefined();
    } finally {
      await f.cleanup();
    }
  },
);

function insertConversation(
  f: ReturnType<typeof setup>,
  id: string,
  options: { runState?: string; backgroundTasks?: number; projectId?: string; stage?: string } = {},
) {
  f.database.sqlite
    .prepare(
      "INSERT INTO conversations (id, project_id, kind, cwd, run_state, background_tasks, stage, stage_manual) VALUES (?, ?, 'chat', ?, ?, ?, ?, 0)",
    )
    .run(
      id,
      options.projectId ?? "p",
      f.home,
      options.runState ?? "idle",
      options.backgroundTasks ?? 0,
      options.stage ?? null,
    );
}

async function expectNotPrepared(f: ReturnType<typeof setup>) {
  await f.update.checkNow();
  expect(f.worktree.calls.filter((call) => call.startsWith("prepare"))).toEqual([]);
  expect(f.supervisor.requests).toEqual([]);
  expect(f.gate.isActive()).toBe(false);
}

const dbBusyCases: { name: string; setup: (f: ReturnType<typeof setup>) => void }[] = [
  {
    name: "会話の AI が作業中",
    setup: (f) => insertConversation(f, "c1", { runState: "working" }),
  },
  {
    name: "会話にバックグラウンドのタスクがある",
    setup: (f) => insertConversation(f, "c1", { backgroundTasks: 1 }),
  },
  {
    name: "改善案の回が動いている",
    setup: (f) =>
      f.database.sqlite
        .prepare("INSERT INTO settings (key, value) VALUES ('improvement_state', ?)")
        .run(JSON.stringify({ running: true })),
  },
  {
    name: "改善案の反映が動いている",
    setup: (f) =>
      f.database.sqlite
        .prepare(
          "INSERT INTO improvement_apply_runs (id, state, item_ids, failures, created_at) VALUES ('r1', 'applying', '[]', '[]', 1)",
        )
        .run(),
  },
  {
    name: "改善案の反映の返信が動いている",
    setup: (f) =>
      f.database.sqlite
        .prepare(
          "INSERT INTO improvement_apply_runs (id, state, item_ids, failures, replying_since, created_at) VALUES ('r1', 'failed', '[]', '[]', 1, 1)",
        )
        .run(),
  },
  {
    name: "改善案のコメントの返信が動いている",
    setup: (f) =>
      f.database.sqlite
        .prepare(
          "INSERT INTO improvement_items (id, improvement_id, path, state, replying_since, created_at, updated_at) VALUES ('i1', 'x', 'a.ts', 'open', 1, 1, 1)",
        )
        .run(),
  },
  {
    name: "マージ承認のマージが処理中",
    setup: (f) =>
      f.database.sqlite
        .prepare(
          "INSERT INTO conversation_merge_approvals (conversation_id, worktree_id, branch, \"commit\", issues, created_at, merging_started_at) VALUES ('c1', 'w1', 'b', 'abc', '[]', 1, 1)",
        )
        .run(),
  },
  {
    name: "マージ待ちの列に並んでいる",
    setup: (f) =>
      f.database.sqlite
        .prepare(
          "INSERT INTO conversation_merge_queue (conversation_id, queued_at, auto_merges) VALUES ('c1', 1, 0)",
        )
        .run(),
  },
  {
    name: "マージ待ちの列で衝突を解いている",
    setup: (f) =>
      f.database.sqlite
        .prepare(
          "INSERT INTO conversation_merge_queue (conversation_id, resolving_since, auto_merges) VALUES ('c1', 1, 0)",
        )
        .run(),
  },
  {
    name: "PR の自動マージが PR を作成中",
    setup: (f) =>
      f.database.sqlite
        .prepare(
          "INSERT INTO conversation_pr_merges (conversation_id, state, created_at) VALUES ('c1', 'creating', 1)",
        )
        .run(),
  },
  {
    name: "PR の自動マージが CI 失敗を修正中",
    setup: (f) =>
      f.database.sqlite
        .prepare(
          "INSERT INTO conversation_pr_merges (conversation_id, state, created_at) VALUES ('c1', 'fixing', 1)",
        )
        .run(),
  },
  {
    name: "PR の自動マージがマージ中",
    setup: (f) =>
      f.database.sqlite
        .prepare(
          "INSERT INTO conversation_pr_merges (conversation_id, state, created_at) VALUES ('c1', 'merging', 1)",
        )
        .run(),
  },
];

it.each(dbBusyCases)("$name のあいだは更新の準備を始めない", async ({ setup: prepare }) => {
  const f = setup();
  try {
    prepare(f);
    await expectNotPrepared(f);
  } finally {
    await f.cleanup();
  }
});

it("PR の自動マージが CI や人間の判断を待っているだけなら、更新の準備を始める", async () => {
  for (const state of ["waiting_ci", "waiting_human"]) {
    const f = setup();
    try {
      f.database.sqlite
        .prepare(
          "INSERT INTO conversation_pr_merges (conversation_id, state, created_at) VALUES ('c1', ?, 1)",
        )
        .run(state);
      await f.update.checkNow();
      expect(f.supervisor.requests).toEqual([{ from: FROM, target: TARGET }]);
    } finally {
      await f.cleanup();
    }
  }
});

it.each(["waiting_answer", "waiting_permission"] as const)(
  "回答待ちか許可待ちの会話だけがあるときは更新の準備を始める",
  async (runState) => {
    const f = setup();
    try {
      insertConversation(f, "c1", { runState });
      await f.update.checkNow();
      expect(f.supervisor.requests).toEqual([{ from: FROM, target: TARGET }]);
    } finally {
      await f.cleanup();
    }
  },
);

it("解除したプロジェクトの会話や解除したプロジェクトの作業中は止まっていないと扱わない", async () => {
  const f = setup();
  try {
    f.database.sqlite.prepare("UPDATE projects SET removed_at = 1 WHERE id = 'p'").run();
    insertConversation(f, "c1", { runState: "working" });
    await f.update.checkNow();
    expect(f.supervisor.requests).toEqual([{ from: FROM, target: TARGET }]);
  } finally {
    await f.cleanup();
  }
});

it("会話の外の 1 回きりの AI 呼び出しが動いているあいだは準備せず、終わると準備する", async () => {
  const activity = createAiActivity();
  let release = () => {};
  const agent: AgentPort = {
    open: () => {
      throw new Error("unused");
    },
    fork: async () => ok({ sessionId: "s" }),
    complete: () =>
      new Promise((resolve) => {
        release = () =>
          resolve(
            ok({
              text: "",
              model: null,
              usage: {
                inputTokens: 0,
                outputTokens: 0,
                cacheCreationInputTokens: 0,
                cacheReadInputTokens: 0,
              },
              finishReason: null,
            }),
          );
      }),
    commands: async () => ok([]),
    models: async () => ok({ models: [], apiProviders: [] }),
  };
  const tracked = withAiActivity(agent, activity);
  const f = setup({ idle: { completeCount: () => activity.count() } });
  try {
    const pending = tracked.complete({} as never);
    expect(activity.count()).toBe(1);
    await expectNotPrepared(f);
    release();
    await pending;
    await f.update.checkNow();
    expect(f.supervisor.requests).toHaveLength(1);
  } finally {
    await f.cleanup();
  }
});

it("バックアップの実行中は準備せず、終わると準備する", async () => {
  let backup: ReturnType<typeof startBackup> | undefined;
  const f = setup({ idle: { backupBusy: () => backup?.busy() ?? false } });
  try {
    let releaseWrite = () => {};
    let writeStarted = () => {};
    const started = new Promise<void>((resolve) => {
      writeStarted = resolve;
    });
    backup = startBackup(
      {
        prepare() {},
        newest: () => undefined,
        write: () => {
          writeStarted();
          return new Promise<void>((resolve) => {
            releaseWrite = resolve;
          });
        },
        prune: async () => {},
        retentionDays: () => 3,
        record() {},
      },
      f.clock.clock,
      { startedAt: f.clock.clock.now() },
    );
    await started;
    expect(backup.busy()).toBe(true);
    await expectNotPrepared(f);
    releaseWrite();
    await backup.stop();
    expect(backup.busy()).toBe(false);
    await f.update.checkNow();
    expect(f.supervisor.requests).toHaveLength(1);
  } finally {
    await f.cleanup();
  }
});

it("タスクの分類の回が動いているあいだは準備せず、終わると準備する", async () => {
  let classifier: ReturnType<typeof createTaskCategoryClassifier> | undefined;
  const f = setup({ idle: { classifierBusy: () => classifier?.busy() ?? false } });
  try {
    const plan = {
      id: "c1",
      kind: "chat" as const,
      agent: "claude" as const,
      apiProvider: "default" as const,
      selectedModel: null,
      journal: [
        {
          at: 1,
          toolUseId: "plan",
          ops: parseTimelineOps([{ op: "add", id: "a", title: "調べる", status: "completed" }]),
        },
      ],
    };
    let completeStarted = () => {};
    const started = new Promise<void>((resolve) => {
      completeStarted = resolve;
    });
    classifier = createTaskCategoryClassifier({
      repo: {
        read: () => ({ conversations: [plan], saved: new Map() }),
        valid: () => true,
        save: () => {},
      },
      agent: {
        complete: (params) => {
          completeStarted();
          return new Promise((resolve) => {
            params.signal?.addEventListener("abort", () => resolve({ ok: false } as never), {
              once: true,
            });
          }) as never;
        },
      },
      clock: f.clock.clock,
      gate: f.gate,
      log: () => {},
    });
    classifier.start();
    await started;
    expect(classifier.busy()).toBe(true);
    await expectNotPrepared(f);
    await classifier.stop();
    expect(classifier.busy()).toBe(false);
    await f.update.checkNow();
    expect(f.supervisor.requests).toHaveLength(1);
  } finally {
    await f.cleanup();
  }
});

it("改善案のキューが動いているあいだは準備せず、終わると準備する", async () => {
  let queue: ReturnType<typeof createImprovementQueue> | undefined;
  const f = setup({ idle: { improvementQueueBusy: () => queue?.busy() ?? false } });
  try {
    queue = createImprovementQueue(() => {}, { gate: f.gate, clock: f.clock.clock });
    let releaseJob = () => {};
    const running = queue.enqueue(
      () =>
        new Promise<void>((resolve) => {
          releaseJob = resolve;
        }),
    );
    expect(queue.busy()).toBe(true);
    await expectNotPrepared(f);
    releaseJob();
    await running;
    expect(queue.busy()).toBe(false);
    await f.update.checkNow();
    expect(f.supervisor.requests).toHaveLength(1);
  } finally {
    await f.cleanup();
  }
});

it("ランナーの実行がターンの途中や受理済みの作業で動いているあいだは準備しない", async () => {
  let runtime: ConversationRuntime | undefined;
  const f = setup({ idle: { runtimeBusy: () => runtime?.busy() ?? false } });
  try {
    const store = new SqliteConversationStore(f.database.sqlite, join(f.home, "state"));
    const images = createImageStore(f.database.sqlite, () => f.clock.clock.now());
    const agent = new ScriptedAgent({ rules: [], fallback: [{ hold: true }] });
    runtime = new ConversationRuntime({
      store,
      agent,
      images,
      clock: f.clock.clock,
      id: ulid,
      uuid: randomUUID,
      log: () => {},
      notice: () => {},
    });
    const started = await runtime.start({
      projectId: "p",
      kind: "chat",
      title: "会話",
      cwd: f.home,
      message: "待って",
    });
    expect(started.isOk()).toBe(true);
    const id = started._unsafeUnwrap().conversationId;
    for (let i = 0; i < 5 && !runtime.busy(); i += 1) await Promise.resolve();
    expect(runtime.busy()).toBe(true);
    await expectNotPrepared(f);
    await runtime.shutdown();
    runtime = undefined;
    f.database.sqlite
      .prepare("UPDATE conversations SET run_state = 'stopped' WHERE id = ?")
      .run(id);
    await f.update.checkNow();
    expect(f.supervisor.requests).toHaveLength(1);
  } finally {
    await runtime?.shutdown();
    await f.cleanup();
  }
});

it("受理済みでまだ始まっていない操作があるあいだは準備しない", async () => {
  let runtime: ConversationRuntime | undefined;
  const f = setup({ idle: { runtimeBusy: () => runtime?.busy() ?? false } });
  try {
    const store = new SqliteConversationStore(f.database.sqlite, join(f.home, "state"));
    const images = createImageStore(f.database.sqlite, () => f.clock.clock.now());
    const agent = new ScriptedAgent({ rules: [], fallback: [{ hold: true }] });
    runtime = new ConversationRuntime({
      store,
      agent,
      images,
      clock: f.clock.clock,
      id: ulid,
      uuid: randomUUID,
      log: () => {},
      notice: () => {},
    });
    const id = (
      await runtime.start({
        projectId: "p",
        kind: "chat",
        title: "会話",
        cwd: f.home,
      })
    )._unsafeUnwrap().conversationId;
    expect(runtime.busy()).toBe(false);
    let releaseOperation = () => {};
    const operation = runtime.serial(
      id,
      () =>
        new Promise<Result<undefined, never>>((resolve) => {
          releaseOperation = () => resolve(ok(undefined));
        }),
    );
    expect(runtime.busy()).toBe(true);
    await expectNotPrepared(f);
    releaseOperation();
    await operation;
    expect(runtime.busy()).toBe(false);
    const leave = runtime.enterPendingWork();
    expect(runtime.busy()).toBe(true);
    await expectNotPrepared(f);
    leave();
    await runtime.shutdown();
    runtime = undefined;
    await f.update.checkNow();
    expect(f.supervisor.requests).toHaveLength(1);
  } finally {
    await runtime?.shutdown();
    await f.cleanup();
  }
});

class ControlledAgent extends ScriptedAgent {
  readonly outputs: AsyncQueue<AgentOutput>[] = [];
  activeWork = false;
  interruptWait: Promise<void> | undefined;
  constructor() {
    super({ rules: [] });
  }
  override open(params: OpenParams): AgentSession {
    this.opened.push(params);
    const output = new AsyncQueue<AgentOutput>();
    this.outputs.push(output);
    return {
      output,
      send: () => {},
      stopBackgroundTasks: () => Promise.resolve(),
      interrupt: async () => {
        if (this.interruptWait) await this.interruptWait;
      },
      close: () => output.close(),
      commands: () => Promise.resolve([]),
      usageWindows: noUsageWindows,
      hasActiveWork: () => this.activeWork,
    };
  }
}

function createRuntime(f: ReturnType<typeof setup>, agent: AgentPort) {
  const store = new SqliteConversationStore(f.database.sqlite, join(f.home, "state"));
  const images = createImageStore(f.database.sqlite, () => f.clock.clock.now());
  return new ConversationRuntime({
    store,
    agent,
    images,
    clock: f.clock.clock,
    id: ulid,
    uuid: randomUUID,
    log: () => {},
    notice: () => {},
  });
}

async function waitFor(predicate: () => boolean) {
  for (let i = 0; i < 100 && !predicate(); i += 1)
    await new Promise((resolve) => setImmediate(resolve));
  expect(predicate()).toBe(true);
}

const waitingQuestions = [{ question: "方針", header: "方針", options: [], multi_select: false }];

function waitingScript(state: "waiting_answer" | "waiting_permission"): AgentScript {
  return {
    rules: [
      {
        match: "^確認$",
        steps:
          state === "waiting_answer"
            ? [{ ask: waitingQuestions }]
            : [{ permission: { tool_name: "Bash", input: {} } }],
      },
    ],
  };
}

it.each(["waiting_answer", "waiting_permission"] as const)(
  "%s の会話だけがあるときは更新の準備を始める",
  async (state) => {
    let runtime: ConversationRuntime | undefined;
    const f = setup({ idle: { runtimeBusy: () => runtime?.busy() ?? false } });
    try {
      runtime = createRuntime(f, new ScriptedAgent(waitingScript(state)));
      const id = (
        await runtime.start({
          projectId: "p",
          kind: "chat",
          title: "会話",
          cwd: f.home,
          message: "確認",
        })
      )._unsafeUnwrap().conversationId;
      await waitFor(() => runtime!.store.get(id)?.runState === state);
      expect(runtime.busy()).toBe(false);
      await f.update.checkNow();
      expect(f.supervisor.requests).toEqual([{ from: FROM, target: TARGET }]);
    } finally {
      await runtime?.shutdown();
      await f.cleanup();
    }
  },
);

it("裏のタスクが残っている待ちの会話は、止まっていないと扱う", async () => {
  let runtime: ConversationRuntime | undefined;
  const f = setup({ idle: { runtimeBusy: () => runtime?.busy() ?? false } });
  try {
    runtime = createRuntime(
      f,
      new ScriptedAgent({
        rules: [
          {
            match: "^裏で聞く$",
            steps: [{ background: "t1", tool_use_id: "tool-1" }, { ask: waitingQuestions }],
          },
        ],
      }),
    );
    const id = (
      await runtime.start({
        projectId: "p",
        kind: "chat",
        title: "会話",
        cwd: f.home,
        message: "裏で聞く",
      })
    )._unsafeUnwrap().conversationId;
    await waitFor(
      () =>
        runtime!.store.get(id)?.runState === "waiting_answer" &&
        runtime!.store.get(id)?.backgroundTasks === 1,
    );
    expect(runtime.busy()).toBe(true);
    await expectNotPrepared(f);
  } finally {
    await runtime?.shutdown();
    await f.cleanup();
  }
});

it("指示なしで SDK が始めた番が動いているあいだは止まっていないと扱い、番が終わると準備する", async () => {
  let runtime: ConversationRuntime | undefined;
  const f = setup({ idle: { runtimeBusy: () => runtime?.busy() ?? false } });
  try {
    runtime = createRuntime(
      f,
      new ScriptedAgent({
        rules: [
          {
            match: "^裏で調べる$",
            steps: [{ text: "結果待ちです" }, { background: "t1" }, { end: "success" }],
            after_background: [{ text: "結果を読みました" }, { end: "success" }],
          },
        ],
      }),
    );
    const id = (
      await runtime.start({
        projectId: "p",
        kind: "chat",
        title: "会話",
        cwd: f.home,
        message: "裏で調べる",
      })
    )._unsafeUnwrap().conversationId;
    await waitFor(
      () =>
        runtime!.store.get(id)?.runState === "idle" &&
        runtime!.store.get(id)?.backgroundTasks === 1,
    );
    let busyDuringSdkTurn: boolean | undefined;
    runtime.subscribe((signal) => {
      if (
        signal.type === "event" &&
        signal.event.type === "assistant_text" &&
        signal.event.payload.text === "結果を読みました"
      )
        busyDuringSdkTurn = runtime!.busy();
    });
    const agent = runtime.options.agent as ScriptedAgent;
    agent.finishBackground("t1");
    await waitFor(
      () => runtime!.store.events(id).filter((event) => event.type === "turn_end").length === 2,
    );
    expect(busyDuringSdkTurn).toBe(true);
    expect(runtime.busy()).toBe(false);
    await f.update.checkNow();
    expect(f.supervisor.requests).toEqual([{ from: FROM, target: TARGET }]);
  } finally {
    await runtime?.shutdown();
    await f.cleanup();
  }
});

it("セッションが作業中と返しているあいだは準備せず、作業が終わると準備する", async () => {
  let runtime: ConversationRuntime | undefined;
  const f = setup({ idle: { runtimeBusy: () => runtime?.busy() ?? false } });
  try {
    const agent = new ControlledAgent();
    runtime = createRuntime(f, agent);
    const id = (
      await runtime.start({
        projectId: "p",
        kind: "chat",
        title: "会話",
        cwd: f.home,
        message: "作業",
      })
    )._unsafeUnwrap().conversationId;
    agent.outputs[0]!.push(turnEnd("success"));
    await waitFor(() => runtime!.store.get(id)?.runState === "idle" && !runtime!.busy());
    agent.activeWork = true;
    expect(runtime.busy()).toBe(true);
    await expectNotPrepared(f);
    agent.activeWork = false;
    expect(runtime.busy()).toBe(false);
    await f.update.checkNow();
    expect(f.supervisor.requests).toEqual([{ from: FROM, target: TARGET }]);
  } finally {
    await runtime?.shutdown();
    await f.cleanup();
  }
});

it("裏のタスクが残っているあいだは準備せず、タスクが片付くと準備する", async () => {
  let runtime: ConversationRuntime | undefined;
  const f = setup({ idle: { runtimeBusy: () => runtime?.busy() ?? false } });
  try {
    runtime = createRuntime(
      f,
      new ScriptedAgent({
        rules: [
          {
            match: "^裏で待つ$",
            steps: [{ background: "t1", tool_use_id: "tool-1" }, { end: "success" }],
          },
        ],
      }),
    );
    const id = (
      await runtime.start({
        projectId: "p",
        kind: "chat",
        title: "会話",
        cwd: f.home,
        message: "裏で待つ",
      })
    )._unsafeUnwrap().conversationId;
    await waitFor(
      () =>
        runtime!.store.get(id)?.runState === "idle" &&
        runtime!.store.get(id)?.backgroundTasks === 1,
    );
    expect(runtime.busy()).toBe(true);
    await expectNotPrepared(f);
    const agent = runtime.options.agent as ScriptedAgent;
    agent.finishBackground("t1");
    await waitFor(() => !runtime!.busy());
    await f.clock.advance(60_000);
    expect(runtime.busy()).toBe(false);
    await f.update.checkNow();
    expect(f.supervisor.requests).toEqual([{ from: FROM, target: TARGET }]);
  } finally {
    await runtime?.shutdown();
    await f.cleanup();
  }
});

it("受理済みでまだ配達していない指示があるあいだは準備せず、配達が終わると準備する", async () => {
  let runtime: ConversationRuntime | undefined;
  const f = setup({ idle: { runtimeBusy: () => runtime?.busy() ?? false } });
  try {
    const agent = new ControlledAgent();
    runtime = createRuntime(f, agent);
    const id = (
      await runtime.start({
        projectId: "p",
        kind: "chat",
        title: "会話",
        cwd: f.home,
        message: "最初",
      })
    )._unsafeUnwrap().conversationId;
    agent.outputs[0]!.push(turnEnd("success"));
    await waitFor(() => runtime!.store.get(id)?.runState === "idle" && !runtime!.busy());
    let releaseInterrupt = () => {};
    agent.interruptWait = new Promise<void>((resolve) => {
      releaseInterrupt = resolve;
    });
    const delivered = await runtime.deliver(
      id,
      { text: "次", images: [], origin: "developer" },
      undefined,
      { afterAcceptance: true, interrupt: true },
    );
    expect(delivered._unsafeUnwrap()).toEqual({ result: "queued", queuedId: expect.any(String) });
    expect(runtime.busy()).toBe(true);
    await expectNotPrepared(f);
    releaseInterrupt();
    await runtime.drainAcceptedDeliveries();
    agent.outputs[1]!.push(turnEnd("success"));
    await waitFor(() => runtime!.store.get(id)?.runState === "idle" && !runtime!.busy());
    expect(runtime.busy()).toBe(false);
    await f.update.checkNow();
    expect(f.supervisor.requests).toEqual([{ from: FROM, target: TARGET }]);
  } finally {
    await runtime?.shutdown();
    await f.cleanup();
  }
});

it("マージの列を処理しているあいだは準備せず、終わると準備する", async () => {
  let mergeApproval: ReturnType<typeof createMergeApproval> | undefined;
  const f = setup({ idle: { mergeApprovalBusy: () => mergeApproval?.busy() ?? false } });
  try {
    seedMergeQueue(f);
    let releaseHead = () => {};
    const head = new Promise<void>((resolve) => {
      releaseHead = resolve;
    });
    let headCalled = () => {};
    const headStarted = new Promise<void>((resolve) => {
      headCalled = resolve;
    });
    const mergeGit = {
      worktreeHead: async () => {
        headCalled();
        await head;
        return err("stop");
      },
    } as never;
    mergeApproval = createMergeApproval({
      runtime: mergeRuntime(),
      store: createMergeApprovalStore(f.database.sqlite),
      git: mergeGit,
      ghIssues: { close: async (numbers) => ({ closed: [...numbers], failed: [] }) },
      now: () => f.clock.clock.now(),
      clock: f.clock.clock,
      gate: f.gate,
      log: () => {},
    });
    mergeApproval.recover();
    await headStarted;
    expect(mergeApproval.busy()).toBe(true);
    await expectNotPrepared(f);
    releaseHead();
    await mergeApproval.idle();
    expect(mergeApproval.busy()).toBe(false);
    await f.update.checkNow();
    expect(f.supervisor.requests).toHaveLength(1);
  } finally {
    mergeApproval?.stop();
    await f.cleanup();
  }
});

function seedMergeQueue(f: ReturnType<typeof setup>) {
  insertConversation(f, "c1", { runState: "idle", stage: "merge_approval" });
  f.database.sqlite
    .prepare("UPDATE conversations SET worktree_id = 'w1', title = '題名' WHERE id = 'c1'")
    .run();
  f.database.sqlite
    .prepare(
      "INSERT INTO worktrees (id, project_id, path, branch, origin) VALUES ('w1', 'p', ?, 'b', 'user')",
    )
    .run(f.home);
  f.database.sqlite
    .prepare(
      "INSERT INTO conversation_merge_approvals (conversation_id, worktree_id, branch, \"commit\", issues, created_at) VALUES ('c1', 'w1', 'b', 'abc', '[]', 1)",
    )
    .run();
  f.database.sqlite
    .prepare(
      "INSERT INTO conversation_merge_queue (conversation_id, queued_at, auto_merges) VALUES ('c1', 1, 0)",
    )
    .run();
}

function mergeRuntime() {
  return {
    partsChanged: () => {},
    sendApplicationMessage: async () => ok({ result: "delivered" } as never),
    notifyChildMerged: async () => {},
  } as never;
}

it("マージの列の続きはゲート中は始めず、ゲートが外れたあとに 1 分でやり直す", async () => {
  let mergeApproval: ReturnType<typeof createMergeApproval> | undefined;
  const f = setup({ idle: { mergeApprovalBusy: () => mergeApproval?.busy() ?? false } });
  try {
    seedMergeQueue(f);
    const calls: string[] = [];
    const mergeGit = {
      worktreeHead: async () => {
        calls.push("worktreeHead");
        return err("stop");
      },
    } as never;
    mergeApproval = createMergeApproval({
      runtime: mergeRuntime(),
      store: createMergeApprovalStore(f.database.sqlite),
      git: mergeGit,
      ghIssues: { close: async (numbers) => ({ closed: [...numbers], failed: [] }) },
      now: () => f.clock.clock.now(),
      clock: f.clock.clock,
      gate: f.gate,
      log: () => {},
    });
    expect(f.gate.tryAcquire(() => true)).toBe(true);
    mergeApproval.recover();
    await f.clock.advance(MINUTE);
    expect(calls).toEqual([]);
    f.gate.release();
    await f.clock.advance(MINUTE);
    for (let i = 0; i < 5 && calls.length === 0; i += 1) await Promise.resolve();
    expect(calls).toEqual(["worktreeHead"]);
    await mergeApproval.idle();
  } finally {
    mergeApproval?.stop();
    await f.cleanup();
  }
});

it("PR の自動マージの続きはゲート中は始めず、ゲートが外れたあとに 1 分でやり直す", async () => {
  const f = setup();
  try {
    const calls: string[] = [];
    const prMerge = createPrMerge({
      runtime: {} as never,
      store: {
        prMerge: (id: string) => {
          calls.push(id);
          return null;
        },
      } as never,
      git: {} as never,
      gh: {} as never,
      ghIssues: { close: async (numbers) => ({ closed: [...numbers], failed: [] }) },
      now: () => f.clock.clock.now(),
      clock: f.clock.clock,
      gate: f.gate,
      log: () => {},
    });
    expect(f.gate.tryAcquire(() => true)).toBe(true);
    await prMerge.process("c1", "check");
    expect(calls).toEqual([]);
    await f.clock.advance(MINUTE);
    expect(calls).toEqual([]);
    f.gate.release();
    await f.clock.advance(MINUTE);
    for (let i = 0; i < 5 && calls.length === 0; i += 1) await Promise.resolve();
    expect(calls).toEqual(["c1"]);
    prMerge.stop();
  } finally {
    await f.cleanup();
  }
});

it("タスクの分類の回はゲート中は始めず、ゲートが外れたあとに 1 分でやり直す", async () => {
  const f = setup();
  try {
    const calls: string[] = [];
    const plan = {
      id: "c1",
      kind: "chat" as const,
      agent: "claude" as const,
      apiProvider: "default" as const,
      selectedModel: null,
      journal: [
        {
          at: 1,
          toolUseId: "plan",
          ops: parseTimelineOps([{ op: "add", id: "a", title: "調べる", status: "completed" }]),
        },
      ],
    };
    const classifier = createTaskCategoryClassifier({
      repo: {
        read: () => ({ conversations: [plan], saved: new Map() }),
        valid: () => true,
        save: () => {},
      },
      agent: {
        complete: () => {
          calls.push("complete");
          return Promise.resolve(err({ message: "stop" }) as never);
        },
      },
      clock: f.clock.clock,
      gate: f.gate,
      log: () => {},
    });
    expect(f.gate.tryAcquire(() => true)).toBe(true);
    classifier.start();
    await f.clock.advance(MINUTE);
    expect(calls).toEqual([]);
    await f.clock.advance(MINUTE);
    expect(calls).toEqual([]);
    f.gate.release();
    await f.clock.advance(MINUTE);
    for (let i = 0; i < 5 && calls.length === 0; i += 1) await Promise.resolve();
    expect(calls).toEqual(["complete"]);
    await classifier.stop();
  } finally {
    await f.cleanup();
  }
});

it("教訓の回はゲート中は始めず、ゲートが外れたあとに 1 分でやり直す", async () => {
  const f = setup();
  try {
    const proposals: number[] = [];
    const states: unknown[] = [];
    const repo = {
      state: () => ({
        lastStartedAt: null,
        lastFinishedAt: null,
        lastKind: null,
        lastFullStartedAt: null,
        running: false,
        lastError: null,
        progress: null,
        criteriaCheckedAt: null,
        retry: null,
      }),
      writeState: (state: unknown) => states.push(state),
      enabled: () => true,
      unread: () => [],
      retryWaiting: () => [],
      pending: () => [],
      lessons: () => [],
      hasHigh: () => false,
      conversationIds: () => [],
      transaction: <T>(fn: () => T) => fn(),
      apply: () => [],
      retryItems: () => [],
      activeProjectIds: () => new Set<string>(),
      personalConfigured: () => true,
      harnessAvailable: () => true,
      roundPickLimit: () => false,
      setRoundPickLimit: () => {},
      lessonUpdatedAt: () => new Map<string, number>(),
    } as never;
    const lessons = createLessonRound({
      repo,
      clock: f.clock.clock,
      agent: {
        complete: async () =>
          ok({
            text: "",
            model: null,
            usage: {
              inputTokens: 0,
              outputTokens: 0,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
            },
            finishReason: null,
          }),
      } as never,
      log: () => {},
      changed: () => {},
      propose: async () => {
        proposals.push(1);
        return null;
      },
      gate: f.gate,
    });
    expect(f.gate.tryAcquire(() => true)).toBe(true);
    lessons.start();
    await f.clock.advance(MINUTE);
    expect(proposals).toEqual([]);
    f.gate.release();
    await f.clock.advance(MINUTE);
    for (let i = 0; i < 5 && proposals.length === 0; i += 1) await Promise.resolve();
    expect(proposals).toEqual([1]);
    await lessons.stop();
  } finally {
    await f.cleanup();
  }
});

it("改善案のキューはゲート中は始めず、ゲートが外れたあとに 1 分でやり直す", async () => {
  const f = setup();
  try {
    const jobs: string[] = [];
    const queue = createImprovementQueue(() => {}, { gate: f.gate, clock: f.clock.clock });
    expect(f.gate.tryAcquire(() => true)).toBe(true);
    const running = queue.enqueue(async () => {
      jobs.push("job");
    });
    await f.clock.advance(MINUTE);
    expect(jobs).toEqual([]);
    await f.clock.advance(MINUTE);
    expect(jobs).toEqual([]);
    f.gate.release();
    await f.clock.advance(MINUTE);
    await running;
    expect(jobs).toEqual(["job"]);
  } finally {
    await f.cleanup();
  }
});

it("定期レポートの生成はゲート中は始めず、ゲートが外れたあとに 1 分でやり直す", async () => {
  const f = setup();
  try {
    const calls: string[] = [];
    const conversation = {
      id: "c1",
      agent: "claude" as const,
      apiProvider: null,
      projectId: "p",
      closedAt: null,
      runState: "working",
      lastSeq: 10,
    };
    const events = [
      {
        seq: 1,
        type: "user_message",
        payload: { text: "指示", images: [], origin: "developer" },
      },
      {
        seq: 2,
        type: "assistant_text",
        payload: { text: "応答", parent_tool_use_id: null },
      },
    ];
    const store = {
      readTimelineSnapshot: (run: (reader: unknown) => unknown) =>
        run({
          get: () => conversation,
          latestTimelineReport: () => ({
            savedAt: null,
            throughSeq: null,
            text: null,
            recap: null,
          }),
          reportTitle: () => "題名",
          timelinePlan: () => [],
          events: () => events,
        }),
      get: () => conversation,
      projectOptions: () => ({
        agent: "claude",
        apiProvider: null,
        model: null,
        permissionMode: "bypassPermissions",
      }),
      saveTimelineReport: () => true,
    } as never;
    const reports = new TimelineReports("c1", "claude", 0, {
      store,
      agent: {
        complete: async () => {
          calls.push("complete");
          return ok({
            text: "",
            model: null,
            usage: {
              inputTokens: 0,
              outputTokens: 0,
              cacheCreationInputTokens: 0,
              cacheReadInputTokens: 0,
            },
            finishReason: null,
          });
        },
      },
      clock: f.clock.clock,
      changed: () => {},
      failed: () => {},
      gate: f.gate,
    });
    expect(f.gate.tryAcquire(() => true)).toBe(true);
    reports.record(events as never, new Set());
    await f.clock.advance(3 * MINUTE);
    expect(calls).toEqual([]);
    await f.clock.advance(MINUTE);
    expect(calls).toEqual([]);
    f.gate.release();
    await f.clock.advance(MINUTE);
    for (let i = 0; i < 5 && calls.length === 0; i += 1) await Promise.resolve();
    expect(calls).toEqual(["complete"]);
    reports.close();
  } finally {
    await f.cleanup();
  }
});

it("利用枠の戻りの再開はゲート中は始めず、ゲートが外れたあとに 1 分でやり直す", async () => {
  const f = setup();
  try {
    const store = new SqliteConversationStore(f.database.sqlite, join(f.home, "state"));
    const images = createImageStore(f.database.sqlite, () => f.clock.clock.now());
    const agent = new ScriptedAgent({ rules: [], fallback: [{ hold: true }] });
    const runtime = new ConversationRuntime({
      store,
      agent,
      images,
      clock: f.clock.clock,
      id: ulid,
      uuid: randomUUID,
      log: () => {},
      notice: () => {},
      updateGate: f.gate,
    });
    const resetsAt = f.clock.clock.now() + 10_000;
    f.database.sqlite
      .prepare(
        "INSERT INTO conversations (id, project_id, kind, cwd, run_state, resets_at, session_id) VALUES ('c1', 'p', 'chat', ?, 'usage_limited', ?, 'session-1')",
      )
      .run(f.home, resetsAt);
    expect(f.gate.tryAcquire(() => true)).toBe(true);
    runtime.scheduleUsageResume("c1");
    await f.clock.advance(resetsAt + 60_000 - f.clock.clock.now());
    expect(agent.opened).toEqual([]);
    await f.clock.advance(MINUTE);
    expect(agent.opened).toEqual([]);
    f.gate.release();
    await f.clock.advance(MINUTE);
    for (let i = 0; i < 5 && agent.opened.length === 0; i += 1) await Promise.resolve();
    expect(agent.opened).toHaveLength(1);
    await runtime.shutdown();
  } finally {
    await f.cleanup();
  }
});

it("依存の定義が変わっていなければ node_modules をリンクしてビルドし、アプリの node_modules/.bin を PATH から外し、MANTRA_BUILD_OUT_DIR を渡さない", async () => {
  const root = mkdtempSync(join(tmpdir(), "mantra-worktree-"));
  const originalPath = process.env.PATH;
  const originalBuildOutDir = process.env.MANTRA_BUILD_OUT_DIR;
  try {
    process.env.PATH = "/app/node_modules/.bin:/usr/bin";
    process.env.MANTRA_BUILD_OUT_DIR = ".mantra-prod/dist";
    mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
    const calls: { command: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const worktree = createSelfUpdateWorktree({
      appBin: "/app/node_modules/.bin",
      gitRun: async (_repo, args) => {
        if (args[0] === "worktree" && args[1] === "add") mkdirSync(args[3]!, { recursive: true });
        return { ok: true, stdout: "", stderr: "" };
      },
      run: async (command, args, options) => {
        calls.push({ command, args, env: options.env });
        if (command === "vp" && args[0] === "build") {
          mkdirSync(join(options.cwd, "dist", "server"), { recursive: true });
          writeFileSync(join(options.cwd, "dist", "server", "update.js"), "new");
        }
        return { code: 0 };
      },
    });

    const result = await worktree.prepare({
      repository: root,
      from: FROM,
      target: TARGET,
      dependenciesChanged: false,
      signal: new AbortController().signal,
    });

    expect(result).toEqual({ ok: true });
    expect(calls.map(({ command, args }) => [command, ...args])).toEqual([["vp", "build"]]);
    expect(calls[0]!.env.PATH).toBe("/usr/bin");
    expect(calls[0]!.env.MANTRA_BUILD_OUT_DIR).toBeUndefined();
    expect(existsSync(join(root, ".mantra-update", "new", "dist", "server", "update.js"))).toBe(
      true,
    );
    expect(existsSync(join(root, ".mantra-update", "new", "node_modules"))).toBe(false);
    expect(existsSync(join(root, "dist"))).toBe(false);
    await worktree.cleanup(root);
  } finally {
    process.env.PATH = originalPath;
    if (originalBuildOutDir === undefined) delete process.env.MANTRA_BUILD_OUT_DIR;
    else process.env.MANTRA_BUILD_OUT_DIR = originalBuildOutDir;
    rmSync(root, { recursive: true, force: true });
  }
});

it("依存の定義が変わっていれば一時の作業場所でインストールし、node_modules も次の場所へ移す", async () => {
  const root = mkdtempSync(join(tmpdir(), "mantra-worktree-"));
  const originalPath = process.env.PATH;
  try {
    process.env.PATH = "/app/node_modules/.bin:/usr/bin";
    const calls: string[] = [];
    const worktree = createSelfUpdateWorktree({
      appBin: "/app/node_modules/.bin",
      gitRun: async (_repo, args) => {
        if (args[0] === "worktree" && args[1] === "add") mkdirSync(args[3]!, { recursive: true });
        return { ok: true, stdout: "", stderr: "" };
      },
      run: async (command, args, options) => {
        calls.push([command, ...args].join(" "));
        if (command === "vp" && args[0] === "install") {
          mkdirSync(join(options.cwd, "node_modules", "pkg"), { recursive: true });
          writeFileSync(join(options.cwd, "node_modules", "pkg", "index.js"), "new");
        }
        if (command === "vp" && args[0] === "build") {
          mkdirSync(join(options.cwd, "dist"), { recursive: true });
          writeFileSync(join(options.cwd, "dist", "update.js"), "new");
        }
        return { code: 0 };
      },
    });

    const result = await worktree.prepare({
      repository: root,
      from: FROM,
      target: TARGET,
      dependenciesChanged: true,
      signal: new AbortController().signal,
    });

    expect(result).toEqual({ ok: true });
    expect(calls).toEqual(["vp install", "vp build"]);
    expect(existsSync(join(root, ".mantra-update", "new", "dist", "update.js"))).toBe(true);
    expect(existsSync(join(root, ".mantra-update", "new", "node_modules", "pkg", "index.js"))).toBe(
      true,
    );
    await worktree.cleanup(root);
  } finally {
    process.env.PATH = originalPath;
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([true, false])(
  "準備のコマンドは終了の合図で止まり、終わるのを待つ (依存の定義が変わった=%s)",
  async (dependenciesChanged) => {
    const root = mkdtempSync(join(tmpdir(), "mantra-worktree-"));
    const originalPath = process.env.PATH;
    try {
      process.env.PATH = "/app/node_modules/.bin:/usr/bin";
      let aborted = false;
      let commandStarted = () => {};
      const started = new Promise<void>((resolve) => {
        commandStarted = resolve;
      });
      let releaseCommand = () => {};
      const worktree = createSelfUpdateWorktree({
        appBin: "/app/node_modules/.bin",
        gitRun: async (_repo, args) => {
          if (args[0] === "worktree" && args[1] === "add") mkdirSync(args[3]!, { recursive: true });
          return { ok: true, stdout: "", stderr: "" };
        },
        run: async (_command, _args, options) => {
          commandStarted();
          return new Promise((resolve) => {
            options.signal.addEventListener(
              "abort",
              () => {
                aborted = true;
                releaseCommand = () => resolve({ code: null, error: "aborted" });
              },
              { once: true },
            );
          });
        },
      });
      const controller = new AbortController();
      const preparing = worktree.prepare({
        repository: root,
        from: FROM,
        target: TARGET,
        dependenciesChanged,
        signal: controller.signal,
      });
      await started;
      controller.abort();
      expect(aborted).toBe(true);
      let settled = false;
      void preparing.then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);
      releaseCommand();
      expect(await preparing).toEqual({
        ok: false,
        reason: "ランナーの終了で準備を止めました。",
      });
      await worktree.cleanup(root);
    } finally {
      process.env.PATH = originalPath;
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it("起動の後始末では old を残し、次の準備の前に old も消す", async () => {
  const root = mkdtempSync(join(tmpdir(), "mantra-worktree-"));
  try {
    const base = join(root, ".mantra-update");
    mkdirSync(join(base, "old", "dist"), { recursive: true });
    writeFileSync(join(base, "old", "dist", "marker.txt"), "old");
    mkdirSync(join(base, "new", "dist"), { recursive: true });
    writeFileSync(join(base, "new", "dist", "marker.txt"), "new");
    mkdirSync(join(base, "worktree"), { recursive: true });
    writeFileSync(join(base, "worktree", "marker.txt"), "worktree");
    const worktree = createSelfUpdateWorktree({
      appBin: "/app/node_modules/.bin",
      gitRun: async (_repo, args) => {
        if (args[0] === "worktree" && args[1] === "add") mkdirSync(args[3]!, { recursive: true });
        return { ok: true, stdout: "", stderr: "" };
      },
      run: async (_command, args, options) => {
        if (args[0] === "build") {
          mkdirSync(join(options.cwd, "dist"), { recursive: true });
          writeFileSync(join(options.cwd, "dist", "update.js"), "new");
        }
        return { code: 0 };
      },
    });
    await worktree.cleanupLeftover(root);
    expect(existsSync(join(base, "old", "dist", "marker.txt"))).toBe(true);
    expect(existsSync(join(base, "new"))).toBe(false);
    expect(existsSync(join(base, "worktree"))).toBe(false);

    const result = await worktree.prepare({
      repository: root,
      from: FROM,
      target: TARGET,
      dependenciesChanged: false,
      signal: new AbortController().signal,
    });
    expect(result).toEqual({ ok: true });
    expect(existsSync(join(base, "old"))).toBe(false);
    expect(existsSync(join(base, "new", "dist", "update.js"))).toBe(true);
    await worktree.cleanup(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("一時の作業場所を作れなければ準備に失敗し、次の場所を残さない", async () => {
  const root = mkdtempSync(join(tmpdir(), "mantra-worktree-"));
  try {
    const worktree = createSelfUpdateWorktree({
      appBin: "/app/node_modules/.bin",
      gitRun: async (_repo, args) =>
        args[0] === "worktree" && args[1] === "add"
          ? { ok: false, stdout: "", stderr: "fatal: cannot create\n" }
          : { ok: true, stdout: "", stderr: "" },
      run: async () => ({ code: 0 }),
    });
    const result = await worktree.prepare({
      repository: root,
      from: FROM,
      target: TARGET,
      dependenciesChanged: false,
      signal: new AbortController().signal,
    });
    expect(result).toEqual({
      ok: false,
      reason: "一時の作業場所を作れませんでした: fatal: cannot create",
    });
    expect(existsSync(join(root, ".mantra-update", "new"))).toBe(false);
    await worktree.cleanup(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("依存のインストールに失敗したら準備に失敗し、次の場所を残さない", async () => {
  const root = mkdtempSync(join(tmpdir(), "mantra-worktree-"));
  try {
    const calls: string[] = [];
    const worktree = createSelfUpdateWorktree({
      appBin: "/app/node_modules/.bin",
      gitRun: async (_repo, args) => {
        if (args[0] === "worktree" && args[1] === "add") mkdirSync(args[3]!, { recursive: true });
        return { ok: true, stdout: "", stderr: "" };
      },
      run: async (command, args) => {
        calls.push([command, ...args].join(" "));
        return { code: 1, stderr: "install failed\n" };
      },
    });
    const result = await worktree.prepare({
      repository: root,
      from: FROM,
      target: TARGET,
      dependenciesChanged: true,
      signal: new AbortController().signal,
    });
    expect(result).toEqual({
      ok: false,
      reason: "依存のインストールに失敗しました: install failed",
    });
    expect(calls).toEqual(["vp install"]);
    expect(existsSync(join(root, ".mantra-update", "new"))).toBe(false);
    await worktree.cleanup(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("ビルドに失敗したら準備に失敗し、次の場所を残さない", async () => {
  const root = mkdtempSync(join(tmpdir(), "mantra-worktree-"));
  try {
    const calls: string[] = [];
    const worktree = createSelfUpdateWorktree({
      appBin: "/app/node_modules/.bin",
      gitRun: async (_repo, args) => {
        if (args[0] === "worktree" && args[1] === "add") mkdirSync(args[3]!, { recursive: true });
        return { ok: true, stdout: "", stderr: "" };
      },
      run: async (command, args) => {
        calls.push([command, ...args].join(" "));
        return { code: 1, stderr: "build failed\n" };
      },
    });
    const result = await worktree.prepare({
      repository: root,
      from: FROM,
      target: TARGET,
      dependenciesChanged: false,
      signal: new AbortController().signal,
    });
    expect(result).toEqual({ ok: false, reason: "ビルドに失敗しました: build failed" });
    expect(calls).toEqual(["vp build"]);
    expect(existsSync(join(root, ".mantra-update", "new"))).toBe(false);
    await worktree.cleanup(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("ランナーの終了では準備を止め、終わるのを待ってから終わる", async () => {
  let releasePrepare = () => {};
  let aborted = false;
  let prepareStarted = () => {};
  const started = new Promise<void>((resolve) => {
    prepareStarted = resolve;
  });
  const f = setup({
    prepare: ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            releasePrepare = () =>
              resolve({ ok: false, reason: "ランナーの終了で準備を止めました。" });
          },
          { once: true },
        );
        prepareStarted();
      }),
  });
  try {
    const checking = f.update.checkNow();
    await started;
    let stopped = false;
    const stopping = f.update.stop().then(() => {
      stopped = true;
    });
    expect(aborted).toBe(true);
    await Promise.resolve();
    expect(stopped).toBe(false);
    releasePrepare();
    await stopping;
    expect(stopped).toBe(true);
    await checking;
  } finally {
    await f.cleanup();
  }
});
