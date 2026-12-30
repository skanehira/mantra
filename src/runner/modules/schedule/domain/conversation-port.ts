import type { Result } from "neverthrow";
import type {
  DeliveryError,
  InputAcceptance,
  SendInput,
  StartInput,
} from "../../../../shared/conversation/operation";
import type { Conversation, SendResult } from "../../../../shared/conversation/store";

export type ScheduleConversationPort = {
  store: { get(id: string): Conversation | null };
  send(id: string, input: SendInput): Promise<Result<SendResult, DeliveryError>>;
  start(
    input: StartInput,
    firstInput?: { message: SendInput; acceptance(id: string): InputAcceptance },
  ): Promise<Result<{ conversationId: string }, DeliveryError>>;
};
