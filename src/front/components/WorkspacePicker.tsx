import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  allWorkspacesId,
  allWorkspacesName,
  workspaceInUseMessage,
  workspaceNameSchema,
  type Workspace,
} from "../../shared/api/workspaces";
import { clearWorkspaceVimState } from "../buffer/keymap/apply-vim";
import { focusKey, focusBindingAvailable } from "../buffer/focus-keys";
import { resolveHints } from "../buffer/hints";
import type { BufferController, FieldDraft } from "../buffer/controller";
import { MoveButton, moveLabel, registerMoveDialog, type MoveOrigin } from "./MoveProjectDialog";
import { NfIcon } from "./NfIcon";
import type { WorkspaceActions } from "../lib/workspaces/api";
import type { WorkspaceStore } from "../lib/workspaces/store";
import type { ProjectSettingsApi } from "../lib/project-settings-api";
import { settingsPositionKey } from "./settings/SettingsForm";
import type { SettingsSaves } from "./settings/field-saves";
import { WorkspaceName } from "./WorkspaceName";
import {
  candidateWindowMaxHeight,
  completionKeyHints,
  CompletionWindow,
  drawCandidateWindow,
} from "../buffer/CompletionWindow";
import {
  completionShown,
  placeCandidateWindow,
  shownCompletionItems,
  stepSelection,
  type CompletionAnswer,
  type CompletionSpec,
  type CompletionWord,
} from "../buffer/completion-window";
import { eventKey } from "../buffer/keymap/notation";
import {
  completionForLine,
  createPathCompletion,
  insertLineCompletion,
  pathLineAt,
  type PathLine,
} from "./settings/path-completion";

type PickerControl =
  | `workspace:${string}`
  | "move"
  | "remove"
  | "create"
  | "name"
  | "cancel"
  | "submit";
type Creation = { text: string; error: string; saving: boolean };
const missingWorkspace =
  "作成したワークスペースを確認できませんでした。選び直してから、もう一度お試しください。";
const allChoice: Workspace = { id: allWorkspacesId, name: allWorkspacesName, projectIds: [] };

function selectionOf(input: HTMLInputElement | HTMLTextAreaElement) {
  return [input.selectionStart, input.selectionEnd, input.selectionDirection ?? "none"] as const;
}

function createNameForm() {
  let nameInput: HTMLInputElement | null = null;
  let selection: ReturnType<typeof selectionOf> | undefined;
  let input: Creation | null = null;
  let focused: PickerControl | undefined;
  let restore: PickerControl | undefined;
  const listeners = new Set<() => void>();
  function set(next: Creation | null) {
    input = next;
    listeners.forEach((notify) => notify());
  }
  return {
    snapshot: () => input,
    nameRef(this: void, node: HTMLInputElement | null) {
      nameInput = node;
      if (node && selection) node.setSelectionRange(...selection);
      if (node) selection = undefined;
    },
    control(id: PickerControl) {
      return {
        "data-workspace-control": id,
        onFocus: () => {
          focused = id;
        },
      };
    },
    transferring: () => restore !== undefined,
    preserveFocus() {
      restore = focused;
      selection = nameInput ? selectionOf(nameInput) : undefined;
    },
    focusMenu(this: void, group: HTMLDivElement | null) {
      if (!group) return;
      const { activeElement, body } = group.ownerDocument;
      const previous = restore;
      restore = undefined;
      if (group.contains(activeElement) || (previous && activeElement !== body)) return;
      const controls = Array.from(
        group.querySelectorAll<HTMLElement>("[data-workspace-control]:enabled"),
      );
      const target = controls.find((item) => item.dataset.workspaceControl === previous);
      (
        target ??
        controls.find((item) => item.matches("[aria-pressed=true]")) ??
        controls.find((item) => item.dataset.workspaceControl !== `workspace:${allWorkspacesId}`)
      )?.focus();
    },
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: () => {
      selection = undefined;
      focused = undefined;
      restore = undefined;
      set(null);
    },
    edit: (text: string) => set({ text, error: "", saving: false }),
    async submit(store: WorkspaceStore, choose: (space: Workspace | undefined) => void) {
      if (!input || input.saving) return;
      const { text } = input;
      const parsed = workspaceNameSchema.safeParse(text);
      if (parsed.data === allWorkspacesName) {
        set({ ...input, error: "この名前は使用中です。" });
        return;
      }
      if (!parsed.success) {
        set({
          ...input,
          error: !text.trim()
            ? "名前を入力してください。"
            : "制御文字を含めず、40 文字以内で入力してください。",
        });
        return;
      }
      const operation = store.operation();
      const sending = { ...input, saving: true };
      set(sending);
      try {
        const space = await store.create(parsed.data);
        if (input !== sending || operation !== store.operation()) return;
        set(null);
        choose(space);
      } catch (error) {
        if (input !== sending || operation !== store.operation()) return;
        set({
          text,
          saving: false,
          error:
            error instanceof Error
              ? error.message
              : "作成できませんでした。もう一度お試しください。",
        });
      } finally {
        if (input === sending) set({ ...sending, saving: false });
      }
    },
  };
}
type NameForm = ReturnType<typeof createNameForm>;

