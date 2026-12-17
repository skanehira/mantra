import { createLessonRound } from "./modules/flow/usecase/lesson-round";
import { createLessonRepository } from "./modules/flow/adapter/lesson-repository";
import { createImprovementRepository } from "./modules/flow/adapter/improvement-repository";
import { createImprovementGit } from "./modules/flow/adapter/improvement-git";
import { createImprovementHandler } from "./modules/flow/adapter/improvement-handler";
import { createImprovementProposals } from "./modules/flow/usecase/improvement-proposals";
import { createImprovementOperations } from "./modules/flow/usecase/apply-improvement";
import { inspectHarnessDiff } from "./modules/flow/usecase/inspect-harness-diff";
import { createTimelineMcp } from "./modules/conversation/adapter/timeline-mcp";
import { registerTimelineTools } from "./modules/conversation/adapter/timeline-tools";
import { registerHistoryTools } from "./modules/conversation/adapter/history-tools";
import { timelineInstructions } from "./modules/conversation/domain/timeline-instructions";
import { historyInstructions } from "./modules/conversation/domain/history-instructions";
import { endsPartialReply } from "../shared/events";
import { createStockSender } from "./modules/stock/adapter/dependencies";
import { createRunnerGitPorts, type RunnerGitPorts } from "./modules/flow/adapter/runner-git";
import { createDesignFlow } from "./modules/flow/adapter/design-dependencies";
import { createStageRepository } from "./modules/flow/adapter/stage-repository";
import { createFlowNotifyHandler } from "./modules/flow/adapter/notify-handler";
import { createImplementationTerminalCleanup } from "./modules/flow/adapter/terminal-cleanup";
import { createStageFlow } from "./modules/flow/adapter/stage-flow";
import { createFlowGate } from "./modules/flow/usecase/flow-gate";
import type { IssueNotice } from "./modules/flow/domain/ports";
import { createDesignIpc } from "./modules/flow/adapter/design-ipc";
import { CommandCache } from "./modules/conversation/adapter/command-cache";
import { issueInstructions } from "./modules/issue/domain/issue-instructions";
import { stageInstructions } from "./modules/conversation/domain/stage-instructions";
import { registerStageTool } from "./modules/conversation/adapter/stage-tool";
import { createSqlitePullRequestStore } from "./modules/pull-request/adapter/sqlite-pull-request-store";
import { createGhPullRequests } from "./modules/pull-request/adapter/gh-pull-requests";
import { registerPullRequestTool } from "./modules/pull-request/adapter/pull-request-tool";
import { createWatchPullRequests } from "./modules/pull-request/usecase/watch-pull-requests";
import { createRunnerAllowMerge } from "./modules/flow/adapter/allow-merge-dependencies";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { createGitCli, createWorktreeGit } from "../server/modules/workspace/adapter/git-cli";
import { scriptedCliHistories } from "./modules/conversation/adapter/scripted-cli-history";
import { CliSessionImports } from "./modules/conversation/usecase/import-cli-session";
import type { CliHistoryPort } from "./modules/conversation/usecase/cli-history-port";
import type { Agent, FixedAgent } from "../shared/agent";
import { homedir } from "node:os";
import { runtimeHarness } from "./modules/conversation/usecase/run-options";
import { createHarness } from "./modules/settings/usecase/harness";
import type { HarnessGit } from "./modules/settings/domain/harness-git";
import { createHarnessGit } from "./modules/settings/adapter/harness-git";
import {
  createHarnessFiles,
  createHarnessSettings,
  sameRealPath,
} from "./modules/settings/adapter/harness-files";
import { harnessInstructions } from "./modules/settings/domain/harness-instructions";
import { ulid } from "ulid";
import type { OpenedDatabase } from "../shared/db/open";
import { readDesignRecord } from "../shared/db/design-reader";
import type { Environment } from "../shared/env";
import type { Logger } from "../shared/log";
import { agentScriptSchema } from "../shared/agent-script";
import { createGhRunner, type GhRunner } from "../shared/gh/gh-runner";
import { ConversationRuntime } from "./modules/conversation/usecase/runtime";
import { switchWorkspace } from "./modules/conversation/usecase/switch-workspace";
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
import { DshAcp } from "./modules/conversation/adapter/dsh-acp";
import {
  type CompletionUsage,
  recordCompletionUsage,
  recordingAgent,
} from "./modules/conversation/usecase/record-completion-usage";
import { saveCompletionUsage } from "./modules/conversation/adapter/sqlite-completion-usage";
import { AgentRouter } from "./modules/conversation/adapter/agent-router";
import { ScriptedAgent } from "./modules/conversation/adapter/scripted-agent";
import { ClaudeAgentSdk } from "./modules/conversation/adapter/claude-agent-sdk";
import { CodexAppServer } from "./modules/conversation/adapter/codex-app-server";
import { spawnCodex } from "./modules/conversation/adapter/codex-rpc";
import { createImageFiles } from "./modules/conversation/adapter/image-files";
import { ChildProcesses } from "./modules/conversation/adapter/child-processes";
import { systemClock } from "./modules/conversation/adapter/system-clock";
import type { AgentPort } from "./modules/conversation/domain/agent-port";
import { ChangeFeed } from "./modules/conversation/adapter/change-feed";
import { createIpcRoutes, type IpcExtensions } from "./modules/conversation/adapter/ipc-routes";
import { reserveRunnerSocket } from "./modules/conversation/adapter/ipc-socket";
import type { Clock } from "./modules/conversation/domain/clock";
import { createIssueOperations } from "./modules/flow/adapter/issue-ops-dependencies";
import { createIssueDataUnitOfWork } from "../server/modules/issue/adapter/issue-repository";
import { registerIssueTools } from "./modules/issue/adapter/app-tools";
import type { IssueReportsPort } from "./modules/issue/domain/ports";
import { createIssueOpsHandler } from "./modules/flow/adapter/issue-ops-handler";
import { registerAskTool } from "./modules/recap/adapter/ask-tool";
import { questionGuidance } from "./modules/recap/domain/question-guidance";
import { createAutoCloseStore } from "./modules/conversation/adapter/auto-close-store";
import { TitleSummaries } from "./modules/conversation/usecase/summarize-title";
import { createTaskCategoryClassifier } from "./modules/conversation/usecase/classify-task-categories";
import { createTaskCategoryRepository } from "./modules/conversation/adapter/sqlite-task-categories";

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
  issueReports?: IssueReportsPort;
  titleAgent?: Pick<AgentPort, "complete">;
  timelineRelay?: string;
  dshReminderRelay?: string;
  appBin?: string;
  git?: (gh: GhRunner) => RunnerGitPorts;
  harnessGit?: HarnessGit;
  lessonGroupSize?: number;
}) {
  const { environment: env, database, log } = options;
  const socket = await reserveRunnerSocket(env.socket);
  try {
    const clock = options.clock ?? systemClock;
    const changes = new ChangeFeed(clock);
    const terminalCleanup = createImplementationTerminalCleanup(changes, systemClock, randomUUID);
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
    const timelineMcp = options.timelineRelay
      ? createTimelineMcp(env.socket, options.timelineRelay, process.execPath, () =>
          randomBytes(32).toString("hex"),
        )
      : undefined;
    const harnessFiles = createHarnessFiles(env.directories.state);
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
    const agent = recordingAgent(
      options.agent ?? (script ? new ScriptedAgent(script) : realAgents()),
      usageRecorder,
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
            ...(context.issueId === null ? {} : { issue_id: context.issueId }),
            error,
          }),
      );
      const codex = new CodexAppServer({
        stateDir: env.directories.state,
        timelineMcp,
        spawn: spawnCodex(children.spawn, clock),
        clock,
        tools: () => runtime.tools.all(),
        previousDuration: (id) => store.statusLine(id)?.apiDurationMs ?? 0,
        previousUsageWindows: () => store.usageWindows("codex"),
        canonicalPath: (path) => {
          try {
            return realpathSync(path);
          } catch {
            return path;
          }
        },
        listHarnessFiles: (directory) =>
          harnessFiles
            .list(directory)
            .filter((file) =>
              statSync(`${directory}/${file}`, { throwIfNoEntry: false })?.isFile(),
            ),
        warn: (context, message, error) =>
          log({
            level: "warn",
            component: "runner.agent",
            message,
            ...(context ? { conversation_id: context.conversationId } : {}),
            ...(context?.issueId ? { issue_id: context.issueId } : {}),
            error,
          }),
      });
      histories = options.cliHistories ?? { claude: claude.cliHistory, codex: codex.cliHistory };
      const dshPath = () => store.dshPath();
      const dsh = new DshAcp({
        stateDir: env.directories.state,
        home: homedir(),
        env: process.env,
        node: process.execPath,
        clock,
        dshPath,
        id: randomUUID,
        timelineMcp,
        reminderRelay: options.dshReminderRelay,
        spawn: children.spawn,
        previousDuration: (id) => store.statusLine(id)?.apiDurationMs ?? 0,
        models: () => router.models("dsh"),
        cachedModels: () => router.cachedDshModels(),
        warn: (message, context) =>
          log({
            level: "warn",
            component: "runner.agent",
            message,
            ...(context ? { conversation_id: context.conversationId } : {}),
            ...(context?.issueId ? { issue_id: context.issueId } : {}),
          }),
      });
      const router: AgentRouter = new AgentRouter(claude, codex, clock, dsh, dshPath);
      return router;
    }
    const flowRepo = createStageRepository(database, () => clock.now());
    const allows = createFlowGate({
      globallyPaused: () => flowRepo.globallyPaused(),
      settings: (id) => {
        const project = flowRepo.project(id);
        return project?.removedAt === null ? project : undefined;
      },
    });
    const imageFiles = createImageFiles(env.directories.data);
    const commands = new CommandCache();
    const harnessGitStop = new AbortController();
    const harness = createHarness({
      git: options.harnessGit ?? createHarnessGit(harnessGitStop.signal),
      stopGit: () => harnessGitStop.abort(),
      files: harnessFiles,
      settings: createHarnessSettings(database.db),
      clock,
      uuid: randomUUID,
      home: homedir(),
      changed: () => changes.publish({ kind: "harness" }),
      currentChanged: () => runtime.harnessChanged(),
      failure: (error) =>
        log({
          level: "error",
          component: "runner.harness",
          message: "ハーネスを取得できませんでした。",
          error,
        }),
    });
    const borrowHarness = (agent: Agent) => {
      const lease = harness.borrow();
      if (!lease) return null;
      try {
        return {
          harness: runtimeHarness(
            lease.current,
            agent,
            (path) => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false,
          ),
          commit: lease.current.commit,
          release: () => lease.release(),
        };
      } catch (error) {
        lease.release();
        throw error;
      }
    };
    const runtime: ConversationRuntime = new ConversationRuntime({
      canResume: (conversation) =>
        Promise.resolve(
          (conversation.kind === "triage" ||
            conversation.kind === "design" ||
            conversation.kind === "impl") &&
            allows(conversation.projectId, conversation.kind),
        ),
      store,
      agent,
      images: imageFiles,
      toolImages: imageFiles,
      clock,
      commands,
      harness: { borrow: borrowHarness, samePath: sameRealPath },
      autoClose: createAutoCloseStore(database.db, store),
      id: ulid,
      uuid: options.uuid ?? randomUUID,
      log: (context, message, error) =>
        log({
          level: error === undefined ? "info" : "error",
          component: "runner.agent",
          message,
          conversation_id: context.conversationId,
          ...(context.issueId === null ? {} : { issue_id: context.issueId }),
          ...(error === undefined ? {} : { error }),
        }),
      warn: (context, message, error) =>
        log({
          level: "warn",
          component: "runner.agent",
          message,
          conversation_id: context.conversationId,
          ...(context.issueId === null ? {} : { issue_id: context.issueId }),
          error,
        }),
      usageWindowsChanged: (windows) => changes.publish({ kind: "usage_windows", windows }),
      notice: (conversationId, message, level) => {
        const issueId = runtime.store.get(conversationId)?.issueId;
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
          ...(issueId ? { issue_id: issueId } : {}),
          message,
        });
      },
    });
    const lessonRepo = createLessonRepository(
      database,
      ulid,
      () => harness.borrow(),
      (id) => runtime.turnRunning(id),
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
      if (!conversation) return null;
      const lease = borrowHarness(conversation.agent);
      try {
        return runtime.runOptions.instructions(conversation, lease?.harness ?? null);
      } finally {
        lease?.release();
      }
    };
    const lessons = createLessonRound({
      repo: lessonRepo,
      clock,
      agent,
      instructions: lessonInstructions,
      changed: () => changes.publish({ kind: "improvement_state" }),
      log: lessonLog,
      propose: (targets, round, step, review) =>
        proposals?.propose(targets, round, step, review) ?? Promise.resolve(null),
      criteria: (round, step) => proposals?.criteria(round, step) ?? Promise.resolve(null),
      watch: (round, step) => proposals?.watch(round, step) ?? Promise.resolve(null),
      groupSize: options.lessonGroupSize,
    });
    const taskCategories = createTaskCategoryClassifier({
      repo: createTaskCategoryRepository(() => database),
      agent,
      clock,
      log: (message, error) =>
        log({ level: "warn", component: "runner.task_categories", message, error }),
    });
    const titles = new TitleSummaries({
      store: runtime.store,
      agent: options.titleAgent
        ? { complete: recordCompletionUsage(options.titleAgent, usageRecorder) }
        : agent,
      clock,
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
    runtime.runOptions.registerInstructions((_conversation, current) => issueInstructions(current));
    runtime.runOptions.registerInstructions(questionGuidance);
    runtime.runOptions.registerInstructions(stageInstructions);
    runtime.runOptions.registerInstructions(({ agent }) => timelineInstructions(agent));
    runtime.runOptions.registerInstructions(() => historyInstructions);
    runtime.runOptions.registerInstructions(({ agent }, current) =>
      harnessInstructions(current, agent),
    );
    runtime.subscribe((signal) => {
      if (signal.type === "autoClosed" || signal.type === "conversationClosed")
        lessons.conversationClosed(signal.conversationId);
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
      if (signal.type === "autoClosed") {
        const id = signal.conversationId;
        changes.publish({
          kind: "conversation_auto_closed",
          conversation_id: id,
          closed_at: signal.closed.closedAt,
        });
        changes.publish({
          kind: "conversation",
          conversation_id: id,
          seq: signal.closed.seq,
          type: "auto_closed",
          run_state: signal.closed.runState,
          project_id: signal.closed.projectId,
          issue_id: signal.closed.issueId,
        });
        void runtime.releaseAutoClosed(id, signal.closed.threads).catch((error: unknown) =>
          log({
            level: "warn",
            component: "runner.agent",
            conversation_id: id,
            message: "自動で閉じた会話の実行を手放せませんでした。",
            error,
          }),
        );
      }
      if (signal.type === "inputRecorded") titles.recorded(signal.conversationId, signal.seq);
      if (signal.type === "delta") changes.delta(signal.conversationId, signal.text);
      if (signal.type === "outputTokens")
        changes.outputTokens(signal.conversationId, signal.tokens);
      if (signal.type === "event" && conversation) {
        if (endsPartialReply(signal.event)) changes.discardDelta(conversation.id);
        changes.publish({
          kind: "conversation",
          conversation_id: conversation.id,
          seq: signal.event.seq,
          type: signal.event.type,
          run_state: conversation.runState,
          project_id: conversation.projectId,
          issue_id: conversation.issueId,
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
          ...(runtime.store.get(signal.conversationId)?.issueId
            ? { issue_id: runtime.store.get(signal.conversationId)?.issueId ?? undefined }
            : {}),
          message: `会話が止まりました: ${signal.reason}`,
          ...(signal.reason === "api_error" && signal.detail ? { error: signal.detail } : {}),
        });
    });
    const gh = createGhRunner(env.ghScript);
    const git = options.git?.(gh) ?? createRunnerGitPorts(gh);
    const improvementGit =
      git.improvement ??
      createImprovementGit({
        state: env.directories.state,
        home: homedir(),
        stop: improvementStop.signal,
      });
    proposals = createImprovementProposals({
      lessons: {
        repo: lessonRepo,
        clock,
        agent,
        log: lessonLog,
        shutdown: improvementStop.signal,
      },
      improvements: improvementRepo,
      git: improvementGit,
      id: ulid,
      state: env.directories.state,
      changed: improvementChanged,
    });
    const improvementOps = createImprovementOperations({
      repo: improvementRepo,
      git: improvementGit,
      now: () => clock.now(),
      changed: improvementChanged,
      inspect: (diff) => inspectHarnessDiff({ repo: lessonRepo, agent, clock }, diff),
      refreshHarness: () => harness.refresh(),
      regenerate: (row, note) => proposals!.regenerate(row, note),
      createIssue: (projectId, row, within) =>
        issueOps
          .createForImprovement(
            projectId,
            row.id,
            {
              title: row.title,
              body: row.issueBody ?? "",
              kind: row.issueKind ?? "enhancement",
            },
            within,
          )
          .map(({ number }) => ({ number }))
          .mapErr((error) => error.message),
      log: (message, error) =>
        log({ level: "error", component: "runner.improvements", message, error }),
    });
    const restoringActivity = createWorktreeActivity(database.directories.state);
    const fetchDeadline = () => AbortSignal.timeout(5_000);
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
    let scheduleFlow: ((id: string) => void) | undefined;
    const notices = {
      completed: (id: string) => lessons.issueCompleted(id),
      publish: (notice: IssueNotice) => {
        changes.publish(notice);
        scheduleFlow?.(notice.project_id);
      },
    };
    const design = createDesignFlow(
      database,
      runtime,
      gh,
      {
        clock: { now: () => clock.now(), id: ulid },
        notices,
        allowPrInstruction: (projectId) => allows(projectId, "design"),
        alert: (issue_id, message) => {
          const conversation = readDesignRecord(database.db, issue_id)?.conversation;
          changes.publish({
            kind: "notice",
            level: "error",
            issue_id,
            ...(conversation ? { conversation_id: conversation.id } : {}),
            message,
          });
        },
        log: (error) =>
          log({
            level: "error",
            component: "runner.design",
            message: "設計の反映に失敗しました。",
            error,
          }),
      },
      git,
    );
    const flow = createStageFlow(
      database,
      flowRepo,
      runtime,
      design,
      allows,
      notices,
      log,
      gh,
      terminalCleanup,
      git.implementation,
    );
    scheduleFlow = flow.schedule;
    const checkStop = async (stop: ReturnType<typeof runtime.prepareStop>) => {
      const result = await stop();
      if (result.isErr() && result.error.code !== "conflict") throw new Error(result.error.message);
    };
    const issueOps = createIssueOperations(
      database,
      { now: () => clock.now(), id: ulid },
      notices,
      {
        stop: (id, cause) =>
          checkStop(() => runtime.stop(id, undefined, undefined, undefined, cause)),
        prepareStop: (id, cause) => {
          const stop = runtime.prepareStop(id, cause);
          return () => checkStop(stop);
        },
      },
      (id) => design.hasWorktree(id),
    );
    registerIssueTools(runtime.tools, {
      data: createIssueDataUnitOfWork(database.db),
      flow: issueOps,
      reports: options.issueReports ?? flow.reports,
    });
    const pullRequestStore = createSqlitePullRequestStore(database.sqlite);
    const pullRequests = createWatchPullRequests({
      store: pullRequestStore,
      gh: createGhPullRequests(gh),
      now: () => clock.now(),
      changed: (id) => runtime.partsChanged(id, ["pull_requests"]),
      log: (message, error) =>
        log({ level: "warn", component: "runner.pull_request", message, error }),
    });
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
    registerStageTool(runtime.tools, {
      report: (id, stage) => pullRequests.reportConversationStage({ conversationId: id, stage }),
      changed: (id) => runtime.partsChanged(id, ["stage"]),
    });
    registerPullRequestTool(runtime.tools, { watch: pullRequests });
    registerAskTool(runtime.tools);
    registerTimelineTools(runtime.tools, store);
    registerHistoryTools(runtime.tools, store);
    harness.start();
    await flow.recoverBeforeConversations();
    recover(runtime);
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
      git: createWorktreeGit(createGitCli(), gh),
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
        workspace: (id, input, cancelled) =>
          switchWorkspace(
            runtime,
            id,
            { cwd: input.cwd, worktreeId: input.worktree_id ?? null },
            cancelled,
            input.attempt,
          ),
        cliImports,
        sendStock: createStockSender(database.db, runtime),
        refreshHarness: harness.refresh,
        refreshHarnessAndWait: harness.refreshAndWait,
        improvements: createImprovementHandler({
          operations: improvementOps,
          kindOf: (id) => improvementRepo.get(id)?.kind ?? null,
          enabled: () => lessonRepo.enabled(),
          manual: () => lessons.manual(),
        }),
        ...options.ipc,
        flow: createIssueOpsHandler(
          issueOps,
          (id, stop) =>
            design.finishWithdrawal(id, stop, (withdrawalSeq) =>
              flow.finishWithdrawal(id, withdrawalSeq),
            ),
          () => clock.now(),
        )
          .route(
            "/",
            createDesignIpc(design, () => clock.now()),
          )
          .route("/", createFlowNotifyHandler(flow.notify))
          .route("/", terminalCleanup.app),
        allowMerge: createRunnerAllowMerge(database.db, runtime, {
          publish: (notice) => changes.publish(notice),
        }),
      },
    );
    timelineMcp?.register(routes);
    socket.activate(routes, changes, () => {
      terminalCleanup.reconnected();
      flow.notify({});
    });
    flow.recover();
    return {
      runtime,
      changes,
      gh,
      design,
      harness,
      lessons,
      taskCategories,
      improvements: improvementOps,
      shutdown: async () => {
        socket.stopAccepting();
        terminalCleanup.stop();
        pullRequests.stop();
        await flow.stop();
        await design.drain();
        improvementStop.abort();
        await Promise.all([
          runtime.shutdown(),
          pullRequests.idle(),
          titles.stop(),
          lessons.stop(),
          taskCategories.stop(),
          harness.stop(),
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
