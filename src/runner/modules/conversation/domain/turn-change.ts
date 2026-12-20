import type { ConversationEvent } from "../../../../shared/events";

function changesTurn(event: ConversationEvent): boolean {
  switch (event.type) {
    case "user_message":
    case "answer":
    case "resumed":
    case "turn_end":
    case "stopped":
    case "agent_changed":
    case "api_provider_changed":
    case "model_changed":
    case "session_restarted":
    case "retracted":
    case "auto_closed":
      return true;
    default:
      return false;
  }
}

export function turnChangedAfter(
  events: readonly (ConversationEvent & { seq: number })[],
  fromSeq: number,
): boolean {
  return events.some((event) => event.seq > fromSeq && changesTurn(event));
}
