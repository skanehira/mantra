import { setTimeout } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { and, desc, eq, isNotNull, isNull, lte, or } from "drizzle-orm";
import { err, ok, type Result } from "neverthrow";
import type { OpenedDatabase } from "../../../../shared/db/open";
import {
  conversationMergeApprovals,
  conversationMergeQueue,
  conversationPrMerges,
  conversationPullRequests,
  conversationStageEvents,
  conversations,
  stockItems,
} from "../../../../shared/db/schema";
import { STOCK_SEND_SETTLEMENT_TIMEOUT_MS } from "../../../../shared/ipc";
import { stockSendOperation, stockSendReceipt } from "../../../../shared/stock-send-receipts";
import { readAgentRevision } from "../../../../shared/conversation/sqlite-agent-switch";
import { staleAgentMessage } from "../../../../shared/conversation/agent-switch";
import {
  expiredStockSendMessage,
  unresolvedStockSendMessage,
  type StockSendResponse,
} from "../../../../shared/stock";
import type { StockDependencies, StockError, StockSendPreparation } from "../domain/ports";

type RetryClock = {
  now(): number;
  wait(delayMs: number): Promise<void>;
};
const systemClock: RetryClock = {
  now: () => performance.now(),
  wait: (delayMs) => setTimeout(delayMs),
};
const unresolved = {
  code: "internal" as const,
  message: unresolvedStockSendMessage,
};

function sqliteBusy(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    (error.code === "SQLITE_BUSY" || error.code.startsWith("SQLITE_BUSY_"))
  );
}

function transaction<T>(
  { db, sqlite }: OpenedDatabase,
  operation: (tx: Parameters<Parameters<OpenedDatabase["db"]["transaction"]>[0]>[0]) => T,
): T {
  const timeout = sqlite.pragma("busy_timeout", { simple: true }) as number;
  sqlite.pragma("busy_timeout = 0");
  try {
    return db.transaction(operation, { behavior: "immediate" });
  } finally {
    sqlite.pragma(`busy_timeout = ${timeout}`);
  }
}

function settle(
  database: OpenedDatabase,
  id: string,
  attemptId: string,
  interrupted: boolean,
  acknowledged?: StockSendResponse,
) {
  return transaction(database, (tx) => {
    const saved = stockSendReceipt(tx, attemptId, id).settle(interrupted, acknowledged);
    const closedAt = saved?.closedAt ?? null;
    const previousStage =
      closedAt === null
        ? undefined
        : tx
            .select({ stage: conversations.stage })
            .from(conversations)
            .where(
              and(
                eq(conversations.id, id),
                eq(conversations.closedAt, closedAt),
                isNotNull(conversations.stage),
                or(
                  isNull(conversations.stageChangedAt),
                  lte(conversations.stageChangedAt, closedAt),
                ),
              ),
            )
            .get();
    const stageCleared =
      closedAt !== null &&
      tx
        .update(conversations)
        .set({ stage: null, stageChangedAt: null, stageManual: false })
        .where(
          and(
            eq(conversations.id, id),
            eq(conversations.closedAt, closedAt),
            isNotNull(conversations.stage),
            or(isNull(conversations.stageChangedAt), lte(conversations.stageChangedAt, closedAt)),
          ),
        )
        .run().changes === 1;
    if (stageCleared && previousStage?.stage === "merge_approval")
      tx.delete(conversationMergeApprovals)
        .where(
          and(
            eq(conversationMergeApprovals.conversationId, id),
            isNull(conversationMergeApprovals.mergedAt),
          ),
        )
        .run();
    if (closedAt !== null || (stageCleared && previousStage?.stage === "merge_approval")) {
      tx.delete(conversationMergeQueue).where(eq(conversationMergeQueue.conversationId, id)).run();
      tx.delete(conversationPrMerges).where(eq(conversationPrMerges.conversationId, id)).run();
    }
    const reopened =
      closedAt !== null &&
      tx
        .update(conversations)
        .set({ closedAt: null })
        .where(and(eq(conversations.id, id), eq(conversations.closedAt, closedAt)))
        .run().changes === 1;
    if (reopened) {
      const events = tx
        .select({ stage: conversationStageEvents.stage })
        .from(conversationStageEvents)
        .where(eq(conversationStageEvents.conversationId, id))
        .orderBy(desc(conversationStageEvents.seq))
        .all();
      const prs = tx
        .select({ state: conversationPullRequests.state })
        .from(conversationPullRequests)
        .where(eq(conversationPullRequests.conversationId, id))
        .all();
      const counted = prs.filter((pr) => pr.state !== "closed" && pr.state !== "not_found");
      const stage =
        counted.length === 0
          ? "reply"
          : counted.every((pr) => pr.state === "merged")
            ? "merged"
            : "pr";
      const last = events[0]?.stage ?? "reply";
      if (last !== stage) {
        const row = tx
          .select({ seq: conversationStageEvents.seq })
          .from(conversationStageEvents)
          .where(eq(conversationStageEvents.conversationId, id))
          .orderBy(desc(conversationStageEvents.seq))
          .limit(1)
          .get();
        tx.insert(conversationStageEvents)
          .values({
            conversationId: id,
            seq: (row?.seq ?? 0) + 1,
            stage,
            trigger: "reopen",
            at: Date.now(),
          })
          .run();
      }
    }
    return { recovered: saved?.response ?? null, reopened, stageCleared };
  });
}

