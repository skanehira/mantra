import type { Agent, ApiProvider, AgentModels } from "../../../shared/agent";
import type { ConversationStatus } from "../../../shared/activity/stage";
import type { Answers, ConversationEvent } from "../../../shared/events";
import type {
  ConversationContent,
  ConversationAgentChange,
  ConversationDirectory,
  ConversationDraft,
  ConversationDraftRequest,
  ConversationEventsPage,
  ConversationMessage,
  ConversationQueueItem,
  ConversationSnapshot,
  BackgroundCommandOutput,
  PublicConversation,
  SendConversationAnswers,
  SendMessageResponse,
  ConversationStatusResult,
  MergeConversationResult,
  PrMergeConversationResult,
  WorktreeRetryResult,
} from "../../../shared/conversation/api";
import type { StockSendInput } from "../../../shared/stock";
import type { ProjectSettings } from "../../../shared/api/project";

export type Event = ConversationEvent & { seq: number; createdAt: number };
export type DraftContent = ConversationContent;
export type Draft = ConversationDraft;
export type DraftRequest = ConversationDraftRequest;
export type QueueItem = ConversationQueueItem;
export type Conversation = Omit<
  PublicConversation,
  "modelOverride" | "agentRevision" | "agentSwitchBlocked"
> &
  Partial<Pick<PublicConversation, "modelOverride" | "agentRevision" | "agentSwitchBlocked">>;
export type Snapshot = Omit<
  ConversationSnapshot,
  | "conversation"
  | "currentStage"
  | "relatedConversations"
  | "statusLine"
  | "merge"
  | "prMerge"
  | "worktreePreparation"
> & {
  conversation: Conversation;
} & Partial<
    Pick<
      ConversationSnapshot,
      | "currentStage"
      | "relatedConversations"
      | "statusLine"
      | "merge"
      | "prMerge"
      | "worktreePreparation"
    >
  >;
export type Commands = { commands: { name: string; description: string }[]; loading: boolean };
export type FileList = { files: string[]; truncated: boolean };
export type DirectoryListing = ConversationDirectory;
export type Project = {
  id: string;
  name: string;
  conversations: { id: string; title: string }[];
};
export type EventsPage = ConversationEventsPage;
export type ConversationHistory = { id?: string; cwd: string; events: Event[] };
export type PreviewFolds = { groups: number[]; results: number[]; diffs: number[] };
export type PreviewView = { topLine: number | null; folds: PreviewFolds };
export const emptyPreviewView = (): PreviewView => ({
  topLine: null,
  folds: { groups: [], results: [], diffs: [] },
});
export type MessageResult = SendMessageResponse & {
  deliveredSeq?: number;
  retractable?: boolean;
  responseDate?: number;
};
export type ConversationApi = {
  get(this: void, id: string): Promise<Snapshot>;
  events(
    this: void,
    id: string,
    range: { after: number } | { before: number },
  ): Promise<EventsPage>;
  preview(this: void, id: string, signal?: AbortSignal): Promise<ConversationHistory>;
  toolResultContent(
    this: void,
    id: string,
    seq: number,
    signal?: AbortSignal,
  ): Promise<{ content: string }>;
  projects(this: void): Promise<Project[]>;
  start(
    this: void,
    projectId: string,
    worktree: boolean,
  ): Promise<{ conversation: Conversation; notice?: string | null }>;
  models(this: void, agent: Agent, apiProvider?: ApiProvider): Promise<AgentModels>;
  projectSettings(this: void, projectId: string): Promise<ProjectSettings>;
  switchAgent(
    this: void,
    id: string,
    agent: Agent,
    expectedRevision: number,
    apiProvider: ApiProvider | null,
    modelOverride: string | null,
  ): Promise<ConversationAgentChange>;
  renameTitle(this: void, id: string, title: string): Promise<{ title: string }>;
  setStatus(this: void, id: string, status: ConversationStatus): Promise<ConversationStatusResult>;
  merge(this: void, id: string): Promise<MergeConversationResult>;
  prMerge(this: void, id: string): Promise<PrMergeConversationResult>;
  retryWorktree?(this: void, id: string): Promise<WorktreeRetryResult>;
  send(this: void, id: string, body: ConversationMessage): Promise<MessageResult>;
  retract(
    this: void,
    id: string,
    clientMessageId: string,
    seq?: number,
  ): Promise<{ draft: Draft | null }>;
  saveDraft(
    this: void,
    id: string,
    body: DraftRequest,
  ): Promise<{ draft: Draft | null; applied: boolean }>;
  saveAnswers(
    this: void,
    id: string,
    questionSeq: number,
    answers: Answers,
  ): Promise<{ pendingAnswers: Snapshot["pendingAnswers"] }>;
  sendAnswers(this: void, id: string, body: SendConversationAnswers): Promise<unknown>;
  cancelQuestion(this: void, id: string): Promise<unknown>;
  permission(
    this: void,
    id: string,
    requestId: string,
    decision: "allow" | "deny",
  ): Promise<unknown>;
  stop(this: void, id: string): Promise<unknown>;
  stopBackgroundTask(this: void, id: string, taskId: string): Promise<{ stopped: true }>;
  backgroundTaskOutput(this: void, id: string, taskId: string): Promise<BackgroundCommandOutput>;
  resume(this: void, id: string): Promise<unknown>;
  editQueue(this: void, id: string, itemId: string, content: DraftContent): Promise<unknown>;
  deleteQueue(this: void, id: string, itemId: string): Promise<void>;
  sendStock(this: void, id: string, input: StockSendInput): Promise<unknown>;
  upload(this: void, id: string, file: File): Promise<{ image: { id: string } }>;
  commands(this: void, id: string): Promise<Commands>;
  files(this: void, id: string): Promise<FileList>;
  directory(this: void, id: string, path: string): Promise<DirectoryListing>;
};
