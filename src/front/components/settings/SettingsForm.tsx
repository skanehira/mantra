import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { BufferController } from "../../buffer/controller";
import { controls, focusKey, moveFocus, useFocusWindow } from "../../buffer/focus-keys";
import { eventKey } from "../../buffer/keymap/notation";
import type { FieldDef, FieldValue, SaveField } from "../../buffer/line";
import { displayValue, readNumber, readText, stepField } from "../../items/field-value";
import { projectColor } from "../../lib/project-color";
import type { ProjectSection } from "./project-section";
import "./settings.css";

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
const firstGlobal = "settings.harness";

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
  const pending = useRef<(() => void) | null>(null);
  const mounted = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const restore = useRef(false);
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
      setDraft(String(visible));
    }
  };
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
    <input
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
      onChange={(e) => {
        saves?.discardDraft(name);
        setDraft(e.target.value);
        setError(false);
      }}
      onBlur={(e) => {
        if (e.currentTarget.closest("[inert]")) return;
        if (saving) leave();
        else close(false);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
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
      }}
    />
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
  const [key] = useState(() =>
    settingsPositionKey(controller.options.url ?? "/settings", controller.options.entry),
  );
  const projectName = section?.project?.name ?? "プロジェクト";
  const agent = section?.fields.agent?.name ?? "settings.project.register";
  const first = (tab: Tab) => (tab === "global" ? firstGlobal : agent);
  const [remembered] = useState(() =>
    controller.options.restoringPosition === false
      ? undefined
      : controller.positions.position(key)?.id,
  );
  const [tab, setTab] = useState<Tab>(() =>
    remembered ? settingsTab(remembered) : section?.startAtProject ? "project" : "global",
  );
  const [query, setQuery] = useState("");
  const [selectedResult, setSelectedResult] = useState<string>();
  const search = useRef<HTMLInputElement>(null);
  const flush = useRef<(() => void) | null>(null);
  const last = useRef<Partial<Record<Tab, string>>>({});
  const { host, request, onFocus } = useFocusWindow(controller, "settings", {
    key,
    initial: first(tab),
    ready: tab === "global" || !section?.loading,
    flush: () => flush.current?.(),
    remember: (id) =>
      id.startsWith("tab:") || id === "search" ? (last.current[tab] ?? first(tab)) : id,
  });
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
    <div
      className="pref"
      data-settings-form={section?.project?.id ?? ""}
      ref={host}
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
                  section?.projectIndex !== undefined && section.projectIndex >= 0
                    ? projectColor(section.projectIndex)
                    : undefined,
              }}
            />
            {projectName}
          </button>
        </div>
        <label className="pr-find">
          <input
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
  );
}
