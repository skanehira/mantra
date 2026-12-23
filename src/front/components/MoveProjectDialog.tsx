import { useSyncExternalStore } from "react";
import type { BufferController, FeatureModal } from "../buffer/controller";
import type { ProjectSettingsApi } from "../lib/project-settings-api";
import type { WorkspaceStore } from "../lib/workspaces/store";
import type { WorkspaceActions } from "../lib/workspaces/api";
import { allWorkspacesId } from "../../shared/api/workspaces";
import { WorkspaceName } from "./WorkspaceName";
import { projectColor } from "../lib/project-color";

export const moveLabel = "登録済みのプロジェクトを移す";

type MoveButtonOrigin = "menu" | "empty";
export type MoveOrigin = MoveButtonOrigin | { window: string };

export function MoveButton({
  store,
  button,
  open,
}: {
  store: WorkspaceStore;
  button: React.RefObject<HTMLButtonElement | null>;
  open: () => void;
}) {
  const { spaces, selected } = useSyncExternalStore(store.subscribe, store.snapshot);
  return spaces.length > 1 && selected?.id !== allWorkspacesId ? (
    <button
      type="button"
      className="rounded-md border border-line bg-surface px-4 py-2 text-sm font-bold hover:bg-ground"
      ref={button}
      onClick={open}
    >
      {moveLabel}
    </button>
  ) : null;
}

