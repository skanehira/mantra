import { err } from "neverthrow";
import { mergeInProgressMessage, mergeQueuedMessage } from "../shared/conversation/merge-status";
import { createLessonRound } from "./modules/flow/usecase/lesson-round";
import { createLessonRepository } from "./modules/flow/adapter/lesson-repository";
import { createImprovementRepository } from "./modules/flow/adapter/improvement-repository";
import { createImprovementGit } from "./modules/flow/adapter/improvement-git";
import { createImprovementHandler } from "./modules/flow/adapter/improvement-handler";
import { createImprovementProposals } from "./modules/flow/usecase/improvement-proposals";
import { createImprovementApply } from "./modules/flow/usecase/apply-improvement";
import { createImprovementComments } from "./modules/flow/usecase/improvement-comments";
import { createImprovementItems } from "./modules/flow/usecase/improvement-items";
import { createImprovementActions } from "./modules/flow/usecase/improvement-actions";
import { registerImprovementTools } from "./modules/flow/adapter/improvement-tools";
import { registerReviewFindingsTool } from "./modules/flow/adapter/review-findings-tool";
import { createImprovementReader } from "../shared/improvements/read-repository";
import { appGuide } from "./modules/conversation/domain/app-guide";
import { createImprovementFailureChat } from "./modules/flow/usecase/improvement-failure-chat";
import { createImprovementQueue } from "./modules/flow/usecase/improvement-queue";
import { createImprovementRebase } from "./modules/flow/usecase/improvement-rebase";
import { createImprovementSession } from "./modules/flow/usecase/improvement-session";
import { createImprovementWorkspace } from "./modules/flow/usecase/improvement-workspace";
import { createImprovementMigration } from "./modules/flow/usecase/improvement-migration";
import { createImprovementSerializer } from "./modules/flow/usecase/improvement-serializer";
import { createImprovementGitHub } from "./modules/flow/adapter/improvement-github";
import { inspectHarnessDiff } from "./modules/flow/usecase/inspect-harness-diff";
import { createHarnessBuild } from "./modules/flow/adapter/harness-build";
import type { HarnessBuild } from "./modules/flow/domain/harness-build-port";
import { createTimelineMcp } from "./modules/conversation/adapter/timeline-mcp";
import { registerTimelineTools } from "./modules/conversation/adapter/timeline-tools";
import { registerHistoryTools } from "./modules/conversation/adapter/history-tools";
import { timelineInstructions } from "./modules/conversation/domain/timeline-instructions";
import { historyInstructions } from "./modules/conversation/domain/history-instructions";
import { endsPartialReply } from "../shared/events";
import { createStockSender } from "./modules/stock/adapter/dependencies";
import {
  proposeThreadFinish,
  threadFinishRefusal,
} from "./modules/stock/usecase/propose-thread-finish";
import { stopProject } from "./modules/flow/usecase/stop-project";
import { createRunnerGitPorts, type RunnerGitPorts } from "./git-ports";
import { CommandCache } from "./modules/conversation/adapter/command-cache";
import { stageInstructions } from "./modules/conversation/domain/stage-instructions";
import { threadGuidance } from "./modules/stock/domain/thread-guidance";
import { registerStageTool } from "./modules/conversation/adapter/stage-tool";
import { createWorktreeChanges } from "./modules/conversation/adapter/worktree-changes";
import {
  implementationInstructions,
  skillCommandName,
} from "./modules/conversation/domain/implementation-request";
import { registerImplementationTool } from "./modules/conversation/adapter/implementation-tool";
import { createImplementationStore } from "./modules/conversation/adapter/implementation-store";
import { createImplementationGit } from "./modules/conversation/adapter/implementation-git";
import { registerCreateConversationTool } from "./modules/conversation/adapter/create-conversation-tool";
import { registerListCreatedConversationsTool } from "./modules/conversation/adapter/list-created-conversations-tool";
import { createConversationCreationStore } from "./modules/conversation/adapter/conversation-creation-store";
import { createSqlitePullRequestStore } from "./modules/pull-request/adapter/sqlite-pull-request-store";
import { createGhPullRequests } from "./modules/pull-request/adapter/gh-pull-requests";
import { registerPullRequestTool } from "./modules/pull-request/adapter/pull-request-tool";
import { createWatchPullRequests } from "./modules/pull-request/usecase/watch-pull-requests";
import { createMergeApprovalStore } from "./modules/conversation/adapter/merge-approval-store";
import { createMergeGit } from "./modules/conversation/adapter/merge-git";
import { createGhIssues } from "./modules/pull-request/adapter/gh-issues";
import { createMergeApproval } from "./modules/conversation/usecase/merge-approval";
import { createPrMergeStore } from "./modules/conversation/adapter/pr-merge-store";
import { createPrMerge } from "./modules/conversation/usecase/pr-merge";
import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { createGitCli, createWorktreeGit } from "../shared/workspace/git-cli";
import { scriptedCliHistories } from "./modules/conversation/adapter/scripted-cli-history";
import { CliSessionImports } from "./modules/conversation/usecase/import-cli-session";
import type { CliHistoryPort } from "./modules/conversation/usecase/cli-history-port";
import type { FixedAgent } from "../shared/agent";
import { homedir } from "node:os";
import { createHarnessSource } from "./modules/settings/adapter/harness-source";
import { harnessInstructions } from "./modules/settings/domain/harness-instructions";
import { ulid } from "ulid";
import type { OpenedDatabase } from "../shared/db/open";
import type { Environment } from "../shared/env";
import type { Logger } from "../shared/log";
import { agentScriptSchema } from "../shared/agent-script";
import { createGhRunner } from "../shared/gh/gh-runner";
import { ConversationRuntime } from "./modules/conversation/usecase/runtime";
import type { ProjectStopPort } from "./modules/flow/domain/conversation-port";
import type { ScheduleConversationPort } from "./modules/schedule/domain/conversation-port";
import type { StockConversationPort } from "./modules/stock/domain/conversation-port";
import { restoreWorktree } from "./modules/conversation/usecase/restore-worktree";
import { createWorktreeActivity } from "../shared/workspace/sqlite-worktree-activity";
import {
  checkoutIdentity,
  directoryBirthtime,
  physicalDirectory,
  worktreeRegistrationBirthtime,
} from "../shared/workspace/git-registration";
import {
  removeEmptyOwnedWorktreeDirectory,
  reserveWorktreeDirectory,
  withWorktreeDirectory,
} from "../shared/workspace/owned-worktree-directory";
import { recover } from "./modules/conversation/usecase/recover";
import { SqliteConversationStore } from "./modules/conversation/adapter/sqlite-conversation-store";
import {
  type CompletionUsage,
  recordCompletionUsage,
  recordSessionCompletionUsage,
  recordingAgent,
} from "./modules/conversation/usecase/record-completion-usage";
import { saveCompletionUsage } from "./modules/conversation/adapter/sqlite-completion-usage";
import { AgentRouter } from "./modules/conversation/adapter/agent-router";
import { OllamaCloud } from "./modules/conversation/adapter/ollama-cloud";
import { Fireworks } from "./modules/conversation/adapter/fireworks";
import { ScriptedAgent } from "./modules/conversation/adapter/scripted-agent";
import { ClaudeAgentSdk } from "./modules/conversation/adapter/claude-agent-sdk";
import { CodexAppServer } from "./modules/conversation/adapter/codex-app-server";
import { spawnCodex } from "./modules/conversation/adapter/codex-rpc";
import { createImageStore } from "./modules/conversation/adapter/image-store";
import { ChildProcesses } from "./modules/conversation/adapter/child-processes";
import { systemClock } from "./modules/conversation/adapter/system-clock";
import type { AgentHarness, AgentPort } from "../shared/agent-port";
import { ChangeFeed } from "./modules/conversation/adapter/change-feed";
import { createIpcRoutes, type IpcExtensions } from "./modules/conversation/adapter/ipc-routes";
import { reserveRunnerSocket } from "./modules/conversation/adapter/ipc-socket";
import type { Clock } from "../shared/clock";
import { registerAskTool } from "./modules/recap/adapter/ask-tool";
import { createScheduleRepository } from "./modules/schedule/adapter/schedule-repository";
import { defaultRetentionLimits, type RetentionLimits } from "./modules/schedule/domain/retention";
import { createScheduleService } from "./modules/schedule/usecase/schedule-service";
import { registerScheduleTools } from "./modules/schedule/adapter/schedule-tools";
import { createScheduleIpcRoutes } from "./modules/schedule/adapter/ipc-routes";
import { systemTimeZone } from "../shared/schedule/occurrence";
import { editConversationInstructions } from "./modules/schedule/domain/edit-conversation";
import { questionGuidance } from "./modules/recap/domain/question-guidance";
import { TitleSummaries } from "./modules/conversation/usecase/summarize-title";
import { createTaskCategoryClassifier } from "./modules/conversation/usecase/classify-task-categories";
import { createTaskCategoryRepository } from "./modules/conversation/adapter/sqlite-task-categories";
import { createStatsAggregator } from "./modules/conversation/usecase/aggregate-stats";
import { createStatsAggregateRepository } from "./modules/conversation/adapter/sqlite-stats";
import { createUpdateGate, type UpdateGate } from "../shared/settings/update-gate";
import { createSelfUpdate, type SelfUpdate } from "./modules/settings/usecase/self-update";
import { createAutoUpdateSettings } from "./modules/settings/adapter/auto-update-settings";
import { createAiActivity, withAiActivity } from "./modules/conversation/domain/ai-activity";
import type { SelfUpdateGit } from "./modules/settings/adapter/self-update-git";
import type { SelfUpdateWorktree } from "./modules/settings/adapter/self-update-worktree";
import type { SelfUpdateSupervisor } from "./modules/settings/adapter/self-update-supervisor";
import type { UpdateResultStore } from "./modules/settings/adapter/self-update-result";

