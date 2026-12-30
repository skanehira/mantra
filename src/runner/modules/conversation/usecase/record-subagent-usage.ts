import type { SubagentHistory } from "../../../../shared/agent-port";
import type { Clock } from "../../../../shared/clock";
import type { ConversationStore } from "../../../../shared/conversation/store";
import { subagentTokensFromHistory } from "../domain/subagent-tokens";
import type { ModelTokens } from "../../../../shared/events";

type PendingRow = ReturnType<ConversationStore["pendingSubagentUsage"]>[number];
type Deps = {
  store: Pick<
    ConversationStore,
    "pendingSubagentUsage" | "saveSubagentUsageByModel" | "abandonSubagentUsage"
  >;
  history?: SubagentHistory | (() => SubagentHistory | undefined);
  clock: Pick<Clock, "now" | "setTimeout">;
  warn?: (message: string, error: unknown) => void;
};

const retryOffsets = [1_000, 3_000, 10_000, 30_000];

export class SubagentUsageRecorder {
  private deps: Deps;
  private timers = new Map<string, () => void>();
  private reading = new Set<string>();
  private queued = new Set<string>();
  private closed = false;

  constructor(deps: Deps) {
    this.deps = deps;
  }

  private key(row: Pick<PendingRow, "conversationId" | "startSeq" | "endSeq">) {
    return `${row.conversationId}:${row.startSeq}:${row.endSeq}`;
  }

  private pending(
    conversationId: string,
    startSeq: number,
    endSeq: number,
  ): PendingRow | undefined {
    return this.deps.store
      .pendingSubagentUsage()
      .find(
        (row) =>
          row.conversationId === conversationId &&
          row.startSeq === startSeq &&
          row.endSeq === endSeq,
      );
  }

  ended(conversationId: string, startSeq: number, endSeq: number): void {
    const row = this.pending(conversationId, startSeq, endSeq);
    if (row) void this.read(row, false);
  }

  turnEnded(conversationId: string): void {
    for (const row of this.deps.store.pendingSubagentUsage())
      if (row.conversationId === conversationId) void this.read(row, false);
  }

  recover(): void {
    const now = this.deps.clock.now();
    for (const row of this.deps.store.pendingSubagentUsage())
      void this.read(row, now - row.endedAt >= 30_000);
  }

  close(): void {
    this.closed = true;
    for (const cancel of this.timers.values()) cancel();
    this.timers.clear();
  }

  private async read(row: PendingRow, lastRead: boolean): Promise<void> {
    if (this.closed) return;
    const key = this.key(row);
    if (this.reading.has(key)) {
      this.queued.add(key);
      return;
    }
    this.reading.add(key);
    try {
      await this.attempt(row, lastRead);
    } finally {
      this.reading.delete(key);
      if (this.queued.delete(key) && !this.closed) {
        const current = this.pending(row.conversationId, row.startSeq, row.endSeq);
        if (current) void this.read(current, false);
      }
    }
  }

  private async attempt(row: PendingRow, lastRead: boolean): Promise<void> {
    const history =
      typeof this.deps.history === "function" ? this.deps.history() : this.deps.history;
    if (!history) return;
    let tokens: ModelTokens[] | null = null;
    let failure: unknown = null;
    for (const cwd of [row.cwd, null]) {
      const result = await history.read(row.sessionId, row.taskId, cwd).catch((error) => {
        failure = error;
        return null;
      });
      if (result === null) {
        if (cwd === null) continue;
        continue;
      }
      if (result.isErr()) {
        failure = result.error;
        continue;
      }
      tokens = subagentTokensFromHistory(result.value, row.messageIds);
      if (tokens !== null) break;
    }
    if (tokens !== null) {
      this.deps.store.saveSubagentUsageByModel(
        row.conversationId,
        row.startSeq,
        row.endSeq,
        tokens,
      );
      return;
    }
    if (failure !== null)
      this.deps.warn?.("サブエージェントの利用量の履歴を読めませんでした。", failure);
    const now = this.deps.clock.now();
    const next = retryOffsets.map((offset) => row.endedAt + offset).find((at) => at > now);
    if (lastRead || now - row.endedAt >= 30_000 || next === undefined) {
      this.deps.store.abandonSubagentUsage(row.conversationId, row.startSeq);
      return;
    }
    const key = this.key(row);
    if (this.timers.has(key)) return;
    const cancel = this.deps.clock.setTimeout(() => {
      this.timers.delete(key);
      if (this.closed) return;
      const current = this.pending(row.conversationId, row.startSeq, row.endSeq);
      if (!current) return;
      void this.read(current, this.deps.clock.now() - current.endedAt >= 30_000);
    }, next - now);
    this.timers.set(key, cancel);
  }
}
