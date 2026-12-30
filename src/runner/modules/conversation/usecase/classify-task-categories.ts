import type { TimelineEntry } from "../../../../shared/progress/schema";
import { replayTaskSpans } from "../../../../shared/progress/timeline-replay";
import type { Agent, ApiProvider } from "../../../../shared/agent";
import type { TaskCategory } from "../../../../shared/stats/categories";
import type { AgentPort } from "../../../../shared/agent-port";
import type { Clock } from "../../../../shared/clock";
import type { ConversationKind } from "../../../../shared/conversation/api";
import { updateGateRetryMs, type UpdateGate } from "../../../../shared/settings/update-gate";
import {
  readCategoryPairs,
  taskCategoryPrompt,
  taskCategorySystem,
} from "../domain/task-category-prompt";

export type SavedCategory = { title: string; category: TaskCategory | null; failures: number };
export type PlannedConversation = {
  id: string;
  kind: ConversationKind;
  agent: Agent;
  apiProvider: ApiProvider | null;
  selectedModel: string | null;
  journal: readonly TimelineEntry[];
};
export type CategoryTarget = {
  conversationId: string;
  taskId: string;
  title: string;
  parentTitle: string | null;
  kind: ConversationKind;
  agent: Agent;
  apiProvider: ApiProvider | null;
  selectedModel: string | null;
  failures: number;
};
export type CategoryResult = {
  conversationId: string;
  taskId: string;
  title: string;
  category: TaskCategory | null;
  failures: number;
  classifiedAt: number | null;
};
export type TaskCategoryRepository = {
  read(): {
    conversations: PlannedConversation[];
    saved: ReadonlyMap<string, ReadonlyMap<string, SavedCategory>>;
  };
  valid(targets: readonly CategoryTarget[]): boolean;
  save(results: readonly CategoryResult[]): void;
};

const failureLimit = 3;
const batchSize = 100;
const callLimit = 10;
const timeoutMs = 30_000;
export const classifyIntervalMs = 10 * 60_000;

export function classificationTargets(
  conversations: readonly PlannedConversation[],
  saved: ReadonlyMap<string, ReadonlyMap<string, SavedCategory>>,
): CategoryTarget[] {
  return conversations.flatMap((conversation) =>
    replayTaskSpans(conversation.journal).flatMap((span) => {
      if (!span.leaf || span.status !== "completed" || span.category !== null) return [];
      const row = saved.get(conversation.id)?.get(span.id);
      const same = row?.title === span.title;
      if (same && (row.category !== null || row.failures >= failureLimit)) return [];
      return [
        {
          conversationId: conversation.id,
          taskId: span.id,
          title: span.title,
          parentTitle: span.parentTitle,
          kind: conversation.kind,
          agent: conversation.agent,
          apiProvider: conversation.apiProvider,
          selectedModel: conversation.selectedModel,
          failures: same ? row.failures : 0,
        },
      ];
    }),
  );
}

export function batches(targets: readonly CategoryTarget[]): CategoryTarget[][] {
  const byAgent = new Map<string, CategoryTarget[]>();
  for (const target of targets) {
    const key = `${target.agent}:${target.apiProvider}:${target.selectedModel ?? ""}`;
    byAgent.set(key, [...(byAgent.get(key) ?? []), target]);
  }
  const list: CategoryTarget[][] = [];
  for (const group of byAgent.values())
    for (let index = 0; index < group.length; index += batchSize)
      list.push(group.slice(index, index + batchSize));
  return list.slice(0, callLimit);
}

export function createTaskCategoryClassifier(deps: {
  repo: TaskCategoryRepository;
  agent: Pick<AgentPort, "complete">;
  clock: Clock;
  gate?: UpdateGate;
  log: (message: string, error?: unknown) => void;
}) {
  const { repo, agent, clock, log, gate } = deps;
  const shutdown = new AbortController();
  let running: Promise<void> | undefined;
  let cancel: (() => void) | undefined;

  async function call(
    batch: CategoryTarget[],
  ): Promise<Map<number, TaskCategory> | null | "stop" | "discard"> {
    const deadline = new AbortController();
    const signal = AbortSignal.any([shutdown.signal, deadline.signal]);
    const timer = clock.setTimeout(() => deadline.abort(), timeoutMs);
    let onAbort = () => {};
    try {
      const aborted = new Promise<"stop">((resolve) => {
        onAbort = () => resolve("stop");
        signal.addEventListener("abort", onAbort, { once: true });
      });
      if (!repo.valid(batch)) return "discard";
      const result = await Promise.race([
        agent.complete({
          agent: batch[0]!.agent,
          apiProvider: batch[0]!.apiProvider,
          selectedModel: batch[0]!.selectedModel,
          model: "small",
          purpose: "task_category",
          title: "タスクの分類を振り分ける",
          system: taskCategorySystem,
          prompt: taskCategoryPrompt(
            batch.map((target, index) => ({ ...target, number: index + 1 })),
          ),
          signal,
        }),
        aborted,
      ]);
      if (result === "stop") {
        if (deadline.signal.aborted)
          log("タスクの分類の振り分けが 30 秒以内に終わりませんでした。");
        return "stop";
      }
      if (result.isErr()) {
        log(`タスクの分類を振り分けられませんでした: ${result.error.message}`);
        return "stop";
      }
      if (!repo.valid(batch)) return "discard";
      return readCategoryPairs(
        result.value.text,
        batch.map((_target, index) => index + 1),
      );
    } finally {
      timer();
      signal.removeEventListener("abort", onAbort);
    }
  }

  async function runOnce(): Promise<void> {
    try {
      const { conversations, saved } = repo.read();
      for (const batch of batches(classificationTargets(conversations, saved))) {
        if (shutdown.signal.aborted) return;
        const pairs = await call(batch);
        if (pairs === "stop") return;
        if (pairs === "discard") continue;
        const now = clock.now();
        repo.save(
          batch.map((target, index) => {
            const category = pairs?.get(index + 1);
            return {
              conversationId: target.conversationId,
              taskId: target.taskId,
              title: target.title,
              category: category ?? null,
              failures: category ? 0 : target.failures + 1,
              classifiedAt: category ? now : null,
            };
          }),
        );
      }
    } catch (error) {
      log("タスクの分類を振り分けられませんでした。", error);
    }
  }

  function trigger() {
    if (running || shutdown.signal.aborted) return;
    running = runOnce().finally(() => {
      running = undefined;
    });
  }
  function arm(delay: number) {
    cancel = clock.setTimeout(() => {
      if (shutdown.signal.aborted) return;
      if (gate?.isActive()) {
        arm(updateGateRetryMs);
        return;
      }
      trigger();
      arm(classifyIntervalMs);
    }, delay);
  }

  return {
    start() {
      if (gate?.isActive()) arm(updateGateRetryMs);
      else {
        trigger();
        arm(classifyIntervalMs);
      }
    },
    busy: () => running !== undefined,
    idle: () => running ?? Promise.resolve(),
    async stop() {
      cancel?.();
      shutdown.abort();
      await running;
    },
  };
}
