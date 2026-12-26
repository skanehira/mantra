import type { BufferController } from "../../buffer/controller";
import type { CompletionItem } from "../../buffer/completion-window";
import { rightGuide } from "../../buffer/right-window";
import {
  classifyStage,
  conversationStageLabels,
  conversationStatuses,
  filterConversationStatusCandidates,
  invalidConversationStatusMessage,
  type ConversationStatus,
} from "../../../shared/activity/stage";
import type {
  ColumnName,
  InboxCard,
  InboxResponse,
  ProjectsResponse,
  TreeConversationSign,
} from "../../../shared/inbox/schema";
import { parseRoute } from "../routes";

export type StatusCardLookup = {
  card(key: string, view: "inbox" | "project"): { card: InboxCard; column: ColumnName } | undefined;
  treeItem(id: string): TreeConversationSign | undefined;
};

export type StatusLookupSources = {
  url: () => string;
  inbox: () => InboxResponse | null;
  board: (projectId: string) => InboxResponse | null;
  projects: () => ProjectsResponse | null;
};

export function createStatusCardLookup(sources: StatusLookupSources): StatusCardLookup {
  return {
    card: (key, view) => {
      const route = parseRoute(sources.url());
      const data =
        view === "project" ? (route.id ? sources.board(route.id) : null) : sources.inbox();
      for (const column of data?.columns ?? []) {
        const card = column.cards.find((value) => value.key === key);
        if (card) return { card, column: column.name };
      }
      return undefined;
    },
    treeItem: (id) => {
      const data = sources.projects();
      if (!data) return undefined;
      if (id.startsWith("urgent:"))
        return data.urgent.find((item) => "urgent:" + item.key === id)?.sign;
      const match = /^project:([^:]+):conversation:(.+)$/.exec(id);
      if (!match) return undefined;
      return data.projects
        .find((project) => project.id === match[1])
        ?.conversations.find((conversation) => conversation.id === match[2])?.sign;
    },
  };
}

export type StatusTarget =
  | {
      kind: "conversation";
      id: string;
      surface: "board" | "tree" | "other";
      card?: InboxCard;
      column?: ColumnName;
      treeSign?: TreeConversationSign;
    }
  | { kind: "thread" }
  | { kind: "none" };

const threadViews = new Set(["thread", "stock-thread"]);
const conversationRightViews = new Set([
  "timeline",
  "timeline-task",
  "file-tree",
  "stock-list",
  "stock-item",
  "stock-thread-list",
  "subagents",
  "subagent",
  "commands",
  "command",
]);
const conversationSplitViews = new Set([
  "conversation",
  "file",
  "markdown-file",
  "file-changes",
  "file-search",
  "side-file",
  "side-markdown-file",
]);

function treeConversationId(line: string | undefined): string | null {
  if (!line) return null;
  const match = /^(?:urgent|home|project:[^:]+):conversation:(.+)$/.exec(line);
  return match ? match[1]! : null;
}

function rightConversationId(view: string, target: string): string | null {
  if (view === "subagent" || view === "command") return target.split("/")[0] || null;
  return target || null;
}

export function resolveStatusTarget(
  controller: BufferController,
  lookup: StatusCardLookup,
): StatusTarget {
  const snapshot = controller.snapshot();
  const active = snapshot.active;
  if (active === "prompt") {
    const scope = snapshot.prompt?.scope;
    return scope ? { kind: "conversation", id: scope, surface: "other" } : { kind: "none" };
  }
  if (active === "tree") {
    const line = controller.windowPosition("tree")?.id;
    const id = treeConversationId(line);
    if (!id || !line) return { kind: "none" };
    return { kind: "conversation", id, surface: "tree", treeSign: lookup.treeItem(line) };
  }
  if (active === "right") {
    const view = controller.right.current;
    if (!view) return { kind: "none" };
    if (threadViews.has(view.view)) return { kind: "thread" };
    if (
      rightGuide(view, {
        conversation: controller.activeConversation(),
        fileRange: controller.activeFileRange(),
      }) !== null
    )
      return { kind: "none" };
    if (conversationRightViews.has(view.view)) {
      const id =
        view.view === "stock-item"
          ? (view.parent ?? null)
          : rightConversationId(view.view, view.target);
      return id ? { kind: "conversation", id, surface: "other" } : { kind: "none" };
    }
    return { kind: "none" };
  }
  const view = controller.context(active).view;
  if (view === "inbox" || view === "project") {
    const key = controller.windowPosition(active)?.id;
    const found = key ? lookup.card(key, view) : undefined;
    if (!found) return { kind: "none" };
    return {
      kind: "conversation",
      id: found.card.id,
      surface: "board",
      card: found.card,
      column: found.column,
    };
  }
  if (conversationSplitViews.has(view)) {
    const route = parseRoute(controller.options.url ?? "/");
    if (route.kind === "conversation" && route.id)
      return { kind: "conversation", id: route.id, surface: "other" };
  }
  return { kind: "none" };
}

const treeSignsLeavingOnManualStatus: ReadonlySet<TreeConversationSign> = new Set([
  "instruction",
  "waiting",
  "merge_approval",
]);

function movesVisibly(target: StatusTarget, status: ConversationStatus): boolean {
  if (target.kind !== "conversation" || target.surface === "other") return false;
  if (target.surface === "tree")
    return target.treeSign !== undefined && treeSignsLeavingOnManualStatus.has(target.treeSign);
  const card = target.card!;
  if (card.section === "decision") return false;
  if (card.section === "instruction") return true;
  return target.column !== classifyStage(status);
}

export function registerStatusCommand(deps: {
  controller: BufferController;
  setStatus: (id: string, status: ConversationStatus) => Promise<unknown>;
  lookup: StatusCardLookup;
}): () => void {
  const { controller, lookup } = deps;
  const complete = (arg: string): CompletionItem[] =>
    filterConversationStatusCandidates(arg).map(({ value, column }) => ({
      insert: value,
      label: value,
      description: column,
    }));
  return controller.commands.register({
    name: "status",
    label: "会話のステータスを変える",
    where: "会話",
    complete,
    run: async (args) => {
      if (args.length !== 1) {
        controller.notify("使い方: :status <ステータス>", "error");
        return;
      }
      const value = args[0]!;
      if (!(conversationStatuses as readonly string[]).includes(value)) {
        controller.notify(invalidConversationStatusMessage, "error");
        return;
      }
      const status = value as ConversationStatus;
      const target = resolveStatusTarget(controller, lookup);
      if (target.kind === "thread") {
        controller.notify("スレッドのステータスは変えられません", "error");
        return;
      }
      if (target.kind === "none") {
        controller.notify(
          "ステータスを変える会話がありません。会話を開くか、一覧でカードを選んでから実行してください",
          "error",
        );
        return;
      }
      try {
        await deps.setStatus(target.id, status);
      } catch (error) {
        controller.notify(
          error instanceof Error ? error.message : "ステータスを変えられませんでした",
          "error",
        );
        return;
      }
      if (movesVisibly(target, status)) return;
      controller.notify(`ステータスを${conversationStageLabels[status]}にしました`);
    },
  });
}
