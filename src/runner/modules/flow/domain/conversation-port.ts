import type { Result } from "neverthrow";
import type { DeliveryError, OperationError } from "../../../../shared/conversation/operation";
import type { StopIntent } from "../../../../shared/conversation/stop-reason";
import type { ConversationStore } from "../../../../shared/conversation/store";
import type { ConversationEvent, StoredEvent } from "../../../../shared/events";

export type ProjectStopPort = {
  store: Pick<ConversationStore, "list" | "get">;
  closing: boolean;
  serial<T, E extends DeliveryError>(
    id: string,
    operation: () => Promise<Result<T, E>>,
    callerCancelled?: () => boolean,
    options?: { allowedDuringUpdate?: boolean },
  ): Promise<Result<T, E | OperationError>>;
  turnRunning(id: string): boolean;
  interrupt(id: string, intent: StopIntent): Promise<void>;
  record(
    id: string,
    events: ConversationEvent[],
    before?: () => void,
    unchanged?: () => boolean,
    beforeCommit?: (recorded: readonly StoredEvent[]) => void,
  ): StoredEvent[];
  timers: { cancel(id: string): void };
};