async function withSettlementRetry<T>(
  operation: () => T,
  clock: RetryClock,
): Promise<Result<T, StockError>> {
  const deadline = clock.now() + STOCK_SEND_SETTLEMENT_TIMEOUT_MS;
  do {
    try {
      return ok(operation());
    } catch (error) {
      if (!sqliteBusy(error)) return err(unresolved);
      const remaining = deadline - clock.now();
      if (remaining <= 0) return err(unresolved);
      await clock.wait(Math.min(50, remaining));
    }
  } while (clock.now() < deadline);
  return err(unresolved);
}

export function createStockSendPreparation(
  database: () => OpenedDatabase,
  clock: RetryClock = systemClock,
  newAttemptId: () => string = randomUUID,
): StockDependencies["prepareSend"] {
  return (id, { kinds, stockIds, expectedAgentRevision = 0 }, operationId) =>
    withSettlementRetry(() => {
      const opened = database();
      return transaction(opened, (tx): StockSendPreparation => {
        const conversation = tx
          .select({ id: conversations.id, kind: conversations.kind })
          .from(conversations)
          .where(eq(conversations.id, id))
          .get();
        if (!conversation)
          return {
            status: "refused",
            error: { code: "not_found", message: "会話が見つかりません。" },
          };
        if (conversation.kind === "thread")
          return {
            status: "refused",
            error: { code: "conflict", message: "スレッドからはストックを送れません。" },
          };
        const operation =
          operationId === undefined ? undefined : stockSendOperation(tx, operationId);
        const saved = operation?.read();
        if (saved === null)
          return {
            status: "refused",
            error: { code: "internal", message: expiredStockSendMessage },
          };
        const previous = saved && stockSendReceipt(tx, saved.attemptId, id);
        if (saved && previous?.settle(false))
          return { status: "received", attemptId: saved.attemptId };

        const revision = readAgentRevision(opened.sqlite, id);
        const stale: StockSendPreparation = {
          status: "refused",
          error: { code: "conflict", message: staleAgentMessage },
        };
        if (
          revision !== expectedAgentRevision ||
          (saved && saved.expectedAgentRevision !== revision)
        )
          return stale;

        let selected = saved;
        if (operation && !saved) {
          const requested = stockIds === undefined ? null : new Set(stockIds);
          const ids = tx
            .select({ id: stockItems.id, kind: stockItems.kind })
            .from(stockItems)
            .where(and(eq(stockItems.conversationId, id), eq(stockItems.state, "stocked")))
            .all()
            .filter(
              (item) =>
                (kinds === "all" ||
                  item.kind === (kinds === "questions" ? "question" : "instruction")) &&
                (requested === null || requested.has(item.id)),
            )
            .map((item) => item.id);
          selected = operation.save(
            { kinds, stockIds: ids, expectedAgentRevision },
            newAttemptId(),
          );
        }
        if (operation && saved && previous?.isCancelled())
          selected = operation.replaceAttempt(saved, newAttemptId());

        return {
          status: "ready",
          input: {
            kinds: selected?.kinds ?? kinds,
            stockIds: selected?.stockIds ?? stockIds,
            attempt_id: selected?.attemptId ?? newAttemptId(),
            ...(revision === 0 ? {} : { expectedAgentRevision: revision }),
          },
        };
      });
    }, clock);
}

export function createStockSendSettlement(
  database: () => OpenedDatabase,
  clock: RetryClock = systemClock,
): StockDependencies["settleSend"] {
  return (id, attemptId, interrupted, acknowledged) =>
    withSettlementRetry(() => settle(database(), id, attemptId, interrupted, acknowledged), clock);
}