export type RunnerIdleDeps = {
  sqlite: OpenedDatabase["sqlite"];
  runtimeBusy: () => boolean;
  completeCount: () => number;
  classifierBusy: () => boolean;
  backupBusy: () => boolean;
  improvementQueueBusy: () => boolean;
  mergeApprovalBusy: () => boolean;
  lessonRoundBusy: () => boolean;
};

export function createRunnerIdleCheck(deps: RunnerIdleDeps): () => boolean {
  return () =>
    !deps.runtimeBusy() &&
    deps.completeCount() === 0 &&
    !deps.classifierBusy() &&
    !deps.backupBusy() &&
    !deps.improvementQueueBusy() &&
    !deps.mergeApprovalBusy() &&
    !deps.lessonRoundBusy() &&
    !runnerDatabaseBusy(deps.sqlite);
}

function runnerDatabaseBusy(sqlite: OpenedDatabase["sqlite"]): boolean {
  if (
    sqlite
      .prepare(
        "SELECT 1 FROM conversations c JOIN projects p ON p.id = c.project_id WHERE p.removed_at IS NULL AND (c.run_state = 'working' OR c.background_tasks >= 1) LIMIT 1",
      )
      .get()
  )
    return true;
  const stateRow = sqlite
    .prepare("SELECT value FROM settings WHERE key = 'improvement_state'")
    .get() as { value: string } | undefined;
  if (stateRow) {
    try {
      if ((JSON.parse(stateRow.value) as { running?: unknown } | null)?.running === true)
        return true;
    } catch {}
  }
  if (
    sqlite
      .prepare(
        "SELECT 1 FROM improvement_apply_runs WHERE state = 'applying' OR replying_since IS NOT NULL LIMIT 1",
      )
      .get()
  )
    return true;
  if (
    sqlite.prepare("SELECT 1 FROM improvement_items WHERE replying_since IS NOT NULL LIMIT 1").get()
  )
    return true;
  if (
    sqlite
      .prepare(
        "SELECT 1 FROM conversation_merge_approvals WHERE merging_started_at IS NOT NULL LIMIT 1",
      )
      .get()
  )
    return true;
  if (sqlite.prepare("SELECT 1 FROM conversation_merge_queue LIMIT 1").get()) return true;
  if (
    sqlite
      .prepare(
        "SELECT 1 FROM conversation_pr_merges WHERE state IN ('creating', 'fixing', 'merging') LIMIT 1",
      )
      .get()
  )
    return true;
  return false;
}

