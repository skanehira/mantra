import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { SplitWindowContext, type BufferController } from "../../buffer/controller";
import {
  candidateWindowMaxHeight,
  CompletionWindow,
  completionKeyHints,
  drawCandidateWindow,
} from "../../buffer/CompletionWindow";
import {
  acceptCompletion,
  completionShown,
  findCompletionWord,
  placeCandidateWindow,
  shownCompletionItems,
  stepSelection,
  type CandidateWindowPlacement,
  type CompletionAnswer,
  type CompletionSpec,
  type CompletionWord,
} from "../../buffer/completion-window";
import { controls, focusKey, moveFocus, useFocusWindow } from "../../buffer/focus-keys";
import { eventKey } from "../../buffer/keymap/notation";
import type { FieldDef, FieldValue, SaveField } from "../../buffer/line";
import { displayValue, readNumber, readText, stepField } from "../../items/field-value";
import { projectColor } from "../../lib/project-color";
import type { ProjectSection } from "./project-section";
import "./settings.css";

const CompletionOverlay = createContext<HTMLElement | null>(null);

type Rectangle = { left: number; top: number; bottom: number; width: number };

export function placeSkillCandidates(input: {
  field: Rectangle;
  visible: { top: number; bottom: number };
  overlay: { left: number; top: number; bottom: number };
}): CandidateWindowPlacement {
  const { field, visible, overlay } = input;
  const placed = placeCandidateWindow({
    line: { top: field.top, bottom: field.bottom },
    visible,
    anchor: field.left,
    frame: { left: field.left, width: field.width, top: field.top, bottom: field.bottom },
    maxHeight: candidateWindowMaxHeight,
    viewportBottom: visible.bottom,
  });
  const left = placed.left + field.left - overlay.left;
  return placed.side === "below"
    ? { ...placed, left, top: placed.top + field.top - overlay.top }
    : { ...placed, left, bottom: placed.bottom + overlay.bottom - field.bottom };
}

type Row = {
  label: string;
  keywords?: string;
  pendingAction?: string;
  content?: ReactNode;
  field?: FieldDef;
};
export type Group = { heading: string; description: string; rows: Row[] };
type FormProps = {
  controller: BufferController;
  section?: ProjectSection;
  global: Group[];
  project: Group[];
  save: SaveField;
};
type Tab = "global" | "project";
const firstGlobal = "settings.agent";

const decrease = "1 件減らす";
const increase = "1 件増やす";
function filterGroups(groups: Group[], term: string, selected?: string) {
  if (!term) return groups;
  return groups.flatMap((group) => {
    const rows = group.rows.filter(
      (row) =>
        (selected !== undefined && row.pendingAction === selected) ||
        [
          group.heading,
          row.label,
          row.keywords ?? "",
          ...(row.field?.type === "number" ? [decrease, increase] : []),
        ].some((text) => text.toLowerCase().includes(term)),
    );
    return rows.length ? [{ ...group, rows }] : [];
  });
}

type FieldProps = Pick<FormProps, "controller" | "save"> & {
  local: (key: string) => void;
  field: FieldDef;
  schedule?: ProjectSection["schedule"];
  saves?: ProjectSection["saves"];
  shown: boolean;
  flush: React.RefObject<(() => void) | null>;
};

