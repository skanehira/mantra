import { vi } from "vite-plus/test";
import type { BufferController } from "../buffer/controller";
import { fullMotion } from "../components/working-line";
import type { BoardPageOptions } from "../pages/inbox";
import { InboxStore, type InboxApi, type TabVisibility } from "./inbox-store";
import type {
  ColumnName,
  InboxCard,
  InboxResponse,
  ProjectsResponse,
} from "../../shared/inbox/schema";

export function card(patch: Partial<InboxCard> = {}): InboxCard {
  return {
    key: "conversation:c",
    id: "c",
    project: { id: "p", name: "shop-api" },
    title: "予約 API の壁打ち",
    sign: "decision",
    section: "decision",
    reason: "question",
    status: "質問 1 件: 期限は?",
    statusDetail: "",
    notice: "期限は?",
    stage: "応答",
    pullRequests: null,
    unread: true,
    lastActivityAt: 60000,
    closedAt: null,
    designCompletedAt: null,
    doneAt: null,
    stageLabel: null,
    stageChangedAt: null,
    workDurationMs: null,
    workTime: null,
    threadAnswers: 0,
    activity: null,
    progress: null,
    tree: null,
    merge: null,
    prMerge: null,
    ...patch,
  };
}
const homeColumns: ColumnName[] = [
  "urgent",
  "reply",
  "design",
  "implement",
  "merge",
  "pr",
  "pending",
  "done",
];
export function board(
  columns: Partial<Record<ColumnName, InboxCard[]>>,
  options: { totals?: Partial<Record<ColumnName, number>> } = {},
): InboxResponse {
  return {
    columns: homeColumns.map((name) => ({
      name,
      total: options.totals?.[name] ?? columns[name]?.length ?? 0,
      cards: columns[name] ?? [],
    })),
  };
}
export function inboxFixture(data = board({ urgent: [card()] }), visibility?: TabVisibility) {
  const projects: ProjectsResponse = {
    homeTerminals: [],
    urgent: [],
    projects: [
      {
        id: "p",
        name: "shop-api",
        colorIndex: 0,
        counts: { decision: 1, instruction: 0, working: 0 },
        conversationTotal: 1,
        conversations: [{ id: "c", title: "予約 API の壁打ち", sign: "decision", unread: true }],
        terminals: [],
      },
    ],
  };
  const api = {
    inbox: vi.fn(async (_query: Parameters<InboxApi["inbox"]>[0]) => data),
    projects: vi.fn(async () => projects),
    saveBoardColumns: vi.fn(async (columns: ColumnName[]) => ({ columns })),
    saveProjectOrder: vi.fn(async (projectIds: string[]) => ({ projectIds })),
  } satisfies InboxApi;
  const values = new Map<string, string>();
  const store = new InboxStore(api, {
    now: () => 120000,
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
    },
    ...(visibility && { visibility }),
  });
  return { store, api };
}
export function pageOptions(store: InboxStore, controller: BufferController): BoardPageOptions {
  return {
    store,
    controller,
    rows: {
      closeConversation: () => {
        throw Error("not used");
      },
      deleteConversation: async () => {
        throw Error("not used");
      },
    },
    motion: fullMotion,
    schedule: () => () => {},
  };
}
