import { projectFileTreeView } from "../buffer/right-window";
import { threadView } from "../components/lifecycle/ThreadPreview";
import { stockView } from "../components/stock/StockWindow";
import { stockItemView } from "../components/stock/StockItemWindow";
import { threadListView } from "../components/stock/ThreadList";
import { stockThreadView } from "../components/stock/ThreadWindow";
import { commandListView } from "../components/command/CommandList";
import { commandView } from "../components/command/CommandWindow";
import { subagentListView } from "../components/subagent/SubagentList";
import { subagentView } from "../components/subagent/SubagentWindow";
import { worktreeView } from "../components/worktree-window";
import { messagesView } from "../shell/MessagesWindow";

export const rightViews: ReadonlySet<string> = new Set([
  "file-tree",
  projectFileTreeView,
  "timeline",
  "timeline-task",
  "backups",
  threadView,
  stockView,
  stockItemView,
  threadListView,
  stockThreadView,
  subagentListView,
  subagentView,
  commandListView,
  commandView,
  worktreeView,
  messagesView,
]);
