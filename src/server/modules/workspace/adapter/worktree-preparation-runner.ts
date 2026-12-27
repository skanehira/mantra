import { err, ok, type Result } from "neverthrow";
import type { OpenedDatabase } from "../../../../shared/db/open";
import { createGitCli, createWorktreeGit } from "../../../../shared/workspace/git-cli";
import type { WorktreeGitPort } from "../../../../shared/workspace/git-types";
import {
  worktreeInterruptedMessage,
  worktreeProjectRemovedMessage,
} from "../../../../shared/workspace/worktree-preparation";
import { createWorktreeActivity } from "../../../../shared/workspace/sqlite-worktree-activity";
import type { WorktreeActivity } from "../../../../shared/workspace/worktree-activity";
import type { WorktreeActivityLease } from "../../../../shared/workspace/worktree-activity";
import { createWorktreeRepository } from "./worktree-repository";
import { createWorktreePreparationRepository } from "./worktree-preparation-repository";
import {
  abortPreparingForProject,
  recoverInterruptedPreparations,
  retryWorktreePreparation,
  runWorktreePreparation,
  type WorktreePreparationDeps,
  type WorktreePreparationError,
} from "../usecase/worktree-preparation";

export type WorktreePreparationRunnerOptions = {
  database: () => OpenedDatabase;
  git?: WorktreeGitPort;
  activity?: WorktreeActivity;
  now(): number;
  schedule: (callback: () => void, milliseconds: number) => () => void;
  fetchTimeoutMs?: number;
  changed(conversationId: string, projectId: string): void;
  deliver(conversationId: string): Promise<void>;
  serial<T>(id: string, run: () => Promise<T>): Promise<T>;
  log?(message: string, error?: unknown): void;
};

const defaultSchedule = (callback: () => void, milliseconds: number) => {
  const timer = setTimeout(callback, milliseconds);
  return () => clearTimeout(timer);
};

type Task = {
  controller: AbortController;
  done: Promise<void>;
  projectId: string;
};

export class WorktreePreparationRunner {
  private tasks = new Map<string, Task>();
  private readonly options: WorktreePreparationRunnerOptions;
  private deps: WorktreePreparationDeps;

  constructor(options: WorktreePreparationRunnerOptions) {
    this.options = options;
    const git = options.git ?? createWorktreeGit(createGitCli());
    const activity =
      options.activity ?? createWorktreeActivity(options.database().directories.state);
    this.deps = {
      repository: createWorktreePreparationRepository(() => options.database().db),
      worktrees: createWorktreeRepository(() => options.database().db),
      git,
      now: () => options.now(),
      schedule: (callback, milliseconds) =>
        (options.schedule ?? defaultSchedule)(callback, milliseconds),
      ...(options.fetchTimeoutMs === undefined ? {} : { fetchTimeoutMs: options.fetchTimeoutMs }),
      changed: (conversationId, projectId) => options.changed(conversationId, projectId),
      deliver: (conversationId) => options.deliver(conversationId),
      acquire: (worktreeId) => activity.acquire([worktreeId]),
      ...(options.log ? { log: (message, error) => options.log?.(message, error) } : {}),
    };
  }

  start(input: {
    conversationId: string;
    worktreeId: string;
    projectId: string;
    lease: WorktreeActivityLease;
  }): void {
    const controller = new AbortController();
    let resolveDone: () => void = () => {};
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const task: Task = { controller, done, projectId: input.projectId };
    this.tasks.set(input.conversationId, task);
    setTimeout(() => {
      void this.run(input, task)
        .catch((error) => this.options.log?.("worktree の作成に失敗しました。", error))
        .finally(() => {
          if (this.tasks.get(input.conversationId) === task)
            this.tasks.delete(input.conversationId);
          resolveDone();
        });
    }, 10);
  }

  private async run(
    input: {
      conversationId: string;
      worktreeId: string;
      projectId: string;
      lease: WorktreeActivityLease;
    },
    task: Task,
  ): Promise<void> {
    await runWorktreePreparation({ ...input, signal: task.controller.signal }, this.deps);
  }

  async retry(
    conversationId: string,
  ): Promise<Result<{ result: "started" }, WorktreePreparationError>> {
    return this.options.serial(
      conversationId,
      async (): Promise<Result<{ result: "started" }, WorktreePreparationError>> => {
        const result = await retryWorktreePreparation(conversationId, this.deps);
        if (result.isErr()) return err(result.error);
        this.start(result.value);
        return ok({ result: "started" as const });
      },
    );
  }

  recover(): string[] {
    return recoverInterruptedPreparations(this.deps);
  }

  async abortProject(projectId: string): Promise<void> {
    const active = [...this.tasks.entries()].filter(([, task]) => task.projectId === projectId);
    for (const [, task] of active) task.controller.abort(worktreeProjectRemovedMessage);
    await Promise.all(active.map(([, task]) => task.done));
    await abortPreparingForProject(projectId, worktreeProjectRemovedMessage, this.deps);
  }

  async shutdown(): Promise<void> {
    const active = [...this.tasks.values()];
    for (const task of active) task.controller.abort(worktreeInterruptedMessage);
    await Promise.all(active.map((task) => task.done));
    this.deps.repository.failPreparing(worktreeInterruptedMessage, this.options.now());
  }
}