function createProjectStopPort(runtime: ConversationRuntime): ProjectStopPort {
  return {
    store: runtime.store,
    get closing() {
      return runtime.closing;
    },
    serial: (id, operation, callerCancelled, options) =>
      runtime.serial(id, operation, callerCancelled, options),
    turnRunning: (id) => runtime.turnRunning(id),
    interrupt: (id, intent) => runtime.interrupt(id, intent),
    record: (id, events, before, unchanged, beforeCommit) =>
      runtime.record(id, events, before, unchanged, beforeCommit),
    timers: runtime.timers,
  };
}

function createScheduleConversationPort(runtime: ConversationRuntime): ScheduleConversationPort {
  return {
    store: runtime.store,
    send: (id, input) => runtime.send(id, input),
    start: (input, firstInput) => runtime.start(input, firstInput),
  };
}

function createStockConversationPort(runtime: ConversationRuntime): StockConversationPort {
  return {
    store: runtime.store,
    get closing() {
      return runtime.closing;
    },
    releases: runtime.releases,
    serial: (id, operation, callerCancelled, options) =>
      runtime.serial(id, operation, callerCancelled, options),
    record: (id, events, before, unchanged, beforeCommit) =>
      runtime.record(id, events, before, unchanged, beforeCommit),
    partsChanged: (id, parts) => runtime.partsChanged(id, parts),
    restoreWorktree: (id) => runtime.restoreWorktree(id),
    deliver: (id, input, acceptance, options) => runtime.deliver(id, input, acceptance, options),
    start: (input, firstInput) => runtime.start(input, firstInput),
    runOptions: runtime.runOptions,
    options: runtime.options,
  };
}

