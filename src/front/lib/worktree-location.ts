import type { ConversationApi } from "./conversation/types";
import type { Route } from "./routes";
export type WorktreeLocation = {
  projectId: string;
  projectName: string;
  conversationId: string | null;
};

export function createWorktreeLocation({
  conversation,
  projects,
}: {
  conversation: ConversationApi["get"];
  projects: ConversationApi["projects"];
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
        conversationId: null,
      };
    if (route.kind === "conversation") {
      const { conversation: item } = await conversation(route.id);
      return {
        projectId: item.projectId,
        projectName: item.projectName,
        conversationId: item.id,
      };
    }
    return null;
  };
}
export type FindWorktreeLocation = ReturnType<typeof createWorktreeLocation>;
