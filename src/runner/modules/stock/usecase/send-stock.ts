import { staleAgentMessage } from "../../../../shared/conversation/agent-switch";
import { prepareAcceptance } from "../../../../shared/conversation/run-options";
import type { StockSendIpcInput } from "../../../../shared/ipc";
import type { StockSendReceipt } from "../../../../shared/stock-send-receipts";
import { err, ok, type Result } from "neverthrow";
import { missingStockImageMessage, type StockSendResponse } from "../../../../shared/stock";
import type { ImagePort } from "../../../../shared/images/ports";
import {
  activeStates,
  conflict,
  type DeliveryError,
  type OperationError,
} from "../../../../shared/conversation/operation";
import { withConversationAdmission } from "../../../../shared/conversation/operation";
import type { Conversation } from "../../../../shared/conversation/store";
import type { StockConversationPort } from "../domain/conversation-port";
import { formatStockInstructions, formatStockItem } from "../domain/message-format";
import type { OutgoingStock, OutgoingStockRepository } from "../domain/ports";
import { canForkStockHistory, startStockThread } from "./start-stock-thread";
import { cancelledStockSend, stockChanged, StockSendRefused } from "./stock-send-refused";
import { worktreePreparationBlockedMessage } from "../../../../shared/workspace/worktree-preparation";

export type SendStockDependencies = {
  runtime: StockConversationPort;
  repository: OutgoingStockRepository;
  stale(item: OutgoingStock): Promise<boolean>;
  receipt(attemptId: string, conversationId: string): StockSendReceipt;
  images: ImagePort;
};

const imageAvailable = (deps: SendStockDependencies, conversationId: string, imageId: string) => {
  const image = deps.images.read(conversationId, imageId);
  return image.isOk() || image.error.code !== "invalid_input";
};

export function createSendStock(deps: SendStockDependencies) {
  const { runtime, repository } = deps;
  return (id: string, input: StockSendIpcInput, cancelled: () => boolean) => {
    const sendInConversation = async (
      parent: Conversation,
    ): Promise<Result<StockSendResponse, DeliveryError>> => {
      if (parent.kind === "thread") return err(conflict("スレッドからはストックを送れません。"));
      if (runtime.closing) return err(cancelledStockSend);
      const receipt = input.attempt_id ? deps.receipt(input.attempt_id, id) : undefined;
      const prior = receipt?.settle(false);
      if (prior) return ok(prior.response);
      if ((input.expectedAgentRevision ?? 0) !== runtime.store.agentRevision(id))
        return err(conflict(staleAgentMessage));
      const ids = input.stockIds === undefined ? undefined : new Set(input.stockIds);
      const selected = repository.list(id).filter((item) => ids === undefined || ids.has(item.id));
      const hasMissingImages = (item: OutgoingStock) =>
        item.images.some((imageId) => !imageAvailable(deps, item.conversationId, imageId));
      const failedInstructions = selected
        .filter((item) => item.kind === "instruction" && input.kinds !== "questions")
        .filter(hasMissingImages)
        .map((item) => ({
          stockId: item.id,
          error: {
            code: "missing_image" as const,
            message: missingStockImageMessage("instruction"),
          },
        }));
      const instructions =
        input.kinds === "questions"
          ? []
          : selected.filter((item) => item.kind === "instruction" && !hasMissingImages(item));
      const questions =
        input.kinds === "instructions" ? [] : selected.filter((item) => item.kind === "question");
      const preparation = runtime.store.preparation(id);
      if (
        preparation !== null &&
        preparation.state !== "ready" &&
        questions.some((question) => !hasMissingImages(question))
      )
        return err(conflict(worktreePreparationBlockedMessage(preparation.state, "use")));
      if (
        receipt &&
        !runtime.store.transaction(
          () => !cancelled() && !runtime.closing && receipt.start(questions.map(({ id }) => id)),
        )
      )
        return err(cancelledStockSend);
      const expired = () => cancelled() || runtime.closing || receipt?.isActive() === false;
      const sourceSession =
        questions.some((question) => !hasMissingImages(question)) &&
        canForkStockHistory(runtime, parent)
          ? parent.sessionId
          : null;
      const delivery =
        instructions.length > 0
          ? await sendInstructions(parent, instructions, deps, expired, receipt)
          : ok<null, DeliveryError>(null);
      if (delivery.isErr()) return err(delivery.error);
      if (questions.some((question) => !hasMissingImages(question)))
        await runtime.restoreWorktree(id);
      const current = runtime.store.get(id) ?? parent;
      const source = {
        ...parent,
        cwd: current.cwd,
        worktreeId: current.worktreeId,
        removedWorktreeId: current.removedWorktreeId,
      };
      const results: StockSendResponse["questions"] = [];
      for (const question of questions) {
        if (expired()) return err(cancelledStockSend);
        const outcome: StockSendResponse["questions"][number] = hasMissingImages(question)
          ? {
              stockId: question.id,
              ok: false,
              error: {
                code: "missing_image",
                message: missingStockImageMessage("question"),
              },
            }
          : await startStockThread(
              runtime,
              repository,
              source,
              sourceSession,
              question,
              await deps.stale(question),
              expired,
              receipt,
            );
        if (!outcome.ok && receipt)
          runtime.store.transaction(() => {
            if (!expired()) receipt.question(outcome);
          });
        results.push(outcome);
      }
      if (expired()) return err(cancelledStockSend);
      const response = {
        instructions: { count: instructions.length, delivery: delivery.value },
        questions: results,
        ...(failedInstructions.length ? { failedInstructions } : {}),
      };
      if (receipt) runtime.store.transaction(() => receipt.complete(response));
      return ok(response);
    };
    return withConversationAdmission(runtime, id, "stock", cancelled, sendInConversation);
  };
}

