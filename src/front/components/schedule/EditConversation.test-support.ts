import { vi } from "vite-plus/test";
import type { BufferController } from "../../buffer/controller";
import { ConversationSession } from "../../lib/conversation/session";
import type { ConversationApi, Event, Snapshot } from "../../lib/conversation/types";

export const editConversationSnapshot: Snapshot = {
  conversation: {
    id: "edit-chat",
    projectId: "p1",
    projectName: "shop-api",
    title: "デプロイの確認 の編集",
    kind: "chat",
    agent: "claude",
    apiProvider: null,
    parentConversationId: null,
    cwd: "/project",
    worktree: null,
    runState: "idle",
    stopReason: null,
    resetsAt: null,
    lastSeq: 0,
    lastReadSeq: 0,
    lastPosition: null,
    closedAt: null,
  },
  draft: null,
  queue: [],
  pendingAnswers: null,
  pendingPermission: null,
  backgroundWait: null,
};

export const editConversationMessage: Event = {
  seq: 1,
  createdAt: 0,
  type: "assistant_text",
  payload: { text: "確認しました。", parent_tool_use_id: null },
};

export function fakeConversationApi(overrides: Partial<ConversationApi> = {}): ConversationApi {
  return {
    merge: async () => ({ result: "queued", position: 1 }),
    prMerge: async () => ({ result: "started" }),
    get: async () => structuredClone(editConversationSnapshot),
    events: async () => ({ events: [], lastSeq: 0, hasMore: false }),
    preview: async (id) => ({ id, cwd: editConversationSnapshot.conversation.cwd, events: [] }),
    toolResultContent: async () => ({ content: "" }),
    projects: async () => [],
    start: async () => ({ conversation: editConversationSnapshot.conversation }),
    models: async () => ({ models: [], apiProviders: [] }),
    projectSettings: async (projectId) => ({
      id: projectId,
      name: "shop-api",
      path: "/project",
      defaultBranch: "main",
      permissionMode: "bypassPermissions",
      agent: null,
      apiProvider: null,
      model: null,
      modelApiProvider: null,
      resolvedAgent: "claude",
      resolvedApiProvider: "default",
      resolvedModel: null,
      settingsRevision: 1,
      stopTargetCount: 0,
    }),
    switchAgent: async (_id, agent, revision, apiProvider, modelOverride) => ({
      agent,
      apiProvider,
      modelOverride,
      agentRevision: revision + 1,
    }),
    renameTitle: async (_id, title) => ({ title }),
    setStatus: async (_id, status) => ({ status }),
    send: vi.fn<ConversationApi["send"]>(async () => ({ result: "delivered", queueItem: null })),
    retract: vi.fn(async () => ({ draft: null })),
    saveDraft: vi.fn(async (_id, body) => ({
      draft: {
        text: body.text,
        images: body.images,
        updatedAt: body.editedAt,
        updatedBy: body.clientId,
      },
      applied: true,
    })),
    saveAnswers: vi.fn(async (_id, questionSeq, answers) => ({
      pendingAnswers: { questionSeq, answers },
    })),
    sendAnswers: vi.fn(async () => ({})),
    cancelQuestion: vi.fn(async () => ({})),
    permission: async () => ({}),
    stop: async () => ({}),
    stopBackgroundTask: async () => ({ stopped: true as const }),
    backgroundTaskOutput: async () => ({ output: "", total_bytes: 0, truncated: false }),
    resume: async () => ({}),
    editQueue: async () => ({}),
    deleteQueue: vi.fn(async () => {}),
    sendStock: vi.fn(async () => ({})),
    upload: async () => ({ image: { id: "image-1" } }),
    commands: async () => ({ commands: [], loading: false }),
    files: async () => ({ files: [], truncated: false }),
    directory: async () => ({ entries: [], truncated: false, status: "listed" }),
    ...overrides,
  };
}

export function createEditConversationSession(
  id: string,
  api: ConversationApi,
  controller: BufferController,
): ConversationSession {
  return new ConversationSession(id, api, controller, {
    clientId: "tab",
    id: () => "message-id",
    now: () => 1000,
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  });
}