function Setting({ controller, field, save, flush, local, schedule, saves, shown }: FieldProps) {
  const { name, label, options = [], type } = field;
  const [initial] = useState(() => saves?.draft(name));
  const [draft, setDraft] = useState(() => {
    const resumed = controller.resumableField();
    return resumed?.name === name ? resumed.text : initial?.text;
  });
  const [error, setError] = useState(initial?.failed ?? false);
  const [option, setOption] = useState<string | null>(null);
  const [override, setOverride] = useState<FieldValue>();
  const [saving, setSaving] = useState(false);
  const overlay = useContext(CompletionOverlay);
  const [completion, setCompletion] = useState<CompletionSpec | null>(null);
  const [popup, setPopup] = useState<{
    answer: CompletionAnswer;
    word: CompletionWord;
    selected: number;
  } | null>(null);
  const pending = useRef<(() => void) | null>(null);
  const mounted = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const restore = useRef(false);
  const composing = useRef(false);
  const closed = useRef(false);
  const completionRefresh = useRef<(() => void) | null>(null);
  const measure = useRef<(() => void) | null>(null);
  const visible = override ?? field.value;
  const canEdit = () => !saving && (field.canEdit?.() ?? true);
  const editing = draft !== undefined;
  function leave() {
    if (controller.snapshot().editingSetting === name)
      controller.update({ field: null, editingSetting: undefined, mode: "NORMAL" });
  }
  function close(refocus: boolean, cancel = false) {
    restore.current = refocus;
    saves?.discardDraft(name);
    setDraft(undefined);
    setOption(null);
    setError(false);
    setCompletion(null);
    setPopup(null);
    closed.current = false;
    leave();
    if (cancel) field.onCancel?.();
  }
  function finish(result: Promise<void>, show: FieldValue | undefined) {
    setSaving(true);
    setOverride(show);
    void result
      .then(
        () => {
          if (!mounted.current) return;
          close(input.current?.matches(":focus") ?? false);
        },
        (err: unknown) => {
          if (!mounted.current) return;
          setError(true);
          controller.notify(
            err instanceof Error ? err.message : label + "を書き換えられませんでした",
            "error",
          );
        },
      )
      .finally(() => {
        if (mounted.current) {
          setSaving(false);
          setOverride(undefined);
        }
      });
  }
  const send = (value: FieldValue, text?: string) => {
    if (!canEdit()) return;
    finish(save(name, value, field.editScope, text), value);
  };
  useLayoutEffect(() => {
    mounted.current = true;
    const inherited = field.resumeSave?.();
    if (inherited)
      finish(inherited.result, inherited.scope === field.editScope ? inherited.value : undefined);
    return () => {
      mounted.current = false;
      if (pending.current) {
        pending.current();
        pending.current = null;
        flush.current = null;
      }
      leave();
    };
  }, []);
  useLayoutEffect(() => {
    if (!shown) {
      leave();
      return;
    }
    if (!input.current) return;
    if (input.current.matches(":focus"))
      controller.update({ mode: "INSERT", field: "text", editingSetting: name });
    const resume = controller.resumableField();
    if (resume?.name !== name) return;
    controller.options.resumeField = undefined;
    if (!resume.background) input.current.focus();
    input.current.setSelectionRange(resume.start, resume.end);
  }, [shown, controller, name]);
  useLayoutEffect(() => {
    if (restore.current) {
      restore.current = false;
      (input.current ?? button.current)?.focus();
      if (input.current && field.completion) {
        const end = input.current.value.length;
        input.current.setSelectionRange(end, end);
      }
    }
    if (option !== null) {
      const selected = Array.from(menu.current?.querySelectorAll("button") ?? []).find(
        (item) => item.value === option,
      );
      if (!selected) {
        close(true);
        return;
      }
      const target = selected.disabled
        ? (menu.current?.querySelector("button:enabled") ?? menu.current)
        : selected;
      if (target instanceof HTMLElement) {
        target.focus();
        target.scrollIntoView?.({ block: "nearest" });
      }
    }
  }, [option, editing, options]);
  function step(delta: number) {
    if (!canEdit() || !schedule) return;
    field.onOpen?.();
    const next = stepField(field, visible, delta);
    if (next === visible) return;
    if (pending.current) pending.current();
    setOverride(next);
    const commit = () => {
      if (!pending.current) return;
      pending.current();
      pending.current = null;
      flush.current = null;
      if (next !== field.value && canEdit()) send(next);
      else setOverride(undefined);
    };
    pending.current = schedule(commit, 500);
    flush.current = commit;
  }
  const open = () => {
    if (!canEdit()) return;
    if (pending.current) {
      flush.current?.();
      return;
    }
    setError(false);
    if (type === "toggle") {
      send(!visible);
      return;
    }
    if (type === "choice") {
      field.onOpen?.();
      const enabled = options.filter((item) => !item.disabled);
      setOption(
        enabled.find((item) => item.value === visible)?.value ??
          enabled[0]?.value ??
          options[0]?.value ??
          null,
      );
      controller.update({ field: "choice", editingSetting: name });
    } else {
      restore.current = true;
      closed.current = false;
      setPopup(null);
      setCompletion(field.completion?.() ?? null);
      setDraft(String(visible));
    }
  };
  useLayoutEffect(() => {
    const inputEl = input.current;
    const spec = completion;
    if (!editing || !inputEl || !spec) return;
    const refresh = () => {
      const el = input.current;
      if (!el || !el.matches(":focus") || composing.current || closed.current) {
        setPopup(null);
        return;
      }
      const word = findCompletionWord(el.value, el.selectionStart ?? el.value.length, spec.sources);
      if (!word) {
        setPopup(null);
        return;
      }
      const answer = spec.sources[word.index].query(word.query);
      setPopup((prev) => {
        if (!completionShown(answer)) return null;
        const retained =
          prev?.word.query === word.query && prev.answer.kind === "items"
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
        return { answer, word, selected };
      });
    };
    completionRefresh.current = refresh;
    const stop = spec.subscribe(refresh);
    refresh();
    return () => {
      completionRefresh.current = null;
      stop();
      setPopup(null);
    };
  }, [editing, completion]);
  useLayoutEffect(() => {
    if (popup) measure.current?.();
  }, [popup]);
  const place = useCallback(
    (element: HTMLDivElement | null) => {
      measure.current = null;
      if (!element) return;
      const inputEl = input.current;
      const view = element.ownerDocument.defaultView;
      if (!inputEl || !overlay || !view) return;
      const scroll = inputEl.closest<HTMLElement>(".pr-scroll");
      const position = () => {
        const field = inputEl.getBoundingClientRect();
        const visible = scroll
          ? scroll.getBoundingClientRect()
          : new DOMRect(0, 0, view.innerWidth, view.innerHeight);
        const box = overlay.getBoundingClientRect();
        drawCandidateWindow(
          element,
          placeSkillCandidates({
            field,
            visible: { top: visible.top, bottom: visible.bottom },
            overlay: box,
          }),
          { top: 0, left: 0 },
        );
      };
      measure.current = position;
      position();
      view.addEventListener("resize", position);
      const observer =
        typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(position);
      observer?.observe(inputEl);
      if (scroll) {
        observer?.observe(scroll);
        scroll.addEventListener("scroll", position);
      }
      return () => {
        measure.current = null;
        view.removeEventListener("resize", position);
        observer?.disconnect();
        scroll?.removeEventListener("scroll", position);
      };
    },
    [overlay],
  );
  function pick(index: number) {
    const el = input.current;
    if (!el || popup?.answer.kind !== "items") return;
    const item = shownCompletionItems(popup.answer.items).items[index];
    if (!item) return;
    const inserted = acceptCompletion(el.value, popup.word, item.insert, item.continues);
    closed.current = true;
    setPopup(null);
    setDraft(inserted.text);
    send(inserted.text, inserted.text);
  }
  const openToken = useRef(field.openToken);
  useLayoutEffect(() => {
    if (field.openToken === undefined || field.openToken === openToken.current) return;
    openToken.current = field.openToken;
    if (!saving && canEdit() && draft === undefined && option === null) open();
  }, [field.openToken, saving, draft, option]);
  if (!shown) return null;
  if (!field.editable) return <span className="pr-secondary">{displayValue(field)}</span>;
  const common = { "aria-disabled": !canEdit(), "data-focus": name, "aria-label": label };
  if (type === "multi") {
    const selected = Array.isArray(visible) ? visible : [];
    return (
      <div className="pr-track">
        {options.map((item) => {
          const checked = selected.includes(item.value);
          return (
            <button
              key={item.value}
              type="button"
              className="pr-step"
              role="checkbox"
              aria-checked={checked}
              data-focus={name + ":" + item.value}
              aria-disabled={!canEdit()}
              onClick={() => {
                if (canEdit())
                  send(
                    options
                      .filter((o) => (o === item ? !checked : selected.includes(o.value)))
                      .map((o) => o.value),
                  );
              }}
            >
              <b aria-hidden="true">{checked ? "✓" : ""}</b>
              {item.label}
            </button>
          );
        })}
      </div>
    );
  }
  if (type === "toggle")
    return (
      <button
        type="button"
        {...common}
        role="switch"
        aria-checked={!!visible}
        className="pr-switch"
        onClick={open}
      >
        <i />
        {displayValue(field, visible)}
      </button>
    );
  const element = editing ? (
    <>
      <input
        data-1p-ignore=""
        ref={input}
        onFocus={() => controller.update({ mode: "INSERT", field: "text", editingSetting: name })}
        name={name}
        className="pr-field"
        value={draft}
        readOnly={saving}
        aria-label={label}
        data-focus={name}
        aria-invalid={error}
        inputMode={type === "number" ? "numeric" : "text"}
        autoComplete={field.completion ? "off" : undefined}
        spellCheck={field.completion ? false : undefined}
        onChange={(e) => {
          saves?.discardDraft(name);
          closed.current = false;
          setDraft(e.target.value);
          setError(false);
          completionRefresh.current?.();
        }}
        onSelect={field.completion ? () => completionRefresh.current?.() : undefined}
        onCompositionStart={
          field.completion
            ? () => {
                composing.current = true;
                setPopup(null);
              }
            : undefined
        }
        onCompositionEnd={
          field.completion
            ? () => {
                composing.current = false;
                completionRefresh.current?.();
              }
            : undefined
        }
        onBlur={(e) => {
          if (e.currentTarget.closest("[inert]")) return;
          setPopup(null);
          if (saving) leave();
          else close(false);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing || (completion !== null && composing.current)) return;
          if (!completion) {
            const key = eventKey(e);
            if (key === "<Esc>") {
              e.preventDefault();
              close(true);
            } else if (key === "<CR>") {
              e.preventDefault();
              if (saving) return;
              const read = type === "number" ? readNumber(field, draft) : readText(field, draft);
              if (read.ok) send(read.value, draft);
              else {
                setError(true);
                controller.notify(read.message, "error");
              }
            }
            return;
          }
          const key = eventKey(e);
          if (!key) return;
          const action = controller.completionAction(key);
          if (popup && (key === "<Esc>" || action === "prompt.completion.close")) {
            e.preventDefault();
            closed.current = true;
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
            if (key === "<CR>" || key === "<Tab>") {
              e.preventDefault();
              return;
            }
          }
          if (key === "<Esc>") {
            e.preventDefault();
            close(true);
          } else if (key === "<CR>") {
            e.preventDefault();
            if (saving) return;
            const read = type === "number" ? readNumber(field, draft) : readText(field, draft);
            if (read.ok) send(read.value, draft);
            else {
              setError(true);
              controller.notify(read.message, "error");
            }
          }
        }}
      />
      {editing && completion && popup && overlay
        ? createPortal(
            <CompletionWindow
              answer={popup.answer}
              selected={popup.selected}
              keys={completionKeyHints(controller.entries())}
              place={place}
              pick={pick}
            />,
            overlay,
          )
        : null}
    </>
  ) : (
    <button
      ref={button}
      type="button"
      className="pr-field"
      {...common}
      aria-expanded={type === "choice" ? option !== null : undefined}
      onKeyDown={(event) => {
        if (type === "number" || type === "choice")
          focusKey(controller, event, "settings", local, step);
        if (event.key === "Escape") field.onCancel?.();
      }}
      onClick={open}
    >
      <span>{type === "number" ? String(visible) : displayValue(field, visible)}</span>
      {type === "number" ? null : (
        <span aria-hidden="true" className="text-muted">
          {type === "choice" ? "⌄" : "✎"}
        </span>
      )}
    </button>
  );
  if (type === "number")
    return (
      <div className="pr-inline">
        <div className="pr-num">
          <button
            type="button"
            aria-label={decrease}
            data-focus={name + ":minus"}
            aria-disabled={!canEdit() || visible === field.min}
            onClick={() => step(-1)}
          >
            −
          </button>
          {element}
          <button
            type="button"
            aria-label={increase}
            data-focus={name + ":plus"}
            aria-disabled={!canEdit() || visible === field.max}
            onClick={() => step(1)}
          >
            ＋
          </button>
        </div>
        <span>件まで</span>
      </div>
    );
  if (type !== "choice") return element;
  return (
    <div
      className="pr-select"
      onBlur={(e) => {
        if (e.currentTarget.contains(e.relatedTarget)) return;
        if (option !== null) close(false, true);
        else field.onCancel?.();
      }}
    >
      {element}
      {option !== null ? (
        <div
          className="pr-popup"
          role="menu"
          tabIndex={-1}
          aria-label={label + "の選択肢"}
          ref={menu}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing) return;
            const key = eventKey(e);
            if (key === "<Tab>" || key === "<S-Tab>") {
              e.preventDefault();
              close(false, true);
              moveFocus(
                e.currentTarget.closest<HTMLElement>("[data-settings-form]")!,
                key,
                button.current,
              );
              return;
            }
            e.preventDefault();
            if (key === "<Esc>") close(true, true);
            if (key === "<CR>" && e.target instanceof HTMLButtonElement && !e.target.disabled)
              e.target.click();
            if (key === "j" || key === "<Down>" || key === "k" || key === "<Up>") {
              const enabled = options.filter((item) => !item.disabled);
              const next =
                enabled.findIndex(
                  (item) => e.target instanceof HTMLButtonElement && item.value === e.target.value,
                ) + (key === "j" || key === "<Down>" ? 1 : -1);
              if (enabled[next]) setOption(enabled[next].value);
            }
          }}
        >
          {options.map((item) => (
            <button
              key={item.value}
              value={item.value}
              role="menuitemradio"
              type="button"
              disabled={item.disabled}
              className="disabled:opacity-60"
              aria-checked={visible === item.value}
              onClick={() => {
                close(true);
                send(item.value);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function settingsTab(id: string): Tab {
  return id.startsWith("project.") ||
    id.startsWith("workspace:") ||
    id.startsWith("settings.project")
    ? "project"
    : "global";
}

export function settingsPositionKey(url: string, entry?: string) {
  return (entry === undefined ? url : `${url}:${entry}`) + ":main:settings";
}

export function SettingsForm({ controller, section, global, project, save }: FormProps) {
  const splitId = useContext(SplitWindowContext) ?? undefined;
  const [key] = useState(() =>
    settingsPositionKey(controller.splitUrl(splitId), controller.splitEntry(splitId)),
  );
  const projectName = section?.project?.name ?? "プロジェクト";
  const agent = section?.fields.agent?.name ?? "project.register";
  const first = (tab: Tab) => (tab === "global" ? firstGlobal : agent);
  const [remembered] = useState(() =>
    controller.options.restoringPosition === false
      ? undefined
      : controller.positions.position(key)?.id,
  );
  const [tab, setTab] = useState<Tab>(() =>
    remembered ? settingsTab(remembered) : section?.startAtProject ? "project" : "global",
  );
  const viewSplit = splitId ?? controller.splitWindows.focused;
  const viewProject = section?.project?.id ?? null;
  useLayoutEffect(() => {
    controller.setSettingsView(viewSplit, { tab, projectId: viewProject });
  }, [controller, viewSplit, tab, viewProject]);
  useLayoutEffect(() => () => controller.clearSettingsView(viewSplit), [controller, viewSplit]);
  const [query, setQuery] = useState("");
  const [selectedResult, setSelectedResult] = useState<string>();
  const [overlay, setOverlay] = useState<HTMLDivElement | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const flush = useRef<(() => void) | null>(null);
  const last = useRef<Partial<Record<Tab, string>>>({});
  const { host, request, onFocus } = useFocusWindow(controller, "settings", {
    key,
    initial: first(tab),
    fallback: (id) => (id === firstGlobal ? "settings.improvement.enabled" : undefined),
    ready: tab === "global" || !section?.loading,
    flush: () => flush.current?.(),
    remember: (id) =>
      id.startsWith("tab:") || id === "search" ? (last.current[tab] ?? first(tab)) : id,
  });
  const attachHost = useCallback(
    (element: HTMLDivElement | null) => {
      host.current = element;
      setOverlay(element);
    },
    [host],
  );
  const term = query.trim().toLowerCase();
  const scopes = (
    [
      ["global", "全体", global],
      ["project", projectName, project],
    ] as const
  ).map(([id, title, groups]) => ({
    id,
    title,
    groups,
    visible: !term && id !== tab ? [] : filterGroups(groups, term, selectedResult),
  }));
  function select(next: Tab) {
    flush.current?.();
    const id = last.current[next] ?? first(next);
    if (tab === next && !query) {
      controls(host.current!)
        .find((button) => button.dataset.focus === id)
        ?.focus();
      return;
    }
    request(id);
    setTab(next);
    setQuery("");
  }
  function clear() {
    flush.current?.();
    setQuery("");
    const id = last.current[tab] ?? first(tab);
    if (query) request(id);
    else
      controls(host.current!)
        .find((el) => el.dataset.focus === id)
        ?.focus();
  }
  function local(token: string) {
    if (token === "/") {
      search.current?.focus();
      return;
    }
    if (token === "<Esc>") {
      if (query) clear();
      return;
    }
    if (token === "h" || token === "<Left>") {
      if (tab !== "global" || query) select("global");
      return;
    }
    if (token === "l" || token === "<Right>") {
      if (tab !== "project" || query) select("project");
      return;
    }
    moveFocus(host.current!, token, host.current!.ownerDocument.activeElement);
  }
  return (
    <CompletionOverlay.Provider value={overlay}>
      <div
        className="pref"
        data-settings-form={section?.project?.id ?? ""}
        ref={attachHost}
        onKeyDown={(e) => focusKey(controller, e, "settings", local)}
        onFocus={(e) => {
          const id = e.target.dataset.focus;
          if (id && !id.startsWith("tab:") && id !== "search") {
            if (query) setSelectedResult(id);
            else last.current[tab] = id;
          }
          onFocus(e);
        }}
        onBlur={() => flush.current?.()}
      >
        <div className="pr-bar">
          <div className="pr-tabs" role="tablist" aria-label="設定の対象">
            <button
              type="button"
              role="tab"
              aria-selected={!term && tab === "global"}
              data-focus="tab:global"
              data-tab-only=""
              onClick={() => select("global")}
            >
              全体
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!term && tab === "project"}
              data-focus="tab:project"
              data-tab-only=""
              onClick={() => select("project")}
            >
              <span
                className="pr-dot"
                style={{
                  backgroundColor:
                    section?.colorIndex !== undefined
                      ? projectColor(section.colorIndex)
                      : undefined,
                }}
              />
              {projectName}
            </button>
          </div>
          <label className="pr-find">
            <input
              data-1p-ignore=""
              ref={search}
              data-focus="search"
              data-tab-only=""
              aria-label="設定を検索"
              placeholder="設定を検索"
              value={query}
              onChange={(e) => {
                setSelectedResult(undefined);
                setQuery(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                const token = eventKey(e);
                if (token === "<Esc>") {
                  e.preventDefault();
                  clear();
                }
                if (token === "<CR>" || token === "<Down>") {
                  e.preventDefault();
                  controls(host.current!)
                    .find((el) => !el.hasAttribute("data-tab-only"))
                    ?.focus();
                }
              }}
            />
            {controller.leader !== "/" ? <kbd>/</kbd> : null}
          </label>
        </div>
        <div className="pr-scroll">
          {scopes.every((scope) => !scope.visible.length) ? (
            <p className="py-6 text-muted">一致する設定がありません。</p>
          ) : null}
          {scopes.map((scope) => (
            <div key={scope.id} hidden={!scope.visible.length}>
              {term && scope.visible.length ? <h2 className="pr-subhead">{scope.title}</h2> : null}
              {scope.groups.map((group) => {
                const visible = scope.visible.find((item) => item.heading === group.heading);
                return (
                  <div
                    key={group.heading}
                    className={visible ? "pr-part" : undefined}
                    hidden={!visible}
                  >
                    {visible ? (
                      <div className="pr-info">
                        <h3>{group.heading}</h3>
                        <p>{group.description}</p>
                      </div>
                    ) : null}
                    <div className="pr-rows">
                      {group.rows.map((row) => {
                        const shown = visible?.rows.includes(row) ?? false;
                        return (
                          <div
                            hidden={!shown}
                            className={shown ? "pr-row" : undefined}
                            key={row.field?.name ?? row.label}
                          >
                            {shown ? <span>{row.label}</span> : null}
                            {"  "}
                            <div className="pr-val">
                              {row.field ? (
                                <Setting
                                  key={row.field.editScope}
                                  shown={shown}
                                  schedule={section?.schedule}
                                  saves={section?.saves}
                                  field={row.field}
                                  save={save}
                                  controller={controller}
                                  flush={flush}
                                  local={local}
                                />
                              ) : null}
                              {shown ? row.content : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </CompletionOverlay.Provider>
  );
}
