import type {
  PublicStatusLine,
  UsageWindow,
  UsageWindowsResponse,
} from "../../../shared/status-line";
import { providerName, type Agent, type ApiProvider } from "../../../shared/agent";

export type StatusLineInput = UsageWindowsResponse & {
  conversation: PublicStatusLine | null;
  conversationAgent?: Agent;
  conversationApiProvider?: ApiProvider | null;
  now: number;
  timeZone?: string;
};

const pad = (value: number) => String(value).padStart(2, "0");

function duration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds >= 3600)
    return `${Math.floor(seconds / 3600)}h${pad(Math.floor(seconds / 60) % 60)}m`;
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m${pad(seconds % 60)}s`;
  return `${seconds}s`;
}

function resetTime(at: number, timeZone: string | undefined): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((value) => value.type === type)?.value ?? "";
  return `${part("month")}/${part("day")} ${part("hour")}:${part("minute")}`;
}

function usageWindow(
  label: string,
  window: UsageWindow | null,
  now: number,
  timeZone: string | undefined,
): string[] {
  if (window === null) return [];
  const reset =
    window.resetsAt !== null && window.resetsAt > now
      ? ` →${resetTime(window.resetsAt, timeZone)}`
      : "";
  return [`${label}:${Math.floor(window.percent)}%${reset}`];
}

function model(
  values: PublicStatusLine,
  agent: Agent | undefined,
  apiProvider: ApiProvider | null | undefined,
): string {
  const name = values.model?.split(" (")[0] ?? "";
  const rest = [
    values.effort ?? "",
    values.thinking ? "think" : "",
    values.fast ? "fast" : "",
  ].filter((part) => part !== "");
  if (name === "") return rest.join(", ");
  const provider = providerName(agent ?? "claude", apiProvider ?? "default");
  return [`${provider} / ${name}`, ...rest].join(", ");
}

export type StatusLineElement = { name: string; value: string };

export function statusLineElements({
  conversation,
  conversationAgent,
  conversationApiProvider,
  windows,
  agents,
  now,
  timeZone,
}: StatusLineInput): StatusLineElement[] {
  const ollamaCloud =
    conversation !== null &&
    conversationAgent === "claude" &&
    (conversationApiProvider ?? "default") === "ollama-cloud";
  const shown = conversationAgent ? [conversationAgent] : agents;
  const usage = ollamaCloud
    ? []
    : shown.flatMap((agent): StatusLineElement[] => {
        const reading = windows[agent];
        if (!reading) return [];
        const formatted = [
          ...usageWindow("5h", reading.fiveHour, now, timeZone),
          ...usageWindow("7d", reading.sevenDay, now, timeZone),
        ].join(", ");
        if (!formatted) return [];
        const showAgentName = agents.length > 1 || !agents.includes(agent);
        return [{ name: "利用枠", value: showAgentName ? `${agent} ${formatted}` : formatted }];
      });
  const elements = conversation
    ? [
        {
          name: "経過時間",
          value: conversation.apiDurationMs === null ? "" : duration(conversation.apiDurationMs),
        },
        {
          name: "コンテキスト",
          value:
            conversation.contextPercent === null
              ? ""
              : `ctx:${Math.floor(conversation.contextPercent)}%`,
        },
        ...usage,
        {
          name: "モデル",
          value: model(conversation, conversationAgent, conversationApiProvider),
        },
        {
          name: "セッション",
          value: conversation.sessionId === null ? "" : `sid:${conversation.sessionId.slice(0, 8)}`,
        },
      ]
    : usage;
  return elements.filter((element) => element.value !== "");
}

export function formatStatusLine(input: StatusLineInput): string {
  return statusLineElements(input)
    .map((element) => element.value)
    .join(" | ");
}
