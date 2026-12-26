import { useContext, useLayoutEffect, useRef, type FocusEvent, type KeyboardEvent } from "react";
import { SplitWindowContext } from "./controller";
import type { BufferController, WindowHandle } from "./controller";
import { parseKeys } from "./keymap/notation";

const alwaysLocal = ["<CR>", "<Esc>", "<Tab>", "<S-Tab>"];
const navigation = ["h", "j", "k", "l", "<Left>", "<Down>", "<Up>", "<Right>", "/"];

export function focusBindingAvailable(keys: string, leader: string) {
  const first = parseKeys(keys)?.[0];
  return (
    !!first && !alwaysLocal.includes(first) && (first === leader || !navigation.includes(first))
  );
}

export function focusKey(
  controller: BufferController,
  event: KeyboardEvent,
  view: "tree" | "settings",
  local: (key: string) => void,
  step?: (delta: number) => void,
) {
  if (
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.target instanceof HTMLInputElement
  )
    return;
  const key = controller.bindingKey(event.nativeEvent);
  if (!key) return;
  if (view === "tree" && (key === "<C-v>" || key === "<C-x>")) {
    const conversation =
      event.target instanceof HTMLElement
        ? event.target.closest<HTMLElement>("[data-conversation-id]")?.dataset.conversationId
        : undefined;
    if (!conversation) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat)
      void controller.openExistingInNewSplit(
        key === "<C-v>" ? "horizontal" : "vertical",
        `/conversations/${encodeURIComponent(conversation)}`,
      );
    return;
  }
  const { prefix } = controller.snapshot();
  const consume = () => {
    event.preventDefault();
    event.stopPropagation();
  };
  if (
    !prefix &&
    (alwaysLocal.includes(key) || (navigation.includes(key) && key !== controller.leader))
  ) {
    consume();
    if (key === "<CR>" && event.target instanceof HTMLButtonElement) event.target.click();
    else local(key);
    return;
  }
  const full = prefix + key;
  const target = event.target;
  const matches = controller.matchInputKeys("normal", view, full).matches.filter(({ to }) => {
    if (!to || !("action" in to)) return false;
    const name = to.action;
    if (name === "item.delete")
      return (
        view === "tree" && target instanceof HTMLElement && target.hasAttribute("data-removable")
      );
    if (name.startsWith("field.")) return !!step;
    return ![
      "open",
      "prompt.open",
      "item.edit",
      "item.undo",
      "mark.prev",
      "mark.next",
      "terminal.normal",
    ].includes(name);
  });
  const start = !prefix && (key === controller.leader || key === "<C-w>");
  if (!prefix && !start && !matches.length) return;
  consume();
  if (prefix && key === "<Esc>") {
    controller.update({ prefix: "" });
    return;
  }
  const exact = controller.preferredBinding(matches, full)?.to;
  if (start || (!exact && matches.length)) {
    controller.waitForKey(view, full, matches);
    return;
  }
  controller.update({ prefix: "" });
  if (exact && "action" in exact) {
    if (exact.action === "field.increment") step?.(1);
    else if (exact.action === "field.decrement") step?.(-1);
    else void controller.run(exact.action);
  }
}

export function controls(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>("[data-focus]:enabled"));
}

export function moveFocus(root: HTMLElement, key: string, from: EventTarget | null) {
  const tab = key === "<Tab>" || key === "<S-Tab>";
  const backwards = key === "k" || key === "<Up>" || key === "<S-Tab>";
  const list = controls(root);
  const start = list.indexOf(from as HTMLElement);
  const step = backwards ? -1 : 1;
  for (let i = start + step; list[i]; i += step) {
    if (tab || !list[i].hasAttribute("data-tab-only")) {
      list[i].focus();
      return;
    }
  }
}