async function sendInstructions(
  parent: Conversation,
  items: OutgoingStock[],
  deps: SendStockDependencies,
  cancelled: () => boolean,
  receipt: StockSendReceipt | undefined,
): Promise<Result<"delivered" | "queued", DeliveryError>> {
  const { runtime, repository } = deps;
  const id = parent.id;
  const withStaleQuotes = async () => {
    const itemsWithStaleQuotes: OutgoingStock[] = [];
    for (const item of items) {
      if (cancelled() || runtime.closing) throw new StockSendRefused(cancelledStockSend);
      itemsWithStaleQuotes.push({ ...item, stale: await deps.stale(item) });
    }
    return itemsWithStaleQuotes;
  };
  const sameWorkspace = (a: Conversation | null, b: Conversation) =>
    a?.cwd === b.cwd && a.worktreeId === b.worktreeId;
  let current = parent;
  const check = (): OperationError | null => {
    if (cancelled() || runtime.closing) return cancelledStockSend;
    if (!sameWorkspace(runtime.store.get(id), current)) return stockChanged;
    return null;
  };
  const verify = () => {
    const failure = check();
    if (failure) throw new StockSendRefused(failure);
  };
  const markSent = (item: OutgoingStock, now: number) => {
    if (!repository.markSent(item, { at: now })) throw new StockSendRefused(stockChanged);
  };
  let release: (() => void) | undefined;
  try {
    let messages = await withStaleQuotes();
    const images = items.flatMap((item) => item.images);
    const input = { text: formatStockInstructions(messages), origin: "stock" as const, images };
    verify();
    const allowed = await runtime.runOptions.allowDelivery(parent, input);
    if (allowed.isErr()) return err(allowed.error);
    const afterGuard = runtime.store.get(id);
    if (!afterGuard) return err({ code: "not_found", message: "会話が見つかりません。" });
    if (!sameWorkspace(afterGuard, current)) {
      current = afterGuard;
      messages = await withStaleQuotes();
      input.text = formatStockInstructions(messages);
    }
    verify();
    current = runtime.store.get(id)!;
    const preparation = runtime.store.preparation(id);
    const blocked = preparation !== null && preparation.state !== "ready";
    const rejection = blocked
      ? undefined
      : runtime.runOptions.rejectReviewedDesign(
          current,
          input,
          {
            events: [],
            check,
            checkBeforeCommit: check,
            before: () => {
              const now = runtime.options.clock.now();
              items.forEach((item) => markSent(item, now));
              receipt?.instructions({ count: items.length, delivery: "delivered" }, current.ended);
            },
          },
          { ids: items.map(({ id }) => id) },
        );
    if (rejection) {
      const result = await rejection;
      if (result.isErr()) return err(result.error);
      runtime.partsChanged(id, ["stock"]);
      return ok("delivered");
    }
    if (blocked || activeStates.includes(current.runState)) {
      const queuedIds = messages.map(() => runtime.options.id());
      const guidanceId = runtime.options.id();
      const prepared = runtime.runOptions.prepareQueue(current, input, cancelled, [
        ...queuedIds,
        guidanceId,
      ]);
      if (prepared.isErr()) return err(prepared.error);
      const { suffix } = prepared.value;
      try {
        runtime.record(
          id,
          [],
          () => {
            verify();
            prepared.value.before?.();
            const now = runtime.options.clock.now();
            const last = runtime.store.queue(id).at(-1)?.position ?? 0;
            for (const [index, item] of messages.entries()) {
              markSent(item, now);
              runtime.store.enqueue({
                id: queuedIds[index]!,
                conversationId: id,
                stockItemId: item.id,
                text: formatStockItem(item),
                images: item.images,
                position: last + index + 1,
                clientId: null,
                createdAt: now,
              });
            }
            if (suffix)
              runtime.store.enqueue({
                id: guidanceId,
                conversationId: id,
                text: suffix,
                images: [],
                position: last + messages.length + 1,
                deliveryContext: { originalRanges: [], guidanceFor: queuedIds },
                clientId: null,
                createdAt: now,
              });
            receipt?.instructions(
              { count: messages.length, delivery: "queued" },
              runtime.store.get(id)?.ended ?? false,
            );
          },
          undefined,
          verify,
        );
      } catch (error) {
        prepared.value.rejected?.();
        throw error;
      }
      prepared.value.committed?.();
      runtime.partsChanged(id, ["queue", "stock"]);
      return ok("queued");
    }
    await runtime.restoreWorktree(id);
    const restored = runtime.store.get(id);
    if (restored && !sameWorkspace(restored, current)) {
      current = restored;
      messages = await withStaleQuotes();
      input.text = formatStockInstructions(messages);
    }
    const prepared = await runtime.runOptions.prepareDelivery(current, input, "message", cancelled);
    if (prepared.isErr()) return err(prepared.error);
    const { input: instruction, committed, rejected, prefix, suffix } = prepared.value;
    release = prepared.value.release;
    current = runtime.store.get(id) ?? current;
    const result = await runtime.deliver(
      id,
      {
        ...instruction,
        deliveryContext: {
          originalRanges: [],
          ...instruction.deliveryContext,
          stockIds: items.map(({ id }) => id),
        },
      },
      prepareAcceptance(prepared.value, {
        events: [],
        check,
        checkBeforeCommit: () => {
          if (cancelled() || runtime.closing) return cancelledStockSend;
          const workspace = prepared.value.workspace;
          const latest = runtime.store.get(id);
          return workspace
            ? latest?.cwd === workspace.path && latest.worktreeId === workspace.id
              ? null
              : stockChanged
            : check();
        },
        before: () => {
          const now = runtime.options.clock.now();
          items.forEach((item) => markSent(item, now));
          receipt?.instructions(
            { count: items.length, delivery: "delivered" },
            runtime.store.get(id)?.ended ?? false,
          );
        },
      }),
      { reopensAfterAcceptance: "stock", prefix, suffix, checkStage: "owner" },
    );
    if (result.isErr()) {
      rejected?.();
      return err(result.error);
    }
    committed?.();
    runtime.partsChanged(id, ["stock"]);
    return ok(result.value.result);
  } catch (error) {
    if (error instanceof StockSendRefused) return err(error.error);
    throw error;
  } finally {
    release?.();
  }
}
