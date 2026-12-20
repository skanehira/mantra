import type { ConversationApi } from "./conversation/types";
import type { Route } from "./routes";
export type WorktreeLocation = {
  projectId: string;
  projectName: string;
  source: "project" | "conversation";
  conversationId: string | null;
  worktreeId: string | null;
};

export function worktreeSelection(storage: Pick<Storage, "getItem" | "setItem" | "removeItem">) {
  const key = (projectId: string) => `mantra:worktree:${projectId}`;
  return {
    read: (projectId: string) => storage.getItem(key(projectId)),
    write: (projectId: string, id: string | null) =>
      id === null ? storage.removeItem(key(projectId)) : storage.setItem(key(projectId), id),
  };
}
export type WorktreeSelection = ReturnType<typeof worktreeSelection>;

export function createWorktreeLocation({
  conversation,
  projects,
  selection,
}: {
  conversation: ConversationApi["get"];
  projects: ConversationApi["projects"];
  selection: WorktreeSelection;
}) {
  async function projectName(projectId: string): Promise<string> {
    const project = (await projects()).find(({ id }) => id === projectId);
    if (!project) throw new Error("プロジェクトが見つかりません");
    return project.name;
  }

  return async function location(route: Route): Promise<WorktreeLocation | null> {
    if (!route.id) return null;
    if (route.kind === "project")
      return {
        projectId: route.id,
        projectName: await projectName(route.id),
        source: "project",
        conversationId: null,
        worktreeId: selection.read(route.id),
      };
    if (route.kind === "conversation") {
      const { conversation: item } = await conversation(route.id);
      return {
        projectId: item.projectId,
        projectName: item.projectName,
        source: "conversation",
        conversationId: item.id,
        worktreeId: item.worktree?.id ?? null,
      };
    }
    return null;
  };
}
export type FindWorktreeLocation = ReturnType<typeof createWorktreeLocation>;
