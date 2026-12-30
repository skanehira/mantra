import { act, render } from "@testing-library/react";
import { SWRConfig } from "swr";
import { vi } from "vite-plus/test";
import { inboxFixture } from "../lib/inbox.test-support";
import type { MermaidRender } from "../lib/files/markdown-mermaid";
import { DiagramRenderer } from "./Markdown";
import { createFlash } from "./parts";
import { createSectionStore } from "./section-store";
import { PhoneApp, type PhoneServices } from "./PhoneApp";
import {
  createImprovementsStore,
  createUnconsumedConversationsStore,
  type ImprovementsApi,
} from "../lib/improvements-api";
import type { ScheduleApi } from "../lib/schedule/api";
import type { PhoneScheduleServices } from "./screens/ScheduleScreens";
import {
  conversationFixture,
  createMemoryNavigation,
  snapshot,
  userMessage,
} from "./phone.test-support";

export function appServices(
  url: string,
  patch: Partial<PhoneServices> = {},
  conversation = conversationFixture(snapshot(), [userMessage(1, "始めて")]),
) {
  const flash = createFlash(conversation.clock.schedule);
  const improvementsApi = {
    list: vi.fn(async () => ({ improvements: [], lastApply: null })),
    detail: vi.fn(async () => {
      throw new Error("改善案を用意していません");
    }),
    adopt: vi.fn(async () => ({ state: "adopted" as const })),
    reject: vi.fn(async () => ({ state: "rejected" as const })),
    comment: vi.fn(async () => ({
      comment: {
        id: "c",
        author: "developer" as const,
        body: "",
        quote: null,
        changedDiff: false,
        failed: false,
        createdAt: 1,
      },
    })),
    file: vi.fn(async (itemId: string) => ({
      path: `${itemId}.md`,
      binary: false,
      tooLarge: false,
      lines: [],
    })),
    apply: vi.fn(async () => ({ runId: "r", state: "applying" as const })),
    failureMessage: vi.fn(async () => ({
      message: {
        id: "m",
        author: "developer" as const,
        body: "",
        changedDiff: false,
        failed: false,
        createdAt: 1,
      },
    })),
    round: vi.fn(async () => ({})),
    retry: vi.fn(async () => ({})),
    closeApply: vi.fn(async () => ({ closedAt: 1 })),
    unconsumedConversations: vi.fn(async () => ({ count: 0 })),
    progress: vi.fn(async () => ({
      round: null,
      proposalEvents: [],
      proposalEventsMore: false,
    })),
    settings: vi.fn(async () => ({
      enabled: true,
      personalRepository: "",
      personalPaths: "",
      state: {
        lastStartedAt: null,
        lastFinishedAt: null,
        lastKind: null,
        lastFullStartedAt: null,
        running: false,
        lastError: null,
        progress: null,
        criteriaCheckedAt: null,
        retry: null,
      },
    })),
  } satisfies ImprovementsApi;
  const scheduleApi = {
    list: vi.fn(async () => []),
    get: vi.fn(async () => {
      throw new Error("定期タスクを用意していません");
    }),
    deliveries: vi.fn(async () => ({ deliveries: [], hasMore: false, historyPruned: false })),
    create: vi.fn(async () => {
      throw new Error("定期タスクを用意していません");
    }),
    patch: vi.fn(async () => {
      throw new Error("定期タスクを用意していません");
    }),
    run: vi.fn(async () => ({ conversationId: "c1", conversationTitle: "会話", deliveredAt: 1 })),
    remove: vi.fn(async () => ({ id: "t1", deleted: true as const })),
    clearEnded: vi.fn(async () => ({ deleted: 0 })),
    editConversation: vi.fn(async () => ({ conversationId: "edit-chat", created: true })),
    taskForConversation: vi.fn(async () => null),
    timeZone: vi.fn(async () => "Asia/Tokyo"),
    projects: vi.fn(async () => []),
    models: vi.fn(async () => ({
      models: [],
      apiProviders: [
        { id: "default" as const, available: true },
        { id: "ollama-cloud" as const, available: true },
        { id: "fireworks" as const, available: true },
      ],
    })),
  } satisfies ScheduleApi;
  const schedule: PhoneScheduleServices = {
    api: scheduleApi,
    subscribe: () => () => {},
    timeZone: () => "Asia/Tokyo",
    now: () => conversation.clock.now(),
    schedule: conversation.clock.schedule,
    notify: flash.show,
    startConversation: vi.fn(async () => "new-chat"),
  };
  const services: PhoneServices = {
    schedule,
    improvements: {
      api: improvementsApi,
      subscribe: () => () => {},
      count: createImprovementsStore({ api: improvementsApi, subscribe: () => () => {} }),
      unconsumed: createUnconsumedConversationsStore({
        api: improvementsApi,
        subscribe: () => () => {},
      }),
      formatTime: () => "12/14 04:00",
      flash: flash.show,
    },
    navigation: createMemoryNavigation(url),
    inbox: inboxFixture().store,
    sections: createSectionStore({
      getItem: () => null,
      setItem: () => {},
    }),
    search: vi.fn(async () => ({ results: [] })),
    files: () => ({
      list: vi.fn(async () => ({ files: [], truncated: false, changed: [] })),
      content: vi.fn(async (_id: string, path: string) => ({
        path,
        kind: "text" as const,
        size: 0,
        content: "",
      })),
    }),
    worktrees: vi.fn(async () => []),
    watchTimeline: vi.fn(() => () => {}),
    startConversation: vi.fn(async () => ({
      conversation: snapshot().conversation,
      notice: null,
    })),
    conversations: { ...conversation.services, flash: flash.show },
    flash,
    orientation: { snapshot: () => "portrait", subscribe: () => () => {} },
    update: { snapshot: () => false, subscribe: () => () => {} },
    reload: vi.fn(),
    ...patch,
  };
  return { services, conversation };
}

export async function openPhone(services: PhoneServices, drawDiagram?: MermaidRender) {
  const app = <PhoneApp services={services} />;
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        {drawDiagram ? <DiagramRenderer value={drawDiagram}>{app}</DiagramRenderer> : app}
      </SWRConfig>,
    );
  });
}