export async function startRunnerApp(options: {
  database: OpenedDatabase;
  environment: Environment;
  log: Logger;
  agent?: AgentPort;
  cliHistories?: Record<FixedAgent, CliHistoryPort>;
  clock?: Clock;
  uuid?: () => string;
  children?: ChildProcesses;
  ipc?: IpcExtensions;
  titleAgent?: Pick<AgentPort, "complete">;
  timelineRelay?: string;
  appBin?: string;
  git?: () => RunnerGitPorts;
  improvementGithub?: ReturnType<typeof createImprovementGitHub>;
  harnessBuild?: HarnessBuild;
  appRepository?: string;
  lessonGroupSize?: number;
  timeZone?: string;
  scheduleRetention?: Partial<RetentionLimits>;
  updateGate?: UpdateGate;
  backup?: { busy(): boolean };
  selfUpdate?: {
    repository: string;
    runningCommit: string | null;
    git: SelfUpdateGit;
    worktree: SelfUpdateWorktree;
    supervisor: SelfUpdateSupervisor;
    result: UpdateResultStore;
  };
}) {
  const { environment: env, database, log } = options;
  const socket = await reserveRunnerSocket(env.socket);
  try {
    const clock = options.clock ?? systemClock;
    const updateGate = options.updateGate ?? createUpdateGate();
    const aiActivity = createAiActivity();
    const changes = new ChangeFeed(clock);
    const children =
      options.children ?? new ChildProcesses(env.directories.state, {}, options.appBin);
    const stoppedChildren = await children.cleanup();
    if (stoppedChildren.length)
      log({
        level: "info",
        component: "runner.recovery",
        message: `子プロセスを停止しました: ${stoppedChildren.join(", ")}`,
      });
    const store = new SqliteConversationStore(database.sqlite, database.directories.state);
    store.saveUsageWindows(null, "ollama-cloud");
    store.saveUsageWindows(null, "fireworks");
    for (const leftover of [
      join(env.directories.state, "harness", "repo.git"),
      join(env.directories.state, "harness", "versions"),
      join(env.directories.state, "improvements", "repos", "harness"),
    ]) {
      try {
        rmSync(leftover, { recursive: true, force: true });
      } catch (error) {
        log({
          level: "warn",
          component: "runner.recovery",
          message: `前の版のデータを消せませんでした: ${leftover}`,
          error,
        });
      }
    }
    const timelineMcp = options.timelineRelay
      ? createTimelineMcp(env.socket, options.timelineRelay, process.execPath, () =>
          randomBytes(32).toString("hex"),
        )
      : undefined;
    const appRepository = options.appRepository ?? process.cwd();
    const harnessDir = join(appRepository, "harness");
    const harnessSource = createHarnessSource(harnessDir, (message) =>
      log({ level: "warn", component: "runner.lessons", message }),
    );
    const harness = (): AgentHarness | null =>
      statSync(harnessDir, { throwIfNoEntry: false })?.isDirectory() ? { path: harnessDir } : null;
    const script =
      !options.agent && env.agent === "fake"
        ? agentScriptSchema.parse(JSON.parse(readFileSync(env.agentScript ?? "", "utf8")))
        : undefined;
    let histories =
      options.cliHistories ?? scriptedCliHistories(script?.cli_sessions ?? [], randomUUID);
    const usageRecorder = {
      id: ulid,
      now: () => clock.now(),
      save: (row: CompletionUsage, cutoff: number) => saveCompletionUsage(database.db, row, cutoff),
      failed: (error: unknown) =>
        log({
          component: "runner.agent",
          level: "warn",
          message: "アプリの AI 呼び出しの利用量を保存できませんでした。",
          error,
        }),
    };
    const agent = withAiActivity(
      recordingAgent(
        options.agent ?? (script ? new ScriptedAgent(script) : realAgents()),
        usageRecorder,
      ),
      aiActivity,
    );
    function realAgents() {
      const claude = new ClaudeAgentSdk(
        undefined,
        children.spawn,
        clock,
        (context, message, error) =>
          log({
            level: "warn",
            component: "runner.agent",
            message,
            conversation_id: context.conversationId,
            error,
          }),
        {
          ollama: new OllamaCloud({ apiKey: () => env.ollamaApiKey, clock }),
          fireworks: new Fireworks({ apiKey: () => env.fireworksApiKey, clock }),
          environment: () => process.env,
        },
      );
      const codex = new CodexAppServer({
        stateDir: env.directories.state,
        timelineMcp,
        spawn: spawnCodex(children.spawn, clock),
        clock,
        tools: () => runtime.tools.all(),
        previousDuration: (id) => store.statusLine(id)?.apiDurationMs ?? 0,
        previousUsageWindows: () => store.usageWindows("codex"),
        listHarnessFiles: (directory) => {
          try {
            return readdirSync(directory).filter((file) =>
              statSync(join(directory, file), { throwIfNoEntry: false })?.isFile(),
            );
          } catch {
            return [];
          }
        },
        warn: (context, message, error) =>
          log({
            level: "warn",
            component: "runner.agent",
            message,
            ...(context ? { conversation_id: context.conversationId } : {}),
            error,
          }),
      });
      histories = options.cliHistories ?? { claude: claude.cliHistory, codex: codex.cliHistory };
      const router: AgentRouter = new AgentRouter(claude, codex, clock);
      return router;
    }
    const imageFiles = createImageStore(database.sqlite, () => clock.now());
    const commands = new CommandCache();
    const implementationSkillCommandName = (skill: string): string =>
      skillCommandName(skill, {
        name: "harness",
        hasSkill: (name) => harnessSource.hasSkill(name),
      });
    const runtime: ConversationRuntime = new ConversationRuntime({
      store,
      agent,
      images: imageFiles,
      toolImages: imageFiles,
      clock,
      commands,
      updateGate,
      id: ulid,
      uuid: options.uuid ?? randomUUID,
      log: (context, message, error) =>
        log({
          level: error === undefined ? "info" : "error",
          component: "runner.agent",
          message,
          conversation_id: context.conversationId,
          ...(error === undefined ? {} : { error }),
        }),
      warn: (context, message, error) =>
        log({
          level: "warn",
          component: "runner.agent",
          message,
          conversation_id: context.conversationId,
          error,
        }),
      usageWindowsChanged: (windows) => changes.publish({ kind: "usage_windows", windows }),
      notice: (conversationId, message, level) => {
        changes.publish({
          kind: "notice",
          level,
          conversation_id: conversationId,
          message,
        });
        log({
          level,
          component: "runner.agent",
          conversation_id: conversationId,
          message,
        });
      },
    });
    const projectStopPort = createProjectStopPort(runtime);
    const scheduleConversationPort = createScheduleConversationPort(runtime);
    const stockConversationPort = createStockConversationPort(runtime);
    const lessonRepo = createLessonRepository(database, ulid, harnessSource, (id) =>
      runtime.turnRunning(id),
    );
    const lessonLog = (message: string, conversation_id?: string) =>
      log({ level: "warn", component: "runner.lessons", message, conversation_id });
    const improvementStop = new AbortController();
    const improvementRepo = createImprovementRepository(database);
    const improvementChanged = (id: string) =>
      changes.publish({ kind: "improvement", improvement_id: id });
    let proposals: ReturnType<typeof createImprovementProposals> | undefined;
    const lessonInstructions = (id: string) => {
      const conversation = store.get(id);
      return conversation ? runtime.runOptions.instructions(conversation) : null;
    };
    const lessons = createLessonRound({
      repo: lessonRepo,
      clock,
      agent,
      instructions: lessonInstructions,
      changed: () => changes.publish({ kind: "improvement_state" }),
      log: lessonLog,
      propose: (targets, round, step) =>
        proposals?.propose(targets, round, step) ?? Promise.resolve(null),
      groupSize: options.lessonGroupSize,
      gate: updateGate,
      hasPendingImprovements: () =>
        improvementRepo.list(["open", "adopted", "applying"]).length > 0,
    });
    const taskCategories = createTaskCategoryClassifier({
      repo: createTaskCategoryRepository(() => database),
      agent,
      clock,
      gate: updateGate,
      log: (message, error) =>
        log({ level: "warn", component: "runner.task_categories", message, error }),
    });
    const statsAggregate = createStatsAggregator({
      repo: createStatsAggregateRepository(() => database),
      clock,
      log: (message, error) => log({ level: "warn", component: "runner.stats", message, error }),
    });
    const titles = new TitleSummaries({
      store: runtime.store,
      agent: options.titleAgent
        ? {
            complete: (params) => {
              const leave = aiActivity.enter();
              const result = recordCompletionUsage(options.titleAgent!, usageRecorder)(params);
              void result.then(leave, leave);
              return result;
            },
          }
        : agent,
      clock,
      gate: updateGate,
      changed: (id) =>
        changes.publish({ kind: "conversation_parts", conversation_id: id, parts: ["title"] }),
      failure: (id, error) =>
        log({
          level: "warn",
          component: "runner.title",
          conversation_id: id,
          message: "会話の題名を要約できませんでした。",
          error,
        }),
    });
    const implementationStore = createImplementationStore(database.sqlite);
    const git = options.git?.() ?? createRunnerGitPorts();
    const restoringActivity = createWorktreeActivity(database.directories.state);
    const fetchDeadline = () => AbortSignal.timeout(5_000);
    const worktreeGit = git.implementation ?? createImplementationGit(createGitCli());
    const scheduleLog = (message: string, error?: unknown) =>
      log({ level: "warn", component: "runner.schedule", message, error });
    const schedule = createScheduleService({
      runtime: scheduleConversationPort,
      repo: createScheduleRepository(database.sqlite, {
        ...defaultRetentionLimits,
        ...options.scheduleRetention,
      }),
      models: (selected, apiProvider) => agent.models(selected, apiProvider),
      clock,
      id: ulid,
      timeZone: options.timeZone ?? systemTimeZone(),
      changed: () => changes.publish({ kind: "schedule" }),
      log: scheduleLog,
      worktree: {
        git: worktreeGit,
        activity: restoringActivity,
        now: () => clock.now(),
        id: ulid,
        fetchDeadline,
        directoryIdentity: physicalDirectory,
        reserveDirectory: reserveWorktreeDirectory,
        withDirectory: withWorktreeDirectory,
        removeEmptyDirectory: removeEmptyOwnedWorktreeDirectory,
        checkoutIdentity,
        log: scheduleLog,
      },
    });
    runtime.runOptions.registerHarness(harness);
    runtime.runOptions.registerInstructions(questionGuidance);
    runtime.runOptions.registerInstructions(stageInstructions);
    runtime.runOptions.registerInstructions(appGuide);
    runtime.runOptions.registerInstructions((conversation) =>
      implementationInstructions(conversation),
    );
    runtime.runOptions.registerInstructions(threadGuidance);
    runtime.runOptions.registerInstructions(({ agent }) => timelineInstructions(agent));
    runtime.runOptions.registerInstructions(() => historyInstructions);
    runtime.runOptions.registerInstructions((_conversation, current) =>
      harnessInstructions(current),
    );
    runtime.runOptions.registerInstructions((conversation) =>
      editConversationInstructions(schedule.repo.editTasksForConversation(conversation.id)),
    );
    runtime.runOptions.registerSystemPromptRebuild(
      (conversation) => schedule.repo.editTasksForConversation(conversation.id).length > 0,
    );
    runtime.subscribe((signal) => {
      if (signal.type === "conversationCompleted")
        lessons.conversationCompleted(signal.conversationId);
      if (
        signal.type === "turnEnded" ||
        signal.type === "stopped" ||
        (signal.type === "event" && signal.event.type === "retracted")
      )
        lessons.turnFinished(signal.conversationId);
    });
    runtime.subscribe((signal) => {
      const conversation = runtime.store.get(signal.conversationId);
      if (signal.type === "parts")
        changes.publish({
          kind: "conversation_parts",
          conversation_id: signal.conversationId,
          parts: signal.parts,
        });
      if (signal.type === "inputRecorded") titles.recorded(signal.conversationId, signal.seq);
      if (signal.type === "delta") changes.delta(signal.conversationId, signal.text);
      if (signal.type === "outputTokens")
        changes.outputTokens(signal.conversationId, signal.tokens, signal.decode);
      if (signal.type === "event" && conversation) {
        if (endsPartialReply(signal.event)) changes.discardDelta(conversation.id);
        changes.publish({
          kind: "conversation",
          conversation_id: conversation.id,
          seq: signal.event.seq,
          type: signal.event.type,
          run_state: conversation.runState,
          project_id: conversation.projectId,
        });
      }
      if (
        conversation?.kind === "thread" &&
        conversation.parentConversationId &&
        !runtime.releases.has(conversation.id) &&
        (signal.type === "runStateChanged" ||
          (signal.type === "event" &&
            signal.event.seq === 1 &&
            signal.event.type === "user_message" &&
            signal.event.payload.origin === "stock"))
      ) {
        runtime.partsChanged(conversation.parentConversationId, ["stock", "threads"]);
      }
      if (signal.type === "stopped")
        log({
          level: signal.reason === "restarted" ? "info" : "warn",
          component: signal.reason === "restarted" ? "runner.recovery" : "runner.agent",
          conversation_id: signal.conversationId,
          message: `会話が止まりました: ${signal.reason}`,
          ...(signal.reason === "api_error" && signal.detail ? { error: signal.detail } : {}),
        });
    });
    const improvementGit =
      git.improvement ??
      createImprovementGit({
        state: env.directories.state,
        home: homedir(),
        stop: improvementStop.signal,
      });
    const gh = createGhRunner(env.ghScript);
    const improvementGithub = options.improvementGithub ?? createImprovementGitHub(gh);
    const improvementQueue = createImprovementQueue(
      (message, error) => log({ level: "error", component: "runner.improvements", message, error }),
      { gate: updateGate, clock },
    );
    const improvementAsk = {
      repo: lessonRepo,
      clock,
      agent,
      log: lessonLog,
      shutdown: improvementStop.signal,
    };
    const improvementSession = createImprovementSession({
      agent,
      settings: () => lessonRepo.agentSettings(),
      enabled: () => lessonRepo.enabled(),
      clock,
      shutdown: improvementStop.signal,
      uuid: options.uuid ?? randomUUID,
      recordUsage: (entry) => recordSessionCompletionUsage(usageRecorder, entry),
    });
    const improvementRebasing = new Set<string>();
    const improvementSerializer = createImprovementSerializer();
    const improvementWorkspace = createImprovementWorkspace({
      repo: improvementRepo,
      git: improvementGit,
      github: improvementGithub,
      session: improvementSession,
      id: ulid,
      now: () => clock.now(),
      changed: improvementChanged,
      log: (message, error) =>
        log({ level: "error", component: "runner.improvements", message, error }),
      state: env.directories.state,
      appRepository,
    });
    const improvementMigration = createImprovementMigration({
      repo: improvementRepo,
      git: improvementGit,
      serializer: improvementSerializer,
      id: ulid,
      now: () => clock.now(),
      changed: improvementChanged,
      log: (message, error) =>
        log({ level: "error", component: "runner.improvements", message, error }),
    });
    proposals = createImprovementProposals({
      lessons: improvementAsk,
      session: improvementSession,
      improvements: improvementRepo,
      git: improvementGit,
      workspace: improvementWorkspace,
      serializer: improvementSerializer,
      id: ulid,
      state: env.directories.state,
      home: homedir(),
      appRepository,
      harnessAvailable: () => harnessSource.hasSkills(),
      changed: improvementChanged,
      stateChanged: () => changes.publish({ kind: "improvement_state" }),
      rebasing: improvementRebasing,
    });
    const improvementHarnessBuild =
      options.harnessBuild ?? createHarnessBuild({ stop: improvementStop.signal });
    const improvementItems = createImprovementItems({
      repo: improvementRepo,
      github: improvementGithub,
      rebasing: improvementRebasing,
      migrating: (repositoryPath) => improvementMigration.isMigrating(repositoryPath),
      now: () => clock.now(),
      changed: improvementChanged,
    });
    const improvementReader = createImprovementReader(() => database);
    const improvementActions = createImprovementActions({
      items: improvementItems,
      enabled: () => lessonRepo.enabled(),
      manual: (pickLimit) => lessons.manual(pickLimit),
      retry: () => lessons.retryRound(),
      hasPending: () => improvementRepo.list(["open", "adopted", "applying"]).length > 0,
      updateGateConflict: () => {
        const conflict = runtime.updateGateConflict();
        return conflict ? { code: "conflict", message: conflict.message } : null;
      },
      enterPendingWork: () => runtime.enterPendingWork(),
    });
    const improvementRebase = createImprovementRebase({
      repo: improvementRepo,
      git: improvementGit,
      github: improvementGithub,
      session: improvementSession,
      workspace: improvementWorkspace,
      migration: improvementMigration,
      queue: improvementQueue,
      serializer: improvementSerializer,
      clock,
      id: ulid,
      now: () => clock.now(),
      changed: improvementChanged,
      appRepository,
      log: (message, error) =>
        log({ level: "error", component: "runner.improvements", message, error }),
      rebasing: improvementRebasing,
    });
    const improvementComments = createImprovementComments({
      repo: improvementRepo,
      session: improvementSession,
      queue: improvementQueue,
      workspace: improvementWorkspace,
      serializer: improvementSerializer,
      appRepository,
      rebasing: improvementRebasing,
      migrating: (repositoryPath) => improvementMigration.isMigrating(repositoryPath),
      id: ulid,
      now: () => clock.now(),
      changed: improvementChanged,
    });
    const improvementFailureChat = createImprovementFailureChat({
      repo: improvementRepo,
      session: improvementSession,
      queue: improvementQueue,
      workspace: improvementWorkspace,
      serializer: improvementSerializer,
      appRepository,
      id: ulid,
      now: () => clock.now(),
      changed: improvementChanged,
    });
    const sleep = (milliseconds: number) =>
      new Promise<void>((resolve) => {
        clock.setTimeout(() => resolve(), milliseconds);
      });
    const improvementOps = createImprovementApply({
      repo: improvementRepo,
      git: improvementGit,
      github: improvementGithub,
      rebase: improvementRebase,
      workspace: improvementWorkspace,
      serializer: improvementSerializer,
      migration: improvementMigration,
      harnessBuild: improvementHarnessBuild,
      rebasing: improvementRebasing,
      queue: improvementQueue,
      id: ulid,
      now: () => clock.now(),
      changed: improvementChanged,
      applyChanged: () => changes.publish({ kind: "improvement_apply" }),
      inspect: (diff) => inspectHarnessDiff({ repo: lessonRepo, agent, clock }, diff),
      log: (message, error) =>
        log({ level: "error", component: "runner.improvements", message, error }),
      appRepository,
      sleep,
    });
    runtime.registerWorktreeRestorer((id) =>
      restoreWorktree(id, {
        store,
        git: git.workspace,
        activity: restoringActivity,
        now: () => clock.now(),
        id: ulid,
        wait: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
        fetchDeadline,
        changed: (ids) => {
          for (const conversationId of ids) runtime.partsChanged(conversationId, []);
        },
        log: (conversationId, message) =>
          log({
            level: "warn",
            component: "runner.worktree",
            conversation_id: conversationId,
            message,
          }),
      }),
    );
    const pullRequestStore = createSqlitePullRequestStore(database.sqlite);
    const mergeApprovalStore = createMergeApprovalStore(database.sqlite);
    const prMergeStore = createPrMergeStore(database.sqlite);
    const mergeGit = git.merge ?? createMergeGit(createGitCli(), { appBin: options.appBin });
    const ghIssues = createGhIssues(gh);
    const ghPullRequests = createGhPullRequests(gh);
    const prMerge = createPrMerge({
      runtime,
      store: prMergeStore,
      git: mergeGit,
      gh: ghPullRequests,
      ghIssues,
      now: () => clock.now(),
      clock,
      gate: updateGate,
      mergeCompleted: (conversationId) =>
        changes.publish({ kind: "merge_completed", conversation_id: conversationId }),
      log: (conversationId, message, error) =>
        log({
          level: "warn",
          component: "runner.pr_merge",
          conversation_id: conversationId,
          message,
          error,
        }),
    });
    const pullRequests = createWatchPullRequests({
      store: pullRequestStore,
      gh: ghPullRequests,
      mergeApprovals: mergeApprovalStore,
      prMerges: {
        bindPullRequest: (id, url, number) => prMerge.bindPullRequest(id, url, number),
        process: (id, trigger) => prMerge.process(id, trigger),
      },
      now: () => clock.now(),
      changed: (id) => runtime.partsChanged(id, ["pull_requests"]),
      completed: (id) => runtime.conversationCompleted(id),
      saveDoneWork: (id) => runtime.saveDoneWork(id),
      log: (message, error) =>
        log({ level: "warn", component: "runner.pull_request", message, error }),
    });
    const mergeApproval = createMergeApproval({
      runtime,
      store: mergeApprovalStore,
      git: mergeGit,
      ghIssues,
      now: () => clock.now(),
      clock,
      gate: updateGate,
      mergeCompleted: (conversationId) =>
        changes.publish({ kind: "merge_completed", conversation_id: conversationId }),
      log: (conversationId, message, error) =>
        log({
          level: "warn",
          component: "runner.merge",
          conversation_id: conversationId,
          message,
          error,
        }),
    });
    runtime.options.childMerge = {
      source: (targetId) => mergeApprovalStore.sourceConversationFor(targetId),
      pendingQuestion: (conversationId) => mergeApprovalStore.hasPendingQuestion(conversationId),
      decidedStage: (conversationId) => mergeApprovalStore.decidedStage(conversationId),
    };
    runtime.options.commandStopped = {
      pendingQuestion: (conversationId) => mergeApprovalStore.hasPendingQuestion(conversationId),
      decidedStage: (conversationId) => mergeApprovalStore.decidedStage(conversationId),
    };
    runtime.subscribe((signal) => {
      if (signal.type === "turnEnded" || signal.type === "stopped")
        void pullRequests.turnEnded(signal.conversationId).catch((error: unknown) =>
          log({
            level: "warn",
            component: "runner.pull_request",
            conversation_id: signal.conversationId,
            message: "会話の番の終わりの PR の確認に失敗しました。",
            error,
          }),
        );
    });
    runtime.subscribe((signal) => {
      if (
        signal.type !== "event" ||
        signal.event.type !== "user_message" ||
        signal.event.payload.origin !== "schedule"
      )
        return;
      const result = pullRequests.scheduleInputRecorded(signal.conversationId);
      if (result.stageChanged) runtime.partsChanged(signal.conversationId, ["stage", "merge"]);
      if (result.queueChanged) mergeApproval.notifyQueueChanged(signal.conversationId);
    });
    runtime.subscribe((signal) => {
      if (signal.type !== "inputRecorded" || signal.eventType === "resumed") return;
      const result = pullRequests.developerInputRecorded(
        signal.conversationId,
        signal.origin === undefined ? {} : { origin: signal.origin },
      );
      if (result.stageChanged) runtime.partsChanged(signal.conversationId, ["stage", "merge"]);
      if (result.parentChangedId) runtime.partsChanged(result.parentChangedId, ["stage", "merge"]);
      if (result.threadReopened) {
        runtime.partsChanged(signal.conversationId, ["threads"]);
        const parentId = runtime.store.get(signal.conversationId)?.parentConversationId;
        if (parentId) runtime.partsChanged(parentId, ["stock", "threads"]);
      }
      if (result.queueChanged) mergeApproval.notifyQueueChanged(signal.conversationId);
      if (result.prMergeContinued) {
        runtime.partsChanged(signal.conversationId, ["merge"]);
        void prMerge.process(signal.conversationId, "check");
      }
    });
    runtime.subscribe((signal) => {
      if (
        signal.type === "turnEnded" ||
        signal.type === "backgroundTasksChanged" ||
        signal.type === "stopped"
      )
        mergeApproval.wakeForConversation(signal.conversationId);
    });
    registerStageTool(runtime.tools, {
      conversation: (id) => pullRequestStore.conversation(id),
      worktree: (id) => {
        const worktree = mergeApprovalStore.worktree(id);
        return worktree
          ? { id: worktree.id, branch: worktree.branch, removedAt: worktree.removedAt }
          : null;
      },
      uncommittedChanges: git.worktreeChanges ?? createWorktreeChanges(createGitCli()),
      headCommit: (cwd) => mergeGit.worktreeHead(cwd),
      countedPullRequests: (id) => mergeApprovalStore.countedPullRequests(id),
      resolvingSince: (id) => mergeApprovalStore.queueRow(id)?.resolvingSince ?? null,
      report: (id, stage, inputAfterSeq, approval) =>
        pullRequests.reportConversationStage({
          conversationId: id,
          stage,
          inputAfterSeq,
          ...(approval ? { approval } : {}),
        }),
      changed: (id, parts) => runtime.partsChanged(id, parts ?? ["stage"]),
      queueChanged: (id) => mergeApproval.notifyQueueChanged(id),
      wakeQueue: (id) => mergeApproval.wakeForConversation(id),
      log: (conversationId, message, error) =>
        log({
          level: "warn",
          component: "runner.stage",
          conversation_id: conversationId,
          message,
          error,
        }),
    });
    const implementationGit = worktreeGit;
    const worktreeDeps = {
      runtime,
      git: implementationGit,
      activity: restoringActivity,
      now: () => clock.now(),
      id: ulid,
      fetchDeadline,
      directoryIdentity: physicalDirectory,
      reserveDirectory: reserveWorktreeDirectory,
      withDirectory: withWorktreeDirectory,
      removeEmptyDirectory: removeEmptyOwnedWorktreeDirectory,
      checkoutIdentity,
      isActiveExecution: (id: string) => runtime.activeTurnSeq(id) !== undefined,
    };
    registerImplementationTool(runtime.tools, {
      runtime,
      store: implementationStore,
      git: implementationGit,
      skillCommandName: implementationSkillCommandName,
      now: () => clock.now(),
      id: ulid,
      isActiveExecution: (id: string) => runtime.activeTurnSeq(id) !== undefined,
    });
    registerCreateConversationTool(runtime.tools, {
      ...worktreeDeps,
      store: createConversationCreationStore(database.sqlite),
    });
    registerListCreatedConversationsTool(runtime.tools, {
      list: (id) => store.createdConversations(id),
    });
    registerPullRequestTool(runtime.tools, { watch: pullRequests });
    registerReviewFindingsTool(runtime.tools, {
      conversation: (id) => {
        const conversation = store.get(id);
        return conversation ? { kind: conversation.kind } : null;
      },
    });
    registerAskTool(runtime.tools, {
      ask: (conversationId, questions) => runtime.askDeveloper(conversationId, questions),
    });
    registerTimelineTools(runtime.tools, store);
    registerHistoryTools(runtime.tools, store);
    registerScheduleTools(runtime.tools, {
      service: schedule,
      conversation: (id) => {
        const conversation = store.get(id);
        return conversation ? { kind: conversation.kind } : null;
      },
    });
    registerImprovementTools(runtime.tools, {
      reader: improvementReader,
      actions: improvementActions,
      conversation: (id) => {
        const conversation = store.get(id);
        return conversation ? { kind: conversation.kind } : null;
      },
    });
    recover(runtime);
    mergeApproval.recover();
    prMerge.recover();
    void pullRequests
      .recoverAfterMigration(async (conversationIds) => {
        for (const id of conversationIds) await pullRequests.branchScan(id);
      })
      .catch((error: unknown) =>
        log({
          level: "warn",
          component: "runner.pull_request",
          message: "移行のあとの PR の確認に失敗しました。",
          error,
        }),
      );
    void pullRequests.poll().catch((error: unknown) =>
      log({
        level: "warn",
        component: "runner.pull_request",
        message: "PR の確認に失敗しました。",
        error,
      }),
    );
    pullRequests.start();
    const cliImports = new CliSessionImports({
      store,
      histories,
      git: createWorktreeGit(createGitCli()),
      directoryIdentity: physicalDirectory,
      directoryBirthtime,
      registrationBirthtime: worktreeRegistrationBirthtime,
      reserveDirectory: reserveWorktreeDirectory,
      withDirectory: withWorktreeDirectory,
      removeEmptyDirectory: removeEmptyOwnedWorktreeDirectory,
      checkoutIdentity,
      fetchDeadline,
      canonical: async (path) => {
        try {
          return await realpath(path);
        } catch (error) {
          if (
            error instanceof Error &&
            "code" in error &&
            (error.code === "ENOENT" || error.code === "ENOTDIR")
          )
            return null;
          throw error;
        }
      },
      activity: restoringActivity,
      id: ulid,
      now: () => clock.now(),
      changed: (projectId) => changes.publish({ kind: "project", project_id: projectId }),
    });
    const routes = createIpcRoutes(
      runtime,
      log,
      { pid: process.pid, started_at: clock.now(), version: "0.0.0" },
      {
        cliImports,
        sendStock: createStockSender(database.db, stockConversationPort),
        proposeThreadFinish: (id, cancelled) =>
          proposeThreadFinish(stockConversationPort, id, cancelled),
        threadFinishRefusal: (id) => threadFinishRefusal(stockConversationPort, id),
        stopProject: (id, cancelled) => stopProject(projectStopPort, id, cancelled),
        aggregateStats: () => statsAggregate.aggregateNow(),
        improvements: createImprovementHandler({
          operations: improvementOps,
          actions: improvementActions,
          comments: improvementComments,
          failureChat: improvementFailureChat,
          updateGateConflict: () => runtime.updateGateConflict(),
          enterPendingWork: () => runtime.enterPendingWork(),
        }),
        merge: (id, cancelled) => {
          if (mergeApprovalStore.approval(id)?.mergingStartedAt != null)
            return Promise.resolve(err({ code: "conflict", message: mergeInProgressMessage }));
          if (mergeApprovalStore.queueRow(id)?.queuedAt != null)
            return Promise.resolve(err({ code: "conflict", message: mergeQueuedMessage }));
          return runtime.serial(id, () => mergeApproval.enqueue(id), cancelled);
        },
        prMerge: (id) => prMerge.startOrResume(id),
        schedule: createScheduleIpcRoutes({ service: schedule }),
        ...options.ipc,
      },
    );
    timelineMcp?.register(routes);
    socket.activate(routes, changes);
    await schedule.start();
    const idleCheck = createRunnerIdleCheck({
      sqlite: database.sqlite,
      runtimeBusy: () => runtime.busy(),
      completeCount: () => aiActivity.count(),
      classifierBusy: () => taskCategories.busy(),
      backupBusy: () => options.backup?.busy() ?? false,
      improvementQueueBusy: () => improvementQueue.busy(),
      mergeApprovalBusy: () => mergeApproval.busy(),
      lessonRoundBusy: () => lessons.busy(),
    });
    const selfUpdate: SelfUpdate | undefined = options.selfUpdate
      ? createSelfUpdate({
          clock,
          repository: options.selfUpdate.repository,
          runningCommit: options.selfUpdate.runningCommit,
          intervalMinutes: () => createAutoUpdateSettings(database.sqlite).intervalMinutes(),
          gate: updateGate,
          isIdle: idleCheck,
          git: options.selfUpdate.git,
          worktree: options.selfUpdate.worktree,
          supervisor: options.selfUpdate.supervisor,
          result: options.selfUpdate.result,
          log: (message, level = "info", error) =>
            log({
              level,
              component: "runner.self_update",
              message,
              ...(error === undefined ? {} : { error }),
            }),
        })
      : undefined;
    return {
      runtime,
      changes,
      gh,
      mergeApproval,
      prMerge,
      lessons,
      taskCategories,
      statsAggregate,
      updateGate,
      activity: aiActivity,
      selfUpdate,
      schedule,
      improvements: {
        ...improvementOps,
        rebase: improvementRebase,
        async recover() {
          improvementFailureChat.recover();
          await improvementOps.recover();
        },
      },
      shutdown: async () => {
        await selfUpdate?.stop();
        schedule.stop();
        socket.stopAccepting();
        pullRequests.stop();
        prMerge.stop();
        mergeApproval.stop();
        improvementStop.abort();
        improvementRebase.stop();
        await Promise.all([
          runtime.shutdown(),
          mergeApproval.idle(),
          pullRequests.idle(),
          titles.stop(),
          lessons.stop(),
          taskCategories.stop(),
          statsAggregate.stop(),
          schedule.settle(),
          improvementOps.idle(),
        ]);
        changes.close();
        await socket.close();
      },
    };
  } catch (error) {
    await socket.close();
    throw error;
  }
}