export function useFocusWindow(
  controller: BufferController,
  view: "tree" | "settings",
  options: {
    initial: string;
    key: string;
    ready: boolean;
    fallback?: (id: string) => string | undefined;
    flush?: () => void;
    remember?: (id: string) => string;
  },
) {
  const side = view === "tree" ? "tree" : "main";
  const splitId = useContext(SplitWindowContext) ?? undefined;
  const host = useRef<HTMLDivElement>(null);
  const current = useRef(options.initial);
  const pending = useRef<{ id: string; waitForData: boolean } | null>(null);
  const config = useRef(options);
  const handle = useRef<WindowHandle | null>(null);
  const registering = useRef(false);
  const position = () => ({
    id: config.current.remember?.(current.current) ?? current.current,
    line: 0,
    column: 0,
    topLine: 0,
  });
  const scope = () => host.current?.closest<HTMLElement>("[data-tree-panel]") ?? host.current;
  const target = (id: string) => {
    const root = scope();
    if (!root) return;
    const list = controls(root);
    const byId = (key?: string) => list.find((el) => el.dataset.focus === key);
    return (
      byId(id) ?? byId(config.current.fallback?.(id)) ?? byId(config.current.initial) ?? list[0]
    );
  };
  const request = (id: string) => {
    pending.current = { id, waitForData: view !== "tree" };
  };
  useLayoutEffect(() => {
    config.current = options;
  });
  useLayoutEffect(() => {
    const root = scope()!;
    const workspace = root.querySelector<HTMLElement>("[data-workspace-toggle]");
    const workspaceFocused = () => recordFocus(workspace!);
    workspace?.addEventListener("focus", workspaceFocused);
    const win: WindowHandle = {
      name: view === "tree" ? "mantra" : "設定",
      view,
      posKey: options.key,
      url: controller.splitUrl(splitId),
      entry: controller.splitEntry(splitId),
      directFocus: true,
      restorePosition: view === "tree" || controller.options.restoringPosition !== false,
      lines: () => [],
      position,
      ready: () => config.current.ready,
      focusControl: (id) => {
        const control = controls(root).find((el) => el.dataset.focus === id);
        control?.focus();
        return !!control;
      },
      contains: (t) => t instanceof Node && root.contains(t),
      focus: () => {
        if (!config.current.ready && pending.current?.waitForData) return;
        if (!root.contains(root.ownerDocument.activeElement)) target(current.current)?.focus();
      },
      place: ({ id }, placement) => {
        if (!id) return;
        current.current = id;
        if (!config.current.ready) {
          pending.current = { id, waitForData: true };
          return;
        }
        const button = target(id);
        if (button) current.current = button.dataset.focus!;
        if (!placement?.preserveFocus && root.contains(root.ownerDocument.activeElement))
          button?.focus();
      },
      scrollCursor: () => target(current.current)?.scrollIntoView?.({ block: "nearest" }),
      flush: () => config.current.flush?.(),
    };
    handle.current = win;
    registering.current = true;
    const stop = controller.registerWindow(side, win, undefined, splitId);
    registering.current = false;
    return () => {
      workspace?.removeEventListener("focus", workspaceFocused);
      win.flush?.();
      stop();
      handle.current = null;
    };
  }, [controller, options.key, side, view]);
  useLayoutEffect(() => {
    const root = host.current;
    const win = handle.current;
    if (!root || !win || (!options.ready && pending.current?.waitForData !== false)) return;
    const state = controller.snapshot();
    const id = pending.current?.id ?? current.current;
    const wanted = target(id);
    if (pending.current && wanted) current.current = wanted.dataset.focus!;
    const active = root.ownerDocument.activeElement;
    if (
      wanted &&
      state.active === side &&
      (splitId === undefined || state.splitId === splitId) &&
      !state.modal &&
      !state.imageModal &&
      !state.confirmation &&
      !state.workspaceMenu &&
      !state.workspaceMode &&
      !state.commandFocused &&
      (pending.current || active === root.ownerDocument.body)
    ) {
      wanted.focus();
    }
    pending.current = null;
    controller.windowChanged(side, win, splitId);
  });
  function recordFocus(element: HTMLElement) {
    const id = element.dataset.focus;
    if (!id) return;
    if (registering.current && !config.current.ready && pending.current) return;
    pending.current = null;
    const mode = element instanceof HTMLInputElement ? "INSERT" : "NORMAL";
    const changed = current.current !== id;
    current.current = id;
    controller.rememberActive(side, splitId);
    controller.positions.setPosition(config.current.key, position());
    if (splitId === undefined || controller.snapshot().splitId === splitId)
      controller.update({
        active: side,
        mode,
        commandFocused: false,
        ...(changed ? { prefix: "", number: "" } : {}),
      });
    element.scrollIntoView?.({ block: "nearest" });
  }
  return { host, request, onFocus: (event: FocusEvent<HTMLElement>) => recordFocus(event.target) };
}
