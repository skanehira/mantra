import { createLessonRound } from "./modules/flow/usecase/lesson-round";
import { createLessonRepository } from "./modules/flow/adapter/lesson-repository";
import { createImprovementRepository } from "./modules/flow/adapter/improvement-repository";
import { createImprovementGit } from "./modules/flow/adapter/improvement-git";
import { createImprovementHandler } from "./modules/flow/adapter/improvement-handler";
import { createImprovementProposals } from "./modules/flow/usecase/improvement-proposals";
import { createImprovementApply } from "./modules/flow/usecase/apply-improvement";
import { createImprovementComments } from "./modules/flow/usecase/improvement-comments";
import { createImprovementItems } from "./modules/flow/usecase/improvement-items";
import { createImprovementFailureChat } from "./modules/flow/usecase/improvement-failure-chat";
import { createImprovementQueue } from "./modules/flow/usecase/improvement-queue";
import { createImprovementGitHub } from "./modules/flow/adapter/improvement-github";
import { inspectHarnessDiff } from "./modules/flow/usecase/inspect-harness-diff";
import { createTimelineMcp } from "./modules/conversation/adapter/timeline-mcp";
import { registerTimelineTools } from "./modules/conversation/adapter/timeline-tools";
import { registerHistoryTools } from "./modules/conversation/adapter/history-tools";
import { timelineInstructions } from "./modules/conversation/domain/timeline-instructions";
import { historyInstructions } from "./modules/conversation/domain/history-instructions";
import { endsPartialReply } from "../shared/events";
import { createStockSender } from "./modules/stock/adapter/dependencies";
import { createRunnerGitPorts, type RunnerGitPorts } from "./modules/flow/adapter/runner-git";
import { CommandCache } from "./modules/conversation/adapter/command-cache";
import { stageInstructions } from "./modules/conversation/domain/stage-instructions";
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
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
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
import type { Environment } from "../shared/env";
import type { Logger } from "../shared/log";
import { agentScriptSchema } from "../shared/agent-script";
import { createGhRunner } from "../shared/gh/gh-runner";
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
import {
  type CompletionUsage,
  recordCompletionUsage,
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
import type { AgentPort } from "./modules/conversation/domain/agent-port";
import { ChangeFeed } from "./modules/conversation/adapter/change-feed";
import { createIpcRoutes, type IpcExtensions } from "./modules/conversation/adapter/ipc-routes";
import { reserveRunnerSocket } from "./modules/conversation/adapter/ipc-socket";
import type { Clock } from "./modules/conversation/domain/clock";
import { registerAskTool } from "./modules/recap/adapter/ask-tool";
import { questionGuidance } from "./modules/recap/domain/question-guidance";
import { TitleSummaries } from "./modules/conversation/usecase/summarize-title";
import { createTaskCategoryClassifier } from "./modules/conversation/usecase/classify-task-categories";
import { createTaskCategoryRepository } from "./modules/conversation/adapter/sqlite-task-categories";
import { createStatsAggregator } from "./modules/conversation/usecase/aggregate-stats";
import { createStatsAggregateRepository } from "./modules/conversation/adapter/sqlite-stats";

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
  harnessGit?: HarnessGit;
  improvementGithub?: ReturnType<typeof createImprovementGitHub>;
  appRepository?: string;
  lessonGroupSize?: number;
}) {
  const { environment: env, database, log } = options;
  const socket = await reserveRunnerSocket(env.socket);
  try {
    const clock = options.clock ?? systemClock;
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
            error,
          }),
        {
          ollama: new OllamaCloud({ apiKey: () => env.ollamaApiKey, clock }),
          fireworks: new Fireworks({ apiKey: () => env.fireworksApiKey }),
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
            error,
          }),
      });
      histories = options.cliHistories ?? { claude: claude.cliHistory, codex: codex.cliHistory };
      const router: AgentRouter = new AgentRouter(claude, codex, clock);
      return router;
    }
    const imageFiles = createImageStore(database.sqlite, () => clock.now());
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
    const implementationSkillCommandName = (skill: string, projectId: string): string => {
      if (skill.includes(":") || skill === "." || skill === ".." || /[/\\\0]/.test(skill))
        return skill;
      const borrowed = borrowHarness(store.projectOptions(projectId).agent);
      if (!borrowed) return skillCommandName(skill, null);
      try {
        const path = join(borrowed.harness.path, "skills", skill, "SKILL.md");
        return skillCommandName(skill, {
          name: borrowed.harness.name,
          hasSkill: () => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false,
        });
      } finally {
        borrowed.release();
      }
    };
    const runtime: ConversationRuntime = new ConversationRuntime({
      store,
      agent,
      images: imageFiles,
      toolImages: imageFiles,
      clock,
      commands,
      harness: { borrow: borrowHarness, samePath: sameRealPath },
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
      propose: (targets, round, step) =>
        proposals?.propose(targets, round, step) ?? Promise.resolve(null),
      groupSize: options.lessonGroupSize,
    });
    const taskCategories = createTaskCategoryClassifier({
      repo: createTaskCategoryRepository(() => database),
      agent,
      clock,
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
    const implementationStore = createImplementationStore(database.sqlite);
    runtime.runOptions.registerInstructions(questionGuidance);
    runtime.runOptions.registerInstructions(stageInstructions);
    runtime.runOptions.registerInstructions((conversation) =>
      implementationInstructions(conversation, implementationStore.implementationSkill()),
    );
    runtime.runOptions.registerInstructions(({ agent }) => timelineInstructions(agent));
    runtime.runOptions.registerInstructions(() => historyInstructions);
    runtime.runOptions.registerInstructions((_conversation, current) =>
      harnessInstructions(current),
    );
    runtime.subscribe((signal) => {
      if (signal.type === "conversationClosed") lessons.conversationClosed(signal.conversationId);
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
    const git = options.git?.() ?? createRunnerGitPorts();
    const improvementGit =
      git.improvement ??
      createImprovementGit({
        state: env.directories.state,
        home: homedir(),
        stop: improvementStop.signal,
      });
    const appRepository = options.appRepository ?? process.cwd();
    const gh = createGhRunner(env.ghScript);
    const improvementGithub = options.improvementGithub ?? createImprovementGitHub(gh);
    const improvementQueue = createImprovementQueue((message, error) =>
      log({ level: "error", component: "runner.improvements", message, error }),
    );
    const improvementAsk = {
      repo: lessonRepo,
      clock,
      agent,
      log: lessonLog,
      shutdown: improvementStop.signal,
    };
    proposals = createImprovementProposals({
      lessons: improvementAsk,
      improvements: improvementRepo,
      git: improvementGit,
      id: ulid,
      state: env.directories.state,
      appRepository,
      changed: improvementChanged,
      stateChanged: () => changes.publish({ kind: "improvement_state" }),
    });
    const improvementItems = createImprovementItems({
      repo: improvementRepo,
      now: () => clock.now(),
      changed: improvementChanged,
    });
    const improvementComments = createImprovementComments({
      repo: improvementRepo,
      git: improvementGit,
      ask: improvementAsk,
      queue: improvementQueue,
      id: ulid,
      now: () => clock.now(),
      changed: improvementChanged,
      state: env.directories.state,
      appRepository,
    });
    const improvementFailureChat = createImprovementFailureChat({
      repo: improvementRepo,
      git: improvementGit,
      ask: improvementAsk,
      queue: improvementQueue,
      id: ulid,
      now: () => clock.now(),
      changed: improvementChanged,
      state: env.directories.state,
      appRepository,
    });
    const sleep = (milliseconds: number) =>
      new Promise<void>((resolve) => {
        clock.setTimeout(() => resolve(), milliseconds);
      });
    const improvementOps = createImprovementApply({
      repo: improvementRepo,
      git: improvementGit,
      github: improvementGithub,
      ask: improvementAsk,
      queue: improvementQueue,
      id: ulid,
      now: () => clock.now(),
      changed: improvementChanged,
      inspect: (diff) => inspectHarnessDiff({ repo: lessonRepo, agent, clock }, diff),
      refreshHarness: () => harness.refresh(),
      log: (message, error) =>
        log({ level: "error", component: "runner.improvements", message, error }),
      state: env.directories.state,
      appRepository,
      sleep,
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
    const pullRequestStore = createSqlitePullRequestStore(database.sqlite);
    const mergeApprovalStore = createMergeApprovalStore(database.sqlite);
    const mergeGit = git.merge ?? createMergeGit(createGitCli());
    const ghIssues = createGhIssues(gh);
    const pullRequests = createWatchPullRequests({
      store: pullRequestStore,
      gh: createGhPullRequests(gh),
      mergeApprovals: mergeApprovalStore,
      now: () => clock.now(),
      changed: (id) => runtime.partsChanged(id, ["pull_requests"]),
      log: (message, error) =>
        log({ level: "warn", component: "runner.pull_request", message, error }),
    });
    const mergeApproval = createMergeApproval({
      runtime,
      store: mergeApprovalStore,
      git: mergeGit,
      ghIssues,
      now: () => clock.now(),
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
        signal.type === "inputRecorded" &&
        signal.eventType !== "resumed" &&
        pullRequests.developerInputRecorded(signal.conversationId)
      )
        runtime.partsChanged(signal.conversationId, ["stage"]);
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
      report: (id, stage, inputAfterSeq, approval) =>
        pullRequests.reportConversationStage({
          conversationId: id,
          stage,
          inputAfterSeq,
          ...(approval ? { approval } : {}),
        }),
      changed: (id) => runtime.partsChanged(id, ["stage"]),
      log: (conversationId, message, error) =>
        log({
          level: "warn",
          component: "runner.stage",
          conversation_id: conversationId,
          message,
          error,
        }),
    });
    const implementationGit = git.implementation ?? createImplementationGit(createGitCli());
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
      ...worktreeDeps,
      store: implementationStore,
      skillCommandName: implementationSkillCommandName,
    });
    registerCreateConversationTool(runtime.tools, {
      ...worktreeDeps,
      store: createConversationCreationStore(database.sqlite),
    });
    registerListCreatedConversationsTool(runtime.tools, {
      list: (id) => store.createdConversations(id),
    });
    registerPullRequestTool(runtime.tools, { watch: pullRequests });
    registerAskTool(runtime.tools);
    registerTimelineTools(runtime.tools, store);
    registerHistoryTools(runtime.tools, store);
    harness.start();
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
        aggregateStats: () => statsAggregate.aggregateNow(),
        improvements: createImprovementHandler({
          operations: improvementOps,
          items: improvementItems,
          comments: improvementComments,
          failureChat: improvementFailureChat,
          enabled: () => lessonRepo.enabled(),
          manual: (pickLimit) => lessons.manual(pickLimit),
        }),
        merge: (id, cancelled) => runtime.serial(id, () => mergeApproval.merge(id), cancelled),
        ...options.ipc,
      },
    );
    timelineMcp?.register(routes);
    socket.activate(routes, changes);
    return {
      runtime,
      changes,
      gh,
      harness,
      mergeApproval,
      lessons,
      taskCategories,
      statsAggregate,
      improvements: {
        ...improvementOps,
        async recover() {
          improvementFailureChat.recover();
          await improvementOps.recover();
        },
      },
      shutdown: async () => {
        socket.stopAccepting();
        pullRequests.stop();
        improvementStop.abort();
        await Promise.all([
          runtime.shutdown(),
          pullRequests.idle(),
          titles.stop(),
          lessons.stop(),
          taskCategories.stop(),
          statsAggregate.stop(),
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
