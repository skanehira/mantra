import { useSyncExternalStore } from "react";
// oxlint-disable-next-line no-restricted-imports -- 外部システムとの同期: 一覧のカードの操作を画面の土台に登録し、画面を離れたら外す
import { useEffect } from "react";
import type { BufferController } from "../buffer/controller";
import { Frame } from "../buffer/Frame";
import { Board } from "../components/board/Board";
import { registerCardActions, type CardActions } from "../components/board/board-actions";
import { boardColumns } from "../components/board/inbox-board";
import type { MotionPreference, Schedule } from "../components/working-line";
import type { InboxStore } from "../lib/inbox-store";
import type { ColumnName } from "../../shared/inbox/schema";
import { projectColor } from "../lib/project-color";
import { Skeleton } from "../shell/loading";
import { WindowError } from "../shell/ShellBoundary";

export type RowActions = Pick<CardActions, "withdrawConversation">;
export type BoardPageOptions = {
  store: InboxStore;
  controller: BufferController;
  rows: CardActions;
  motion: MotionPreference;
  schedule: Schedule;
  timeZone?: () => string;
};

export function useProjectColors(store: InboxStore) {
  const projects = useSyncExternalStore(store.projects.subscribe, store.projects.snapshot);
  const colorIndexes = new Map(
    (projects.data?.projects ?? []).map((project) => [project.id, project.colorIndex]),
  );
  return (id: string) => projectColor(colorIndexes.get(id) ?? 0);
}

export function InboxPage({
  store,
  controller,
  rows,
  motion,
  schedule,
  timeZone,
}: BoardPageOptions) {
  const state = useSyncExternalStore(store.inbox.subscribe, store.inbox.snapshot);
  const projects = useSyncExternalStore(store.projects.subscribe, store.projects.snapshot);
  const runnerConnected = useSyncExternalStore(store.subscribeRunner, store.runnerConnected);
  const colorOf = useProjectColors(store);
  useEffect(
    () =>
      registerCardActions(controller, {
        view: "inbox",
        data: () => store.inbox.snapshot().data,
        actions: rows,
        refresh: () => store.inbox.refresh(),
        reload: store.reload,
        expand: () => store.expandClosed(),
      }),
    [controller, store, rows],
  );
  const noProjects = projects.data?.projects.length === 0;
  const failure = state.error ?? projects.error;
  return (
    <Frame title="一覧" side="list" active>
      {state.loading && !state.data ? (
        <Skeleton side="main" />
      ) : (
        <Board
          label="一覧のボード"
          empty={
            noProjects ? (
              <div className="flex h-full flex-col items-center justify-center gap-4">
                <p className="font-bold text-ink">プロジェクトはまだありません</p>
                <div className="flex flex-wrap justify-center gap-3">
                  {controller.options.workspace?.moveButton}
                  <button
                    className="rounded-md bg-accent px-4 py-2 text-sm font-bold text-white"
                    onClick={() => controller.options.workspace?.register()}
                  >
                    プロジェクトを登録する
                  </button>
                </div>
              </div>
            ) : null
          }
          viewName="inbox"
          posKey="/:main:inbox"
          setStatus={rows.setStatus}
          onReorderColumns={(order) => store.saveBoardColumns(order as ColumnName[])}
          columns={
            state.data && !noProjects
              ? boardColumns(state.data, {
                  now: state.now,
                  showProject: true,
                  runnerConnected,
                  colorOf,
                  motion,
                  schedule,
                  timeZone,
                })
              : []
          }
        />
      )}
      {failure ? (
        <WindowError
          message={failure.message}
          onHome={() => {
            void controller.navigate("/");
          }}
          onReload={() => {
            void store.reload();
          }}
        />
      ) : null}
    </Frame>
  );
}
