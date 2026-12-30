import type { Result } from "neverthrow";
import type { AgentPort } from "../../../../shared/agent-port";
import type { Clock } from "../../../../shared/clock";
import type {
  AdmissionRuntime,
  DeliveryError,
  DeliveryOptions,
  InputAcceptance,
  OperationError,
  SendInput,
  StartInput,
} from "../../../../shared/conversation/operation";
import type { RunOptions } from "../../../../shared/conversation/run-options";
import type { ConversationStore, SendResult } from "../../../../shared/conversation/store";
import type { ConversationEvent, StoredEvent } from "../../../../shared/events";
import type { ImagePort } from "../../../../shared/images/ports";

export type StockConversationPart = "queue" | "stock";

export type StockConversationPort = AdmissionRuntime & {
  store: ConversationStore;
  closing: boolean;
  releases: { has(id: string): boolean };
  serial<T, E extends DeliveryError>(
    id: string,
    operation: () => Promise<Result<T, E>>,
    callerCancelled?: () => boolean,
    options?: { allowedDuringUpdate?: boolean },
  ): Promise<Result<T, E | OperationError>>;
  record(
    id: string,
    events: ConversationEvent[],
    before?: () => void,
    unchanged?: () => boolean,
    beforeCommit?: (recorded: readonly StoredEvent[]) => void,
  ): StoredEvent[];
  partsChanged(id: string, parts: StockConversationPart[]): void;
  restoreWorktree(id: string): Promise<void>;
  deliver(
    id: string,
    input: SendInput,
    acceptance?: InputAcceptance,
    options?: DeliveryOptions,
  ): Promise<Result<SendResult, OperationError>>;
  start(
    input: StartInput,
    firstInput?: { message: SendInput; acceptance(id: string): InputAcceptance },
  ): Promise<Result<{ conversationId: string }, DeliveryError>>;
  runOptions: RunOptions;
  options: {
    clock: Clock;
    id: () => string;
    log: (context: { conversationId: string }, message: string, error?: unknown) => void;
    images: ImagePort;
    agent: AgentPort;
  };
};