type PickerProps = {
  form: NameForm;
  store: WorkspaceStore;
  controller?: BufferController;
  selected: Workspace | null;
  open: boolean;
  change: (open: boolean, restore?: boolean) => void;
  shortcut?: string;
  choose: (space: Workspace | undefined) => void;
  register?: boolean;
  move?: () => void;
  remove?: () => void;
  cancel?: () => void;
  button?: React.RefObject<HTMLButtonElement | null>;
  required?: boolean;
};
function WorkspacePicker({
  form,
  store,
  controller,
  selected,
  open,
  change,
  shortcut,
  choose,
  register = false,
  move,
  remove,
  cancel,
  button,
  required = false,
}: PickerProps) {
  const { spaces } = useSyncExternalStore(store.subscribe, store.snapshot);
  const creating = useSyncExternalStore(form.subscribe, form.snapshot);
  const saving = creating?.saving;
  function back() {
    form.close();
    controller?.update({ workspaceMode: "NORMAL" });
  }
  function pick(space: Workspace) {
    back();
    choose(space);
  }
  function key(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    if (event.nativeEvent.isComposing) return;
    if (!open && !register && controller) {
      const panel = event.currentTarget.closest("[data-tree-panel]");
      if (panel) {
        focusKey(controller, event, "tree", (key) => {
          if (key === "j" || key === "<Down>" || key === "<Tab>")
            panel.querySelector<HTMLElement>('[data-focus="home"]')?.focus();
          if (key === "/") {
            const input = panel.querySelector<HTMLElement>('[data-focus="filter"]');
            if (input) input.focus();
            else panel.querySelector<HTMLElement>('[data-focus="search"]')?.click();
          }
          if (key === "<Esc>") panel.querySelector<HTMLElement>('[data-focus="clear"]')?.click();
        });
        return;
      }
    }
    if (event.key === "Escape" || (event.ctrlKey && event.key === "[")) {
      event.preventDefault();
      if (saving || required) return;
      if (creating) back();
      else if (open) change(false);
      else cancel?.();
      return;
    }
    if (creating) return;
    if (!open && register && (event.key === "Enter" || event.key === "Tab")) {
      event.preventDefault();
      if (selected) pick(selected);
      else if (event.key === "Enter") change(true);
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
    if (!open) {
      change(true);
      return;
    }
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=group] button"),
    );
    const index = items.findIndex((option) => option === event.target);
    const next =
      index === 0 && delta < 0
        ? items.findIndex((option) => option.dataset.workspaceControl === "create")
        : (index + delta + items.length) % items.length;
    items[next]?.focus();
  }
  const label = register ? "登録先のワークスペース" : "ワークスペース";
  const showingAll = selected?.id === allWorkspacesId;
  return (
    <div
      className="relative min-w-0 text-[13px]"
      onKeyDown={key}
      onFocus={() => {
        if (register || open) controller?.update({ workspaceMode: creating ? "INSERT" : "NORMAL" });
      }}
      onBlur={(event) => {
        if (
          required ||
          form.transferring() ||
          !event.relatedTarget ||
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        if (open && !saving) {
          form.close();
          change(false, false);
        }
        controller?.update({ workspaceMode: undefined });
      }}
    >
      <div className="mb-1.5 flex justify-between text-xs text-muted">
        <span className={register ? "font-bold text-ink" : ""}>{label}</span>
        {shortcut ? <span className="font-mono">{shortcut}</span> : null}
      </div>
      {required ? null : (
        <button
          type="button"
          ref={button}
          aria-label={label}
          data-workspace-toggle={register ? undefined : ""}
          data-focus={register ? undefined : "workspace"}
          aria-expanded={open}
          disabled={saving}
          className={`flex h-9 w-full items-center justify-between rounded-md border bg-surface px-2 font-bold ${open ? "border-accent" : "border-line"}`}
          onClick={() => {
            back();
            change(!open);
          }}
        >
          {selected ? (
            <WorkspaceName
              name={selected.name}
              all={showingAll}
              index={Math.max(
                0,
                spaces.findIndex((item) => item.id === selected.id),
              )}
            />
          ) : (
            "選んでください"
          )}
          <NfIcon name="chevron_down" size={14} />
        </button>
      )}
      {open ? (
        <div
          key={creating ? "form" : "choices"}
          ref={form.focusMenu}
          role="group"
          aria-label="ワークスペースの候補"
          className={`absolute left-0 z-50 w-full rounded-lg border border-line bg-surface p-1.5 shadow-lg ${!register && !creating ? "min-w-[min(16rem,90vw)]" : ""} ${register ? "bottom-full mb-2" : "top-full mt-1"}`}
        >
          {creating ? (
            <form
              className="flex flex-col gap-2 p-1"
              onSubmit={(event) => {
                event.preventDefault();
                void form.submit(store, choose);
              }}
            >
              <strong>ワークスペースを作成</strong>
              <label className="text-xs text-muted">
                名前
                <input
                  data-1p-ignore=""
                  ref={form.nameRef}
                  {...form.control("name")}
                  className="mt-1 w-full rounded border border-line px-2 py-1.5 text-sm text-ink"
                  disabled={saving}
                  value={creating.text}
                  onChange={(event) => {
                    form.edit(event.target.value);
                  }}
                />
              </label>
              {creating.error ? (
                <p role="alert" className="text-wait">
                  {creating.error}
                </p>
              ) : null}
              <div className="flex justify-end gap-2">
                {required ? null : (
                  <button
                    {...form.control("cancel")}
                    disabled={saving}
                    className="rounded-md border border-line px-2 py-1"
                    type="button"
                    onClick={back}
                  >
                    キャンセル
                  </button>
                )}
                <button
                  {...form.control("submit")}
                  disabled={saving}
                  className="rounded-md bg-accent px-3 py-1 font-bold text-white"
                >
                  作成
                </button>
              </div>
            </form>
          ) : (
            <>
              {register ? null : (
                <div className="mb-1 border-b border-line pb-1">
                  <button
                    type="button"
                    {...form.control(`workspace:${allWorkspacesId}`)}
                    aria-pressed={showingAll}
                    aria-label={allWorkspacesName}
                    className={`flex h-9 w-full items-center justify-between rounded px-2 focus-visible:outline-offset-[-2px] ${showingAll ? "bg-indigo-50 font-bold text-accent" : "hover:bg-raised"}`}
                    onClick={() => pick(allChoice)}
                  >
                    <WorkspaceName name={allWorkspacesName} index={0} all />
                    {showingAll ? "✓" : null}
                  </button>
                </div>
              )}
              <div className="max-h-48 overflow-auto">
                {spaces.map((space, index) => {
                  const active = space.id === selected?.id;
                  return (
                    <button
                      key={space.id}
                      type="button"
                      {...form.control(`workspace:${space.id}`)}
                      aria-pressed={active}
                      aria-label={space.name}
                      className={`flex h-9 w-full items-center justify-between rounded px-2 focus-visible:outline-offset-[-2px] ${active ? "bg-indigo-50 font-bold text-accent" : "hover:bg-raised"}`}
                      onClick={() => pick(space)}
                    >
                      <WorkspaceName name={space.name} index={index} />
                      {active ? "✓" : null}
                    </button>
                  );
                })}
              </div>
              <button
                {...form.control("create")}
                type="button"
                className="mt-1 w-full border-t border-line px-1 pt-2 pb-1 text-left font-bold text-accent"
                onClick={() => {
                  controller?.dismissConfirmation();
                  form.edit("");
                }}
              >
                <span aria-hidden="true">＋ </span>ワークスペースを作成
              </button>
              {move && !showingAll && spaces.length > 1 ? (
                <button
                  type="button"
                  {...form.control("move")}
                  className="w-full rounded px-1 py-2 text-left font-bold hover:bg-ground"
                  onClick={move}
                >
                  <span className="mr-1 inline-block align-middle">
                    <NfIcon name="arrow_right" size={14} />
                  </span>
                  {moveLabel}
                </button>
              ) : null}
              {remove && selected && !showingAll ? (
                <div className="mt-1 border-t border-line pt-1">
                  <button
                    type="button"
                    {...form.control("remove")}
                    className="w-full rounded px-1 py-2 text-left font-bold text-wait hover:bg-rose-50"
                    onClick={remove}
                  >
                    <DeleteIcon />
                    このワークスペースを削除
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function ChooseWorkspace({ store, retry }: { store: WorkspaceStore; retry: () => void }) {
  const { empty } = useSyncExternalStore(store.subscribe, store.snapshot);
  return (
    <ChooseOrCreate key={empty ? "create" : "choose"} store={store} retry={retry} empty={!!empty} />
  );
}

function ChooseOrCreate({
  store,
  retry,
  empty,
}: {
  store: WorkspaceStore;
  retry: () => void;
  empty: boolean;
}) {
  const { failed, deleted, notice } = useSyncExternalStore(store.subscribe, store.snapshot);
  const [open, setOpen] = useState(true);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const [form] = useState(() => {
    const created = createNameForm();
    if (empty) created.edit("");
    return created;
  });
  return (
    <div className="w-64 p-3">
      {empty ? (
        <p className="mb-3 text-sm">
          ワークスペースがありません。最初のワークスペースを作成してください。
        </p>
      ) : notice ? (
        <p role="alert" className="mb-3 text-sm">
          {notice}
        </p>
      ) : deleted ? (
        <p className="mb-3 text-sm">
          表示中のワークスペースが削除されました。表示先を選び直してください。
        </p>
      ) : null}
      {failed || unconfirmed ? (
        <div role="alert" className="mb-3 text-sm">
          {failed ? "所属を確認できませんでした。" : missingWorkspace}
          <button
            onClick={() => {
              setUnconfirmed(false);
              retry();
            }}
            className="font-bold text-accent"
          >
            再試行
          </button>
        </div>
      ) : null}
      <WorkspacePicker
        store={store}
        form={form}
        selected={null}
        open={open || empty}
        required={empty}
        button={button}
        change={(value, restore = true) => {
          setOpen(value);
          if (!value && restore) button.current?.focus();
        }}
        choose={(space) => {
          if (space) void store.select(space.id);
          else setUnconfirmed(true);
        }}
      />
    </div>
  );
}

function DeleteIcon() {
  return (
    <span className="mr-1 inline-block align-middle">
      <NfIcon name="trash" size={14} />
    </span>
  );
}

function CurrentWorkspace({
  button,
  form,
  controller,
  store,
  move,
  remove,
}: {
  button: React.RefObject<HTMLButtonElement | null>;
  move: (origin: MoveOrigin) => void;
  remove: (target: Workspace) => void;
  form: NameForm;
  controller: BufferController;
  store: WorkspaceStore;
}) {
  const { selected } = useSyncExternalStore(store.subscribe, store.snapshot);
  const { workspaceMenu } = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const previous = useRef<HTMLElement | null>(null);
  const [hint] = resolveHints(
    [["workspace.select", ""]],
    controller.entries().filter((entry) => focusBindingAvailable(entry.keys, controller.leader)),
    controller.actions,
  );
  const change = (open: boolean, restore = true) => {
    if (open) controller.dismissConfirmation();
    controller.update({ workspaceMenu: open, workspaceMode: open ? "NORMAL" : undefined });
    if (!open && restore) {
      const target = previous.current;
      previous.current = null;
      if (target?.isConnected && !target.matches(":disabled")) target.focus();
      else controller.focus(controller.snapshot().active);
    }
  };
  return (
    <div
      className="shrink-0 bg-ground px-3 pt-3 pb-1"
      onFocusCapture={(event) => {
        const from = event.relatedTarget;
        if (event.target.matches("[data-workspace-toggle]") && controller.windowPosition("tree"))
          previous.current = button.current;
        else if (from instanceof HTMLElement && !event.currentTarget.contains(from))
          previous.current = from;
      }}
    >
      <WorkspacePicker
        form={form}
        store={store}
        controller={controller}
        selected={selected}
        open={!!workspaceMenu}
        shortcut={hint?.[0]}
        button={button}
        move={() => {
          const { treeOpen, active } = controller.snapshot();
          change(false, false);
          move(treeOpen ? "menu" : { window: active });
        }}
        remove={() => {
          change(false);
          if (selected) remove(selected);
        }}
        change={change}
        choose={(space) => {
          if (!space) {
            controller.pauseCommand();
            controller.notify(missingWorkspace, "error");
            return;
          }
          change(false, space.id === selected?.id);
          void store.select(space.id);
        }}
      />
    </div>
  );
}

type RegistrationDraft = {
  origin: { side: "tree" | "main"; id?: string };
  form: NameForm;
  controller?: BufferController;
  path: string;
  errors: string[];
  pathState?: { selection: ReturnType<typeof selectionOf>; closed: string | null };
  target?: Workspace;
  saving: boolean;
  choosing: boolean;
  focus?: "target" | "main" | "tree" | "submit";
  rowId?: string;
};

function registrationNote(registered: { path: string; notes: string[] }[]): string | undefined {
  if (registered.length === 1) return registered[0]!.notes.join(" / ") || undefined;
  const parts = registered
    .filter(({ notes }) => notes.length)
    .map(({ path, notes }) => `${path}: ${notes.join(" / ")}`);
  return parts.length ? parts.join(" / ") : undefined;
}

export type WorkspaceInputs = {
  moveOrigin?: MoveOrigin;
  menu?: NameForm;
  registration?: RegistrationDraft;
  field?: FieldDraft;
  settingsId?: string;
  saves?: SettingsSaves;
};

export function registerWorkspaceControls(
  controller: BufferController,
  store: WorkspaceStore,
  api: ProjectSettingsApi,
  workspaces: WorkspaceActions,
  inputs?: WorkspaceInputs,
) {
  const menu = inputs?.menu ?? createNameForm();
  let registration: RegistrationDraft | undefined;
  let submitFocused = false;
  function beginOperation() {
    controller.pauseCommand();
    if (!store.saving()) return true;
    controller.notify(store.savingNotice(), "error");
    return false;
  }
  function register(previous?: RegistrationDraft) {
    if (!previous && controller.snapshot().prompt?.registration) return;
    if (!previous && !beginOperation()) return;
    const { selected: current } = store.snapshot();
    if (!current) return;
    const side = controller.snapshot().active === "tree" ? "tree" : "main";
    const draft: RegistrationDraft = previous ?? {
      origin: { side, id: controller.windowPosition(side)?.id },
      form: createNameForm(),
      path: "",
      errors: [],
      saving: false,
      choosing: false,
      focus: "target",
    };
    if (previous && (draft.origin.side === "main" || controller.snapshot().treeOpen)) {
      controller.update({ active: draft.origin.side });
      if (draft.origin.id) controller.restoreRowOnOpen(draft.origin.side, draft.origin.id);
    }
    draft.controller = controller;
    const button = { current: null as HTMLButtonElement | null };
    const submit = { current: null as HTMLButtonElement | null };
    const completion = createPathCompletion(api.pathCandidates);
    const cancel = () => controller.closePrompt(undefined, draft.origin);
    controller.openPrompt({
      label: "プロジェクトのパス",
      target: "Git リポジトリかディレクトリ",
      verb: "登録する",
      singleLine: true,
      discardOnClose: true,
      initialText: draft.path,
      registration: () => (
        <Registration
          cancel={cancel}
          editor={
            <RegistrationPath
              draft={draft}
              cancel={cancel}
              controller={controller}
              completion={completion}
              button={button}
              submit={submit}
              initialFocus={draft.focus}
            />
          }
          controller={controller}
          store={store}
          target={draft.target ?? (current.id === allWorkspacesId ? undefined : current)}
          confirmed={!!draft.target}
          initialFocus={draft.focus}
          submitFocus={(focused) => {
            submitFocused = focused;
          }}
          button={button}
          submit={submit}
          saving={draft.saving}
          form={draft.form}
          open={draft.choosing}
          choosing={(value) => {
            draft.choosing = value;
            controller.update({});
          }}
          choose={(space) => {
            const active = draft.controller;
            if (!active) return;
            const confirmed = !!draft.target;
            draft.choosing = false;
            draft.target = space;
            if (!space) {
              active.pauseCommand();
              active.notify(missingWorkspace, "error", "registration");
            }
            if (!active.snapshot().workspaceMenu) {
              active.update({ workspaceMode: undefined, active: "prompt" });
              if (confirmed && space) active.focus("prompt", true);
            }
          }}
        />
      ),
      async submit(text) {
        const workspaceId = draft.target?.id;
        if (!workspaceId || !store.visible() || draft.saving || draft.choosing) return false;
        const entries = text
          .split("\n")
          .map((raw) => ({ raw, path: raw.trim() }))
          .filter(({ path }) => path !== "");
        if (!entries.length) return false;
        controller.pauseCommand();
        draft.saving = true;
        controller.update({});
        const operation = store.operation();
        const registered: { path: string; project: string; notes: string[] }[] = [];
        const failures: { raw: string; path: string; reason: string }[] = [];
        try {
          const sent = await store.save(
            store.snapshot().selected?.id === allWorkspacesId ? allWorkspacesId : workspaceId,
            async () => {
              for (const entry of entries) {
                try {
                  const result = await api.register(entry.path, workspaceId);
                  registered.push({
                    path: entry.path,
                    project: result.project.id,
                    notes: result.notes,
                  });
                } catch (error) {
                  failures.push({
                    raw: entry.raw,
                    path: entry.path,
                    reason: error instanceof Error ? error.message : "登録できませんでした",
                  });
                }
              }
              const note = registrationNote(registered);
              if (failures.length)
                return { project: registered.at(-1)?.project ?? "", note, stay: true as const };
              return { project: registered.at(-1)!.project, note };
            },
            operation,
            () => !!draft.controller,
          );
          if (!sent) {
            draft.controller?.notify(store.savingNotice(), "error", "registration");
            return false;
          }
          if (failures.length) {
            const remaining = failures.map(({ raw }) => raw).join("\n");
            draft.path = remaining;
            draft.errors = failures.map(({ path, reason }) => `${path}: ${reason}`);
            const note = registrationNote(registered);
            if (note) draft.controller?.notify(note, "info", "registration");
            draft.controller?.replacePromptText(remaining, true);
            if (draft.controller?.snapshot().active === "prompt")
              draft.controller.focus("prompt", true);
            return false;
          }
          return true;
        } catch (error) {
          if (operation === store.operation())
            draft.controller?.notify(
              error instanceof Error ? error.message : "送れませんでした",
              "error",
              "registration",
            );
          if (draft.controller?.snapshot().active === "prompt")
            draft.controller.focus("prompt", true);
          return false;
        } finally {
          draft.saving = false;
          draft.controller?.update({});
        }
      },
      close() {
        if (registration !== draft) return;
        draft.controller = undefined;
        draft.form.close();
        registration = undefined;
      },
    });
    registration = draft;
    if (draft.choosing || draft.focus === "target")
      controller.update({ workspaceMode: draft.form.snapshot() ? "INSERT" : "NORMAL" });
    else if (draft.focus === "main" || draft.focus === "tree") {
      const active =
        draft.focus === "tree" && !controller.snapshot().treeOpen ? "main" : draft.focus;
      controller.update({ active, mode: "NORMAL" });
      if (active === draft.focus && draft.rowId) controller.restoreRowOnOpen(active, draft.rowId);
    }
  }
  const dialog = registerMoveDialog(controller, store, api, workspaces, inputs?.moveOrigin);
  function move(origin: MoveOrigin) {
    if (beginOperation()) dialog.open(origin);
  }
  let deleting: { target: Workspace; cancel: () => void } | undefined;
  function removeWorkspace(target: Workspace) {
    if (!beginOperation()) return;
    if (target.projectIds.length) {
      controller.notify(workspaceInUseMessage(target), "error");
      return;
    }
    const question = `「${target.name}」を削除しますか?`;
    const empty = "登録中のプロジェクトはありません。";
    const text = question + " " + empty;
    const cancel = controller.confirm(
      text,
      controller.context(),
      async () => {
        deleting = undefined;
        await store.remove(target, () => workspaces.remove(target));
      },
      false,
      <div className="absolute inset-0 bottom-14 z-40 bg-slate-950/15">
        <div className="absolute top-[4.75rem] left-3 w-[min(22rem,90%)] rounded-lg bg-surface p-4 text-sm shadow-lg">
          <h2 className="font-bold break-all text-wait">
            <DeleteIcon />
            {question}
          </h2>
          <p className="mt-3 leading-6">{empty}</p>
          <div className="mt-3 border-t border-line pt-3 text-[13px] text-muted">
            y　削除する　　n　やめる
          </div>
        </div>
      </div>,
    );
    deleting = { target, cancel };
  }
  controller.options.workspace = {
    name: store.snapshot().selected?.name ?? "",
    register: () => register(),
    moveButton: (
      <MoveButton button={dialog.buttons.empty} open={() => move("empty")} store={store} />
    ),
    picker: (
      <CurrentWorkspace
        button={dialog.buttons.menu}
        controller={controller}
        store={store}
        form={menu}
        move={move}
        remove={removeWorkspace}
      />
    ),
  };
  const origin = inputs?.registration?.origin;
  const settingsId =
    origin?.side === "main" && inputs?.registration?.focus !== "main"
      ? origin.id
      : inputs?.settingsId;
  if (settingsId && controller.options.url)
    controller.positions.setPosition(
      settingsPositionKey(controller.options.url, controller.options.entry),
      { id: settingsId, line: 0, column: 0, topLine: 0 },
    );
  if (inputs?.registration) register(inputs.registration);
  if (inputs?.field)
    controller.options.resumeField = {
      ...inputs.field,
      interaction: controller.interactionRevision(),
    };
  const stopValidation = store.subscribe(() => {
    const { selected, spaces } = store.snapshot();
    if (deleting) {
      const { id, projectIds } = deleting.target;
      if (
        selected?.id !== id ||
        selected.projectIds.length !== projectIds.length ||
        projectIds.some((p) => !selected.projectIds.includes(p))
      ) {
        deleting.cancel();
        deleting = undefined;
        if (selected?.id === id && selected.projectIds.length)
          controller.notify(workspaceInUseMessage(selected), "error");
      }
    }
    const target = registration?.target;
    if (
      registration &&
      selected &&
      store.visible() &&
      target &&
      !spaces.some((space) => space.id === target.id)
    ) {
      registration.target = undefined;
      controller.update({});
    }
  });
  if (inputs?.menu)
    controller.update({
      workspaceMenu: true,
      workspaceMode: menu.snapshot() ? "INSERT" : "NORMAL",
    });
  const leave = controller.onLeave(() => {
    menu.close();
    if (controller.snapshot().workspaceMenu)
      controller.update({ workspaceMenu: false, workspaceMode: undefined });
    if (registration) controller.closePrompt();
  });
  const remove = controller.actions.register({
    name: "workspace.select",
    label: "ワークスペースを選ぶ",
    group: "ウィンドウ",
    where: "どこでも",
    run: () => {
      controller.dismissConfirmation();
      controller.update({ workspaceMenu: true, workspaceMode: "NORMAL" });
    },
  });
  let transferring = false;
  const stop = () => {
    clearWorkspaceVimState();
    stopValidation();
    dialog.stop();
    remove();
    leave();
    if (!transferring) menu.close();
  };
  function take(): WorkspaceInputs {
    transferring = true;
    const draft = registration;
    const { active, workspaceMode, workspaceMenu } = controller.snapshot();
    if (workspaceMenu) menu.preserveFocus();
    if (draft) {
      if (draft.choosing && !workspaceMenu) draft.form.preserveFocus();
      if (!workspaceMenu && workspaceMode) draft.focus = "target";
      else if (active === "main" || active === "tree") {
        draft.focus = active;
        draft.rowId = controller.windowPosition(active)?.id;
      } else if (!draft.target) draft.focus = "target";
      else draft.focus = submitFocused ? "submit" : undefined;
      controller.flushPrompt();
      draft.path = controller.promptText();
      draft.controller = undefined;
      registration = undefined;
    }
    return {
      menu: workspaceMenu ? menu : undefined,
      registration: draft,
      moveOrigin: dialog.origin(),
    };
  }
  return Object.assign(stop, { take });
}

function Registration({
  cancel,
  form,
  open,
  controller,
  store,
  editor,
  target,
  choose,
  confirmed,
  initialFocus,
  submitFocus,
  button,
  submit,
  saving,
  choosing,
}: {
  controller: BufferController;
  store: WorkspaceStore;
  form: NameForm;
  open: boolean;
  cancel: () => void;
  editor: ReactNode;
  target: Workspace | undefined;
  choose: (space: Workspace | undefined) => void;
  confirmed: boolean;
  initialFocus: RegistrationDraft["focus"];
  submitFocus: (focused: boolean) => void;
  button: React.RefObject<HTMLButtonElement | null>;
  submit: React.RefObject<HTMLButtonElement | null>;
  saving: boolean;
  choosing: (value: boolean) => void;
}) {
  const visible = useSyncExternalStore(store.subscribe, store.visible);
  const initial = useRef(open || controller.snapshot().workspaceMenu ? undefined : initialFocus);
  return (
    <div
      className="mx-2 mb-2 flex shrink-0 items-start gap-3 rounded-lg border border-line bg-ground p-3 shadow-md"
      onFocusCapture={(event: React.FocusEvent<HTMLElement>) =>
        submitFocus(event.target === submit.current)
      }
      ref={(host) => {
        if (host && initial.current && !open && !controller.snapshot().workspaceMenu) {
          const focus = initial.current;
          initial.current = undefined;
          if (focus === "target") button.current?.focus();
          if (focus === "submit" && !submit.current?.disabled) submit.current?.focus();
        }
        if (host && !confirmed) {
          const { active, workspaceMenu, modal } = controller.snapshot();
          if (
            active === "prompt" &&
            !open &&
            !workspaceMenu &&
            !modal &&
            host.ownerDocument.activeElement === host.ownerDocument.body
          )
            button.current?.focus();
          return controller.registerPromptFocus(() => button.current?.focus());
        }
      }}
    >
      <div className="w-60 shrink-0">
        <WorkspacePicker
          store={store}
          register
          form={form}
          controller={controller}
          selected={target ?? null}
          open={open}
          button={button}
          change={(value, restore = true) => {
            choosing(value);
            if (!value && restore) button.current?.focus();
          }}
          cancel={cancel}
          choose={choose}
        />
      </div>
      <div className="min-w-0 flex-1">
        {confirmed ? (
          editor
        ) : (
          <label className="block text-xs font-bold">
            プロジェクトのパス{" "}
            <span className="font-normal text-muted">Git リポジトリかディレクトリ</span>
            <input
              data-1p-ignore=""
              aria-label="プロジェクトのパス"
              className="mt-1.5 block h-9 w-full rounded-md border border-line bg-raised px-3 text-sm font-normal"
              disabled
              placeholder="登録先を確定すると入力できます"
            />
            {target || open ? null : (
              <div className="mt-1.5 font-normal text-muted">
                Enter 登録先を選ぶ　Esc キャンセル
              </div>
            )}
          </label>
        )}
      </div>
      <button
        ref={submit}
        type="button"
        onFocus={() =>
          controller.update({ workspaceMode: undefined, active: "prompt", mode: "NORMAL" })
        }
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (eventKey(e) === "<Esc>") {
            e.preventDefault();
            cancel();
          }
          if (e.key === "Tab" && e.shiftKey) {
            e.preventDefault();
            controller.focus("prompt", true);
          }
        }}
        className="mt-[22px] h-9 shrink-0 rounded-md bg-accent px-4 text-[13px] font-bold text-white disabled:opacity-40"
        disabled={!visible || open || saving || !confirmed || !controller.promptText().trim()}
        onClick={() => void controller.submitPrompt(controller.promptText())}
      >
        登録する
      </button>
    </div>
  );
}

function lineRows(value: string) {
  return Math.min(5, Math.max(1, value.split("\n").length));
}

function RegistrationPath({
  cancel,
  draft,
  controller,
  completion,
  button,
  submit,
  initialFocus,
}: {
  controller: BufferController;
  draft: RegistrationDraft;
  cancel: () => void;
  completion: CompletionSpec;
  button: React.RefObject<HTMLButtonElement | null>;
  submit: React.RefObject<HTMLButtonElement | null>;
  initialFocus: RegistrationDraft["focus"];
}) {
  const path = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const closedLine = useRef<string | null>(draft.pathState?.closed ?? null);
  const [rows, setRows] = useState(() => lineRows(controller.promptText()));
  const [popup, setPopup] = useState<{
    answer: CompletionAnswer;
    word: CompletionWord;
    line: PathLine;
    selected: number;
  } | null>(null);
  function refresh() {
    const input = path.current;
    if (!input || !input.matches(":focus") || composing.current) return;
    const cursor = input.selectionStart ?? input.value.length;
    const current = pathLineAt(input.value, cursor);
    if (closedLine.current !== null) {
      if (closedLine.current === current.text) {
        setPopup(null);
        return;
      }
      closedLine.current = null;
    }
    const found = completionForLine(input.value, cursor, completion);
    if (!found) {
      setPopup(null);
      return;
    }
    const { word, line, answer } = found;
    setPopup((prev) => {
      if (!completionShown(answer)) return null;
      const retained =
        prev?.word.query === word.query &&
        prev.word.from === word.from &&
        prev.line.start === line.start &&
        prev.answer.kind === "items"
          ? prev.answer.items[prev.selected]?.insert
          : undefined;
      const selected =
        answer.kind === "items"
          ? Math.max(
              0,
              shownCompletionItems(answer.items).items.findIndex(
                (item) => item.insert === retained,
              ),
            )
          : 0;
      return { answer, word, line, selected };
    });
  }
  useLayoutEffect(() => {
    const input = path.current!;
    const selection = draft.pathState?.selection;
    if (selection) input.setSelectionRange(...selection);
    else input.setSelectionRange(input.value.length, input.value.length);
    const flush = controller.registerPromptFlush(() => {
      draft.pathState = { selection: selectionOf(input), closed: closedLine.current };
    });
    const stop = completion.subscribe(refresh);
    const focus = controller.registerPromptFocus(() => input.focus());
    const update = controller.registerPromptUpdate((text) => {
      input.value = text;
      controller.setPromptDraft(input.value);
      closedLine.current = pathLineAt(input.value, input.value.length).text;
      setRows(lineRows(input.value));
      setPopup(null);
    });
    const state = controller.snapshot();
    if (
      state.active === "prompt" &&
      !state.workspaceMenu &&
      !state.workspaceMode &&
      initialFocus !== "submit"
    ) {
      input.focus();
    }
    return () => {
      flush();
      stop();
      focus();
      update();
    };
  }, [controller, completion, draft]);
  function pick(index: number) {
    const input = path.current!;
    if (popup?.answer.kind !== "items") return;
    const item = popup.answer.items[index];
    if (!item) return;
    const inserted = insertLineCompletion(
      input.value,
      popup.line,
      popup.word,
      item.insert,
      item.continues ?? false,
    );
    input.value = inserted.text;
    input.setSelectionRange(inserted.cursor, inserted.cursor);
    controller.setPromptDraft(inserted.text);
    setRows(lineRows(inserted.text));
    if (item.continues) {
      closedLine.current = null;
      refresh();
    } else {
      closedLine.current = item.insert;
      setPopup(null);
    }
  }
  function place(el: HTMLDivElement | null) {
    if (!el) return;
    const input = path.current!;
    const page = input.ownerDocument.defaultView!;
    const position = () => {
      const frame = input.getBoundingClientRect();
      drawCandidateWindow(
        el,
        placeCandidateWindow({
          frame,
          line: frame,
          visible: frame,
          anchor: frame.left,
          maxHeight: candidateWindowMaxHeight,
          viewportBottom: page.innerHeight,
        }),
        { top: 0, left: 0 },
      );
    };
    position();
    page.addEventListener("resize", position);
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(position);
    observer?.observe(input);
    return () => {
      page.removeEventListener("resize", position);
      observer?.disconnect();
    };
  }
  function keyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    e.stopPropagation();
    if (e.nativeEvent.isComposing || composing.current) return;
    if (e.key === "Enter" && e.shiftKey) return;
    const token = eventKey(e);
    if (!token) return;
    const action = controller.completionAction(token);
    if (popup && (token === "<Esc>" || action === "prompt.completion.close")) {
      e.preventDefault();
      const cursor = e.currentTarget.selectionStart ?? e.currentTarget.value.length;
      closedLine.current = pathLineAt(e.currentTarget.value, cursor).text;
      setPopup(null);
      return;
    }
    if (popup?.answer.kind === "items") {
      if (action === "prompt.completion.accept") {
        e.preventDefault();
        pick(popup.selected);
        return;
      }
      if (action === "prompt.completion.next" || action === "prompt.completion.prev") {
        e.preventDefault();
        const count = shownCompletionItems(popup.answer.items).items.length;
        setPopup({
          ...popup,
          selected: stepSelection(
            popup.selected,
            count,
            action === "prompt.completion.next" ? 1 : -1,
          ),
        });
        return;
      }
    }
    if (token === "<Esc>") {
      e.preventDefault();
      cancel();
    } else if (token === "<CR>") {
      e.preventDefault();
      if (draft.saving) return;
      void controller.submitPrompt(e.currentTarget.value);
    } else if (e.key === "Tab") {
      e.preventDefault();
      (e.shiftKey || submit.current?.disabled ? button : submit).current?.focus();
    }
  }
  return (
    <>
      <label className="mb-1.5 block text-xs font-bold">
        プロジェクトのパス{" "}
        <span className="font-normal text-muted">Git リポジトリかディレクトリ</span>
      </label>
      <div className="registration-path relative">
        <textarea
          data-1p-ignore=""
          ref={path}
          rows={rows}
          autoComplete="off"
          spellCheck={false}
          className="block w-full resize-none rounded-md border border-line bg-surface px-3 py-1.5 font-mono text-sm leading-6 focus:outline-2 focus:outline-accent disabled:opacity-60"
          aria-label="プロジェクトのパス"
          defaultValue={controller.promptText()}
          disabled={draft.saving}
          onKeyDown={keyDown}
          onSelect={refresh}
          onChange={(e) => {
            closedLine.current = null;
            if (draft.errors.length) draft.errors = [];
            controller.setPromptDraft(e.target.value);
            setRows(lineRows(e.target.value));
            refresh();
          }}
          onFocus={() => {
            controller.update({ active: "prompt", mode: "INSERT", workspaceMode: undefined });
            refresh();
          }}
          onBlur={() => setPopup(null)}
          onCompositionStart={() => {
            composing.current = true;
            setPopup(null);
          }}
          onCompositionEnd={() => {
            composing.current = false;
            refresh();
          }}
        />
        {popup ? (
          <CompletionWindow
            answer={popup.answer}
            selected={popup.selected}
            keys={completionKeyHints(controller.entries())}
            place={place}
            pick={pick}
          />
        ) : null}
      </div>
      <div className="mt-1.5 text-xs text-muted">
        {popup ? "Esc 候補を閉じる" : "Enter 登録する　Shift+Enter 改行　Esc キャンセル"}
      </div>
      {draft.errors.length ? (
        <ul
          role="alert"
          className="mt-1 max-h-16 overflow-y-auto text-[12px] text-wait wrap-anywhere"
        >
          {draft.errors.map((error, index) => (
            <li key={index}>{error}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
