import { useCallback } from "react";
import useSWR, { type Cache, unstable_serialize, useSWRConfig } from "swr";
import type { ProjectPatchRequest, ProjectSettings } from "../../../shared/api/project";
import {
  ProjectSettingsRequestError,
  type ProjectSettingsApi,
} from "../../lib/project-settings-api";

type ProjectDetailsResult =
  | { project: ProjectSettings; revision: number }
  | { project: null; revision: number; missingMessage: string }
  | { project?: undefined; revision: number; error: unknown };

type ProjectDetails = ProjectDetailsResult & {
  modelSelectionVersion: number;
  modelConfirmationFailed: boolean;
};

const projectKey = (id: string) => ["project-settings", id] as const;
function confirmationChange() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
}

type PendingConfirmation = { change: ReturnType<typeof confirmationChange> };
const confirmations = new WeakMap<Cache, Map<string, PendingConfirmation>>();

const modelSelectionScope = (details: ProjectDetails | undefined) =>
  details?.project
    ? `${details.project.agent}:${details.project.apiProvider}:${details.project.resolvedAgent}:${details.project.resolvedApiProvider}:${details.modelSelectionVersion}`
    : undefined;

export function useProjectDetails(api: ProjectSettingsApi, id: string | undefined) {
  const { cache, mutate } = useSWRConfig();
  const { data } = useSWR<ProjectDetails>(id ? projectKey(id) : null, null);
  const currentDetails = useCallback(
    (id: string): ProjectDetails | undefined => cache.get(unstable_serialize(projectKey(id)))?.data,
    [cache],
  );
  const apply = useCallback(
    async (id: string, incoming: ProjectDetailsResult, confirmsAgent = false) => {
      if (!api.active()) return;
      const before = modelSelectionScope(currentDetails(id));
      await mutate<ProjectDetails>(
        projectKey(id),
        (current) => {
          const readFailed = "error" in incoming;
          const keepCurrent = current && (readFailed || current.revision > incoming.revision);
          const displayed = keepCurrent ? current : incoming;
          const failed = confirmsAgent && (readFailed || keepCurrent === true);
          const changedAgent =
            current?.project != null &&
            (current.project.agent !== displayed.project?.agent ||
              current.project.apiProvider !== displayed.project?.apiProvider ||
              current.project.resolvedAgent !== displayed.project?.resolvedAgent ||
              current.project.resolvedApiProvider !== displayed.project?.resolvedApiProvider);
          return {
            ...displayed,
            modelConfirmationFailed: confirmsAgent
              ? failed
              : (current?.modelConfirmationFailed ?? false),
            modelSelectionVersion:
              (current?.modelSelectionVersion ?? 0) + Number(failed || changedAgent),
          };
        },
        { revalidate: false },
      );
      const pending = confirmations.get(cache)?.get(id);
      if (pending && before !== modelSelectionScope(currentDetails(id))) {
        const previous = pending.change;
        pending.change = confirmationChange();
        previous.release();
      }
    },
    [api, cache, currentDetails, mutate],
  );

  const refresh = useCallback(
    async (id: string, purpose: "confirm-agent" | "display-settings" = "confirm-agent") => {
      if (!api.active()) return;
      const byProject = confirmations.get(cache) ?? new Map<string, PendingConfirmation>();
      confirmations.set(cache, byProject);
      let pending: PendingConfirmation | undefined;
      if (purpose === "confirm-agent") {
        const previous = byProject.get(id);
        pending = { change: confirmationChange() };
        byProject.set(id, pending);
        previous?.change.release();
      }

      const currentAtStart = currentDetails(id);
      const isCurrent = () => pending !== undefined && byProject.get(id) === pending;
      try {
        const project = await api.get(id);
        await apply(id, { project, revision: project.settingsRevision }, isCurrent());
      } catch (error) {
        const missing = error instanceof ProjectSettingsRequestError && error.status === 404;
        const current = currentDetails(id);
        const revision = missing
          ? (error.settingsRevision ??
            (current === currentAtStart ? currentAtStart?.revision : undefined))
          : undefined;
        const incoming =
          missing && (revision !== undefined || !current)
            ? { project: null, revision: revision ?? -1, missingMessage: error.message }
            : { revision: -1, error };
        await apply(id, incoming, isCurrent());
      } finally {
        if (isCurrent()) byProject.delete(id);
        pending?.change.release();
      }
    },
    [api, apply, cache, currentDetails],
  );

  const applySaved = useCallback(
    async (project: ProjectSettings) => {
      await apply(project.id, { project, revision: project.settingsRevision });
      void refresh(project.id, "display-settings");
    },
    [apply, refresh],
  );

  const update = useCallback(
    async (id: string, request: ProjectPatchRequest, editScope?: string) => {
      const aiUpdate =
        request.agent !== undefined ||
        request.apiProvider !== undefined ||
        request.model !== undefined;
      if (
        request.model !== undefined &&
        request.agent === undefined &&
        request.apiProvider === undefined
      ) {
        const selected = currentDetails(id);
        if (!api.active() || !selected?.project || editScope !== modelSelectionScope(selected))
          return;
        if (!confirmations.get(cache)?.has(id) && selected.modelConfirmationFailed)
          void refresh(id);
        const byProject = confirmations.get(cache);
        for (let pending = byProject?.get(id); pending; pending = byProject?.get(id)) {
          await pending.change.wait;
          if (!api.active() || editScope !== modelSelectionScope(currentDetails(id))) return;
        }
        const confirmed = currentDetails(id);
        if (
          !api.active() ||
          !confirmed?.project ||
          confirmed.modelConfirmationFailed ||
          editScope !== modelSelectionScope(confirmed)
        )
          return;
        request = {
          ...request,
          expectedAgent: selected.project.agent,
          expectedApiProvider: selected.project.apiProvider,
          expectedResolvedAgent: selected.project.resolvedAgent,
          expectedResolvedApiProvider: selected.project.resolvedApiProvider,
        };
      }
      if (aiUpdate) {
        const stored = currentDetails(id)?.project;
        if (stored)
          request = {
            ...request,
            expectedAgent:
              request.expectedAgent === undefined ? stored.agent : request.expectedAgent,
            expectedApiProvider:
              request.expectedApiProvider === undefined
                ? stored.apiProvider
                : request.expectedApiProvider,
            expectedResolvedAgent:
              request.expectedResolvedAgent === undefined
                ? stored.resolvedAgent
                : request.expectedResolvedAgent,
            expectedResolvedApiProvider:
              request.expectedResolvedApiProvider === undefined
                ? stored.resolvedApiProvider
                : request.expectedResolvedApiProvider,
          };
      }
      let saved: ProjectSettings;
      try {
        saved = await api.update(id, request);
      } catch (error) {
        if (aiUpdate && error instanceof ProjectSettingsRequestError && error.status === 409)
          void refresh(id);
        throw error;
      }
      await applySaved(saved);
      return saved;
    },
    [api, applySaved, cache, currentDetails, refresh],
  );

  return {
    data,
    error: data && "error" in data ? data.error : undefined,
    applySaved,
    modelEditScope: modelSelectionScope(data),
    refresh,
    update,
  };
}

export function useInitialProjectDetails(
  id: string | undefined,
  refresh: (id: string) => Promise<void>,
) {
  useSWR(id ? (["initial-project-settings", id] as const) : null, ([, projectId]) =>
    refresh(projectId),
  );
}
