import type { BufferSnapshot, BufferController } from "../../buffer/controller";
import type { ActionContext } from "../../buffer/keymap/registry";
import type { InboxStore } from "../inbox-store";
import type { ProjectSettingsApi } from "../project-settings-api";
import type { WorkspaceStore } from "../workspaces/store";

export type ProjectRemovalApi = Pick<ProjectSettingsApi, "get" | "remove">;
export type ProjectRemovalProjects = Pick<
  InboxStore["projects"],
  "subscribe" | "snapshot" | "refresh"
>;
export type ProjectRemovalWorkspaces = Pick<WorkspaceStore, "refresh">;

export type RemovalRequest = {
  targets: readonly string[];
  context: ActionContext;
  isCurrent: () => boolean;
  isStillWaiting?: () => boolean;
};

export function removalQuestionText(
  projects: readonly { name: string; stopTargetCount: number }[],
): string {
  const stopped = projects.reduce((total, project) => total + project.stopTargetCount, 0);
  const stop = stopped > 0 ? ` AI を止める会話 ${stopped} 件があります。` : "";
  if (projects.length === 1)
    return `プロジェクト「${projects[0]!.name}」の登録を解除しますか?${stop} リポジトリのファイルは消しません。`;
  return `選んだ ${projects.length} 件のプロジェクトの登録を解除しますか?${stop} リポジトリのファイルは消しません。`;
}

type Operation = {
  targets: readonly string[];
  confirmation: BufferSnapshot["confirmation"];
  cancel?: () => void;
  unsubscribe?: () => void;
  registeredAtStart: string[] | null;
  isCurrent: () => boolean;
  isStillWaiting: () => boolean;
};

export function createProjectRemoval(deps: {
  controller: BufferController;
  api: ProjectRemovalApi;
  projects: ProjectRemovalProjects;
  workspaces?: ProjectRemovalWorkspaces;
  reloadOnListChange?: boolean;
}) {
  let pending: Operation | null = null;
  const registeredIds = () => {
    const data = deps.projects.snapshot().data;
    return data ? data.projects.map((project) => project.id).sort() : null;
  };
  const listChanged = (operation: Operation) => {
    const current = registeredIds();
    if (!operation.registeredAtStart || !current) return false;
    return JSON.stringify(current) !== JSON.stringify(operation.registeredAtStart);
  };
  const refreshLists = async () => {
    try {
      await deps.projects.refresh();
    } catch {}
    try {
      await deps.workspaces?.refresh();
    } catch {}
  };
  function stopListening(operation: Operation) {
    operation.unsubscribe?.();
    operation.unsubscribe = undefined;
  }
  function clear(operation: Operation, reload: boolean) {
    if (pending === operation) pending = null;
    stopListening(operation);
    operation.cancel?.();
    if (reload) void refreshLists();
  }
  function recheck() {
    const operation = pending;
    if (!operation || !operation.confirmation) return;
    const confirmation = deps.controller.snapshot().confirmation;
    if (confirmation !== operation.confirmation) {
      const changed = deps.reloadOnListChange === true && listChanged(operation);
      pending = null;
      stopListening(operation);
      if (changed) void refreshLists();
      return;
    }
    if (!operation.isCurrent()) {
      clear(operation, deps.reloadOnListChange === true && listChanged(operation));
      return;
    }
    if (listChanged(operation)) clear(operation, deps.reloadOnListChange === true);
  }
  async function start(request: RemovalRequest): Promise<boolean> {
    const { targets, context } = request;
    if (!targets.length || pending || deps.controller.snapshot().confirmation) return false;
    const operation: Operation = {
      targets: [...targets],
      confirmation: null,
      registeredAtStart: registeredIds(),
      isCurrent: request.isCurrent,
      isStillWaiting: request.isStillWaiting ?? (() => true),
    };
    const stillWaiting = () =>
      operation.isCurrent() &&
      operation.isStillWaiting() &&
      !deps.controller.snapshot().confirmation &&
      !listChanged(operation);
    if (!stillWaiting()) return false;
    pending = operation;
    try {
      const details = [];
      for (const id of targets) {
        const detail = await deps.api.get(id);
        if (pending !== operation || !stillWaiting()) {
          if (pending === operation) pending = null;
          return false;
        }
        details.push(detail);
      }
      if (pending !== operation || !stillWaiting()) {
        if (pending === operation) pending = null;
        return false;
      }
      const text = removalQuestionText(details);
      let started = false;
      pending = null;
      const cancel = deps.controller.confirm(text, context, async () => {
        if (started) return;
        started = true;
        try {
          for (const id of operation.targets) await deps.api.remove(id);
        } finally {
          await refreshLists();
        }
      });
      const confirmation = deps.controller.snapshot().confirmation;
      if (!confirmation) return false;
      operation.confirmation = confirmation;
      operation.cancel = cancel;
      pending = operation;
      const unsubscribeController = deps.controller.subscribe(recheck);
      const unsubscribeProjects = deps.projects.subscribe(recheck);
      operation.unsubscribe = () => {
        unsubscribeController();
        unsubscribeProjects();
      };
      return true;
    } catch (error) {
      if (pending === operation && stillWaiting())
        deps.controller.notify(
          error instanceof Error ? error.message : "解除できませんでした。",
          "error",
        );
      return false;
    } finally {
      if (pending === operation && !operation.confirmation) pending = null;
    }
  }
  return {
    start,
    dispose() {
      const operation = pending;
      pending = null;
      if (!operation) return;
      stopListening(operation);
      operation.cancel?.();
    },
  };
}

export type ProjectRemoval = ReturnType<typeof createProjectRemoval>;
