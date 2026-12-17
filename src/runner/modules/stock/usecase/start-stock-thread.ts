import { agentFirstThreadMessage } from "../../../../shared/conversation/agent-switch";
import type { StockSendReceipt } from "../../../../shared/stock-send-receipts";
import type { Conversation } from "../../conversation/domain/conversation-store";
import { activeStates, type ConversationRuntime } from "../../conversation/usecase/runtime";
import type { StockSendResponse } from "../../../../shared/stock";
import { formatThreadQuestion } from "../domain/message-format";
import type { OutgoingStock, OutgoingStockRepository } from "../domain/ports";
import { cancelledStockSend, stockChanged, StockSendRefused } from "./stock-send-refused";

type QuestionResult = StockSendResponse["questions"][number];

export function canForkStockHistory(runtime: ConversationRuntime, source: Conversation): boolean {
  const revision = runtime.store.handoffBoundary(source.id)?.seq ?? 0;
  if (revision > 0)
    return source.sessionId !== null && runtime.store.hasAgentTurn(source.id, revision);
  return (
    source.sessionId !== null &&
    runtime.store
      .events(source.id)
      .some(
        (event) =>
          (event.type === "assistant_text" && event.payload.text.trim().length > 0) ||
          event.type === "tool_use" ||
          event.type === "tool_result" ||
          event.type === "question" ||
          event.type === "permission_request",
      )
  );
}

export async function startStockThread(
  runtime: ConversationRuntime,
  repository: OutgoingStockRepository,
  source: Conversation,
  sourceSession: string | null,
  item: OutgoingStock,
  stale: boolean,
  cancelled: () => boolean,
  receipt: StockSendReceipt | undefined,
): Promise<QuestionResult> {
  const fail = (detail: string): QuestionResult => ({
    stockId: item.id,
    ok: false,
    error: { code: "fork_failed", message: `スレッドを始められませんでした。${detail}` },
  });
  if (sourceSession === null)
    return {
      stockId: item.id,
      ok: false,
      error: {
        code: "no_session",
        message: runtime.store.handoffBoundary(source.id)
          ? agentFirstThreadMessage
          : "元の会話に AI の応答がまだ無いため、スレッドを始められません",
      },
    };
  if (cancelled() || runtime.closing) return fail(cancelledStockSend.message);
  const sameParent = (current: Conversation | null) =>
    current?.id === source.id &&
    current.projectId === source.projectId &&
    current.cwd === source.cwd &&
    current.worktreeId === source.worktreeId &&
    current.agent === source.agent &&
    current.apiProvider === source.apiProvider &&
    (source.agent === "dsh" || current.sessionId === sourceSession);
  try {
    const snapshot = runtime.store.readTimelineSnapshot((reader) => {
      const parent = reader.get(source.id);
      if (!parent || !sameParent(parent)) return null;
      return {
        parentActive: activeStates.includes(parent.runState),
        inheritedTimeline: reader.timelinePlan(source.id),
      };
    });
    if (snapshot === null) return fail(stockChanged.message);
    const { parentActive, inheritedTimeline } = snapshot;
    let sessionId: string | undefined;
    if (source.agent !== "dsh") {
      const fork = await runtime.options.agent.fork(sourceSession, {
        dir: source.cwd,
        agent: source.agent,
        apiProvider: source.apiProvider,
        ...(source.codexImportTools && { codexImportTools: true }),
      });
      if (fork.isErr()) return fail(fork.error.message);
      sessionId = fork.value.sessionId;
    }
    const text = formatThreadQuestion({ ...item, stale }, parentActive);
    const expired = () => (cancelled() || runtime.closing ? cancelledStockSend : null);
    const started = await runtime.start(
      {
        kind: "thread",
        projectId: source.projectId,
        cwd: source.cwd,
        worktreeId: source.worktreeId,
        removedWorktreeId: source.removedWorktreeId ?? null,
        parentConversationId: source.id,
        title: Array.from(item.text.split(/\r?\n/, 1)[0] ?? "")
          .slice(0, 40)
          .join(""),
        sessionId,
        codexImportTools: source.codexImportTools,
        inheritedTimeline,
      },
      {
        message: { text, images: item.images, origin: "stock" },
        acceptance: (threadId) => ({
          events: [],
          check: expired,
          checkBeforeCommit: expired,
          before: () => {
            const latest = runtime.store.get(source.id);
            if (!sameParent(latest)) throw new StockSendRefused(stockChanged);
            if (!repository.markSent(item, { at: runtime.options.clock.now(), threadId }))
              throw new StockSendRefused(stockChanged);
            receipt?.question({ stockId: item.id, ok: true, threadId });
          },
        }),
      },
    );
    if (started.isErr()) return fail(started.error.message);
    const threadId = started.value.conversationId;
    return { stockId: item.id, ok: true, threadId };
  } catch (failure) {
    return fail(failure instanceof Error ? failure.message : "もう一度操作してください。");
  }
}