function receiveKey(event: KeyboardEvent, cancel: () => void) {
  if (event.isComposing) return;
  if (event.key === "Escape" || (event.key === "[" && event.ctrlKey)) {
    event.preventDefault();
    cancel();
    return;
  }
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const dialog = target.closest("[role=dialog]");
  if (!dialog) return;
  if (event.key === "Tab") {
    const controls = dialog.querySelectorAll<HTMLElement>("select, input, button:enabled");
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (target === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
    return;
  }
  if (!(target instanceof HTMLInputElement)) return;
  if (event.key === "Enter") {
    event.preventDefault();
    target.click();
    return;
  }
  const delta =
    event.key === "j" || event.key === "ArrowDown"
      ? 1
      : event.key === "k" || event.key === "ArrowUp"
        ? -1
        : 0;
  if (!delta) return;
  event.preventDefault();
  const rows = Array.from(dialog.querySelectorAll<HTMLInputElement>("input"));
  const next = rows[(rows.indexOf(target) + delta + rows.length) % rows.length];
  next?.focus();
  next?.click();
}

export function registerMoveDialog(
  controller: BufferController,
  store: WorkspaceStore,
  api: ProjectSettingsApi,
  workspaces: WorkspaceActions,
  initialOrigin?: MoveOrigin,
) {
  const buttons: Record<MoveButtonOrigin, React.RefObject<HTMLButtonElement | null>> = {
    menu: { current: null },
    empty: { current: null },
  };
  let origin = initialOrigin;
  const cancel = () => {
    const target = typeof origin === "string" && buttons[origin].current;
    controller.closeModal(modal, false);
    store.cancelMove();
    if (target && target.isConnected) target.focus();
    else controller.restoreWindowFocus(typeof origin === "object" ? origin.window : undefined);
  };
  const move = async () => {
    const current = store.moveSnapshot();
    if (current.phase !== "choosing" || !current.selected) return;
    const { destination, source, selected } = current;
    const operation = store.operation();
    store.cancelMove();
    try {
      await store.move(
        destination,
        async () => {
          await api.update(selected, { workspaceId: destination, expectedWorkspaceId: source });
          return selected;
        },
        operation,
        destination,
      );
    } catch (error) {
      controller.notify(
        error instanceof Error
          ? error.message
          : "所属を変更できませんでした。もう一度お試しください。",
        "error",
      );
    }
  };
  const modal: FeatureModal = {
    content: (
      <MoveProjectDialog store={store} workspaces={workspaces} move={move} cancel={cancel} />
    ),
    receiveKey: (event) => receiveKey(event, cancel),
  };
  function sync() {
    const shown = controller.snapshot().modal === modal;
    if (store.moveSnapshot().phase !== "closed") {
      if (!shown) controller.openModal(modal);
    } else if (shown) {
      controller.closeModal(modal, false);
      controller.restoreWindowFocus();
    }
  }
  sync();
  return {
    buttons,
    origin: () => (store.moveSnapshot().phase === "closed" ? undefined : origin),
    open(from: MoveOrigin) {
      origin = from;
      store.beginMove();
    },
    stop: store.subscribe(sync),
  };
}

function MoveProjectDialog({
  store,
  workspaces,
  move,
  cancel,
}: {
  store: WorkspaceStore;
  workspaces: WorkspaceActions;
  move: () => Promise<void>;
  cancel: () => void;
}) {
  const state = useSyncExternalStore(store.subscribe, store.moveSnapshot);
  const { spaces, selected } = useSyncExternalStore(store.subscribe, store.snapshot);
  if (state.phase === "closed" || !selected) return null;
  const projects = state.phase === "choosing" ? state.projects : [];
  const picked = state.phase === "choosing" ? state.selected : null;
  const source = spaces.find((space) => space.id === state.source);
  return (
    <div
      className="absolute inset-0 z-50 grid place-items-center bg-slate-950/25 p-4"
      onMouseDown={(event) => {
        if (event.target instanceof Element && !event.target.closest("select,button,label"))
          event.preventDefault();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={moveLabel}
        className="max-h-full w-full max-w-[34rem] min-w-0 overflow-auto rounded-xl bg-surface text-sm shadow-xl"
      >
        <div className="flex items-center justify-between px-6 pt-5">
          <h2 className="text-[17px] font-bold">{moveLabel}</h2>
          <span className="text-xs text-muted">Esc　閉じる</span>
        </div>
        <div className="px-6 py-5">
          <div className="grid grid-cols-[1fr_2.75rem_1fr] items-start">
            <label className="min-w-0">
              <span className="mb-1.5 block text-xs font-bold text-muted">移動元</span>
              <span className="relative flex min-h-11 items-center justify-between gap-1 rounded-md border border-line px-3 font-bold ring-accent focus-within:ring-2">
                <span aria-hidden="true" className="min-w-0 break-all">
                  {source ? (
                    <WorkspaceName name={source.name} index={spaces.indexOf(source)} full />
                  ) : (
                    "選んでください"
                  )}
                </span>
                <span aria-hidden="true">⌄</span>
                <select
                  aria-label="移動元"
                  autoFocus
                  ref={(select) => {
                    if (
                      select &&
                      !state.source &&
                      select.ownerDocument.activeElement === select.ownerDocument.body
                    )
                      select.focus();
                  }}
                  value={state.source}
                  className="absolute inset-0 w-full cursor-pointer opacity-0"
                  onChange={(event) => {
                    event.currentTarget.focus();
                    void store.chooseSource(event.currentTarget.value, workspaces.projects);
                  }}
                >
                  <option value="">選んでください</option>
                  {spaces
                    .filter((space) => space.id !== state.destination)
                    .map((space) => (
                      <option key={space.id} value={space.id}>
                        {space.name}
                      </option>
                    ))}
                </select>
              </span>
            </label>
            <span
              aria-hidden="true"
              className="mt-[22px] grid h-11 place-items-center text-xl text-muted"
            >
              →
            </span>
            <div className="min-w-0">
              <p className="mb-1.5 text-xs font-bold text-muted">移動先</p>
              <div className="flex min-h-11 items-center rounded-md bg-ground px-3 font-bold break-all">
                <WorkspaceName name={selected.name} index={spaces.indexOf(selected)} full />
              </div>
            </div>
          </div>
          <fieldset className="mt-6 min-w-0">
            <legend className="w-full pb-2 text-[13px] font-bold">
              移すプロジェクト{" "}
              {state.phase === "choosing" && source ? (
                <span className="float-right font-normal text-muted">{projects.length} 件</span>
              ) : null}
            </legend>
            <div className="max-h-52 overflow-auto rounded-lg border border-line p-1.5">
              {projects.map(({ id, name, colorIndex }) => (
                <label
                  key={id}
                  className={`relative flex cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 outline-accent outline-offset-[-2px] has-[:focus-visible]:outline-2 ${id === picked ? "bg-indigo-50 font-bold text-accent" : "hover:bg-ground"}`}
                >
                  <input
                    type="radio"
                    name="move"
                    value={id}
                    checked={picked === id}
                    onChange={() => store.pickProject(id)}
                    className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                  />
                  <span
                    className="h-2 w-2 shrink-0 rounded-sm"
                    style={{ background: projectColor(colorIndex) }}
                  />
                  <span className="flex-1 break-all">{name}</span>
                  {picked === id ? <span aria-hidden="true">✓</span> : null}
                </label>
              ))}
              {!projects.length ? (
                <p className="px-3 py-6 text-center text-[13px] text-muted">
                  {state.phase === "loading" ? (
                    "候補を読み込み中"
                  ) : state.failed ? (
                    <span role="alert" className="text-wait">
                      候補を取得できませんでした。移動元を選び直してください。
                    </span>
                  ) : source ? (
                    "移せるプロジェクトはありません。移動元を選び直してください。"
                  ) : (
                    "移動元を選ぶと、ここにプロジェクト名が表示されます。"
                  )}
                </p>
              ) : null}
            </div>
          </fieldset>
          <p className="mt-3 text-[13px] text-muted">
            元のワークスペースからは外れます。会話はそのまま残ります。
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line px-6 py-4">
          {projects.length ? (
            <span className="mr-auto text-xs text-muted">j / k　候補を選ぶ</span>
          ) : null}
          <button
            type="button"
            className="h-9 rounded-md border border-line px-4 font-bold hover:bg-ground"
            onClick={cancel}
          >
            キャンセル
          </button>
          <button
            type="button"
            className="h-9 rounded-md bg-accent px-5 font-bold text-white hover:brightness-95 disabled:opacity-40"
            disabled={!picked}
            onClick={() => void move()}
          >
            ここに移す
          </button>
        </div>
      </div>
    </div>
  );
}
