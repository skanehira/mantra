import type { Agent, ApiProvider, AgentModels } from "../../../shared/agent";
import type { ConversationStatus } from "../../../shared/activity/stage";
import type { PublicStatusLine } from "../../../shared/status-line";
import type { Answers, ConversationEvent, RunState, StopReason } from "../../../shared/events";
import type {
  ConversationContent,
  ConversationAgentChange,
  ConversationDirectory,
  ConversationDraft,
  ConversationDraftRequest,
  ConversationMessage,
  BackgroundCommandOutput,
  BackgroundWaitView,
  ConversationQueueItem,
  RelatedConversation,
  SendConversationAnswers,
  ConversationStatusResult,
  MergeConversationResult,
  PrMergeConversationResult,
} from "../../../shared/conversation/api";
import type { StockSendInput } from "../../../shared/stock";
import type { ProjectSettings } from "../../../shared/api/project";
import type { MergeStatus } from "../../../shared/conversation/merge-status";
import type { PrMergeStatus } from "../../../shared/conversation/pr-merge-status";

export type Event = ConversationEvent & { seq: number; createdAt: number };
export type DraftContent = ConversationContent;
export type Draft = ConversationDraft;
export type DraftRequest = ConversationDraftRequest;
export type QueueItem = ConversationQueueItem;
export type Conversation = {
  id: string;
  projectId: string;
  projectName: string;
  kind: string;
  parentConversationId: string | null;
  title: string;
  agent: Agent;
  apiProvider: ApiProvider | null;
  modelOverride?: string | null;
  resolvedModel?: string | null;
  inheritedModel?: string | null;
  inheritsProjectModel?: boolean;
  agentRevision?: number;
  agentSwitchBlocked?: string | null;
  cwd: string;
  worktree: { id: string; name: string; branch: string } | null;
  runState: RunState;
  stopReason: StopReason | null;
  resetsAt: number | null;
  lastSeq: number;
  lastReadSeq: number;
  lastPosition: number | null;
  closedAt: number | null;
};
export type Snapshot = {
  conversation: Conversation;
  currentStage?: string | null;
  merge?: MergeStatus | null;
  prMerge?: PrMergeStatus | null;
  relatedConversations?: RelatedConversation[];
  draft: Draft | null;
  queue: QueueItem[];
  pendingAnswers: { questionSeq: number; answers: Answers } | null;
  pendingPermission: { requestId: string; seq: number; toolName: string; summary: string } | null;
  backgroundWait: BackgroundWaitView | null;
  statusLine?: PublicStatusLine;
  agentSwitchPreview?: { handoff: boolean; discardsAnswers: boolean };
};
export type Commands = { commands: { name: string; description: string }[]; loading: boolean };
export type FileList = { files: string[]; truncated: boolean };
export type DirectoryListing = ConversationDirectory;
export type Project = {
  id: string;
  name: string;
  conversations: { id: string; title: string }[];
};
export type EventsPage = { events: Event[]; lastSeq: number; hasMore: boolean };
export type ConversationHistory = { id?: string; cwd: string; events: Event[] };
export type MessageResult =
  | {
      result: "delivered";
      queueItem: null;
      deliveredSeq?: number;
      retractable?: boolean;
      responseDate?: number;
    }
  | { result: "queued"; queueItem: QueueItem | null };
export type ConversationApi = {
  get(this: void, id: string): Promise<Snapshot>;
  events(this: void, id: string, after: number): Promise<EventsPage>;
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
