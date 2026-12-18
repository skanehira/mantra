import { useSyncExternalStore } from "react";
import {
  emptyUsageWindowsResponse,
  usageWindowsResponseSchema,
  type PublicStatusLine,
  type UsageWindowsResponse,
} from "../../../shared/status-line";
import type { Agent, ApiProvider } from "../../../shared/agent";
import type { ServerMessage } from "../../../shared/ws";
import { formatStatusLine } from "./format";

export type StatusLineValues = {
  conversation: PublicStatusLine | null;
  conversationAgent?: Agent;
  conversationApiProvider?: ApiProvider | null;
  usage: UsageWindowsResponse;
  now: number;
};
export type StatusLineSource = {
  readWindows(this: void): void;
  subscribe(this: void, listener: () => void): () => void;
  snapshot(this: void): StatusLineValues;
  timeZone?: string;
};

const longestTimerDelayMs = 2 ** 31 - 1;

function nextReset(windows: UsageWindowsResponse["windows"], now: number): number | null {
  const upcoming = Object.values(windows)
    .flatMap((reading) => [
      reading?.fiveHour?.resetsAt,
      reading?.sevenDay?.resetsAt,
      reading?.monthly?.resetsAt,
    ])
    .filter((at): at is number => typeof at === "number" && at > now);
  return upcoming.length === 0 ? null : Math.min(...upcoming);
}

export function createStatusLineSource(deps: {
  conversation: {
    subscribe(this: void, listener: () => void): () => void;
    snapshot(this: void): {
      conversation: { agent: Agent; apiProvider: ApiProvider | null };
      statusLine?: PublicStatusLine;
    } | null;
  };
  subscribeApp(this: void, receive: (message?: ServerMessage) => void): () => void;
  fetchWindows(this: void): Promise<UsageWindowsResponse>;
  now(this: void): number;
  schedule(this: void, run: () => void, ms: number): () => void;
  timeZone?: string;
}): StatusLineSource & { start(this: void): () => void } {
  const listeners = new Set<() => void>();
  let usage = emptyUsageWindowsResponse;
  let now = deps.now();
  let values: StatusLineValues = { conversation: null, usage, now };
  let cancelTimer = () => {};
  const refresh = () => {
    cancelTimer();
    now = deps.now();
    const at = nextReset(usage.windows, now);
    if (at !== null) cancelTimer = deps.schedule(refresh, Math.min(at - now, longestTimerDelayMs));
    listeners.forEach((listener) => listener());
  };
  const setWindows = (next: UsageWindowsResponse) => {
    usage = next;
    refresh();
  };
  let revision = 0;
  const read = () => {
    const reading = ++revision;
    void deps.fetchWindows().then(
      (next) => {
        if (reading === revision) setWindows(next);
      },
      () => {},
    );
  };
  return {
    readWindows: read,
    ...(deps.timeZone === undefined ? {} : { timeZone: deps.timeZone }),
    subscribe(listener) {
      listeners.add(listener);
      const stop = deps.conversation.subscribe(listener);
      return () => {
        listeners.delete(listener);
        stop();
      };
    },
    snapshot() {
      const detail = deps.conversation.snapshot();
      const conversation = detail?.statusLine ?? null;
      const conversationAgent = detail?.conversation.agent;
      const conversationApiProvider = detail?.conversation.apiProvider ?? null;
      if (
        values.conversation !== conversation ||
        values.conversationAgent !== conversationAgent ||
        values.conversationApiProvider !== conversationApiProvider ||
        values.usage !== usage ||
        values.now !== now
      )
        values = { conversation, conversationAgent, conversationApiProvider, usage, now };
      return values;
    },
    start() {
      const stop = deps.subscribeApp((message) => {
        if (!message) read();
        else if (message.type === "usage_windows") {
          const parsed = usageWindowsResponseSchema.safeParse(message.payload);
          if (parsed.success) {
            revision++;
            setWindows(parsed.data);
          }
        }
      });
      read();
      return () => {
        revision++;
        cancelTimer();
        stop();
      };
    },
  };
}

const noValues: StatusLineValues = { conversation: null, usage: emptyUsageWindowsResponse, now: 0 };
const none: StatusLineSource = {
  readWindows: () => {},
  subscribe: () => () => {},
  snapshot: () => noValues,
};

export function useStatusLine(source: StatusLineSource = none, inConversation = false): string {
  const values = useSyncExternalStore(source.subscribe, source.snapshot, source.snapshot);
  if (inConversation && !values.conversationAgent) return "";
  return formatStatusLine({
    conversation: values.conversation,
    conversationAgent: values.conversationAgent,
    conversationApiProvider: values.conversationApiProvider,
    ...values.usage,
    now: values.now,
    ...(source.timeZone === undefined ? {} : { timeZone: source.timeZone }),
  });
}
