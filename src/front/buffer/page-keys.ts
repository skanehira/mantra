import {
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import {
  SplitWindowContext,
  type BufferController,
  type ItemKeyTarget,
  type WindowHandle,
} from "./controller";
import type { KeymapEntry } from "./keymap/registry";

const browserKeys = ["<Tab>", "<S-Tab>", "<Up>", "<Down>", "<Left>", "<Right>", "<Esc>"];
const itemKeyTarget: ItemKeyTarget = {
  visual: () => false,
  exitVisual() {},
  escape() {},
  builtin: () => false,
  openField: () => false,
  editField: () => false,
  stepField: () => false,
  search: () => false,
  endSearch() {},
};

export type PageConfirmation = {
  active: boolean;
  answer: (key: "y" | "n" | "escape") => void;
  escape?: boolean;
  container?: () => HTMLElement | null;
};

export type PageKeysOptions = {
  controller: BufferController;
  view: string;
  title: string;
  url?: string;
  elementRef?: RefObject<HTMLElement | null>;
  confirmation?: PageConfirmation;
  local?: (event: ReactKeyboardEvent<HTMLElement>, key: string) => boolean;
};

export type PageKeysRootProps = {
  ref: (element: HTMLDivElement | null) => void | (() => void);
  tabIndex: -1;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  onPointerDownCapture: () => void;
  onFocus: () => void;
};

function discardWaiting(controller: BufferController): void {
  const live = controller.snapshot();
  if (live.prefix || live.number || live.prefixChoices.length)
    controller.update({ prefix: "", number: "", prefixChoices: [] });
}

function clearWaiting(controller: BufferController): void {
  controller.update({ prefix: "", prefixChoices: [], number: "" });
}

function isPageAction(entry: KeymapEntry): boolean {
  if (!entry.to || !("action" in entry.to)) return false;
  const name = entry.to.action;
  return name !== "prompt.open" && !name.startsWith("field.");
}

function pageMatches(controller: BufferController, view: string, keys: string): KeymapEntry[] {
  return controller.matchInputKeys("normal", view, keys).matches.filter(isPageAction);
}

function runPageAction(controller: BufferController, action: string, view: string): void {
  void controller.run(action, { ...controller.context("main"), view });
}

function isFieldTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const element = target.closest<HTMLElement>("input, textarea, select, [contenteditable]");
  if (!element) return false;
  return element.getAttribute("contenteditable") !== "false";
}

function activatesWithEnter(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.closest("button, a[href], [role='button'], [role='link'], [role='tab'], summary") !==
    null
  );
}

function consume(event: ReactKeyboardEvent<HTMLElement>): void {
  event.preventDefault();
  event.stopPropagation();
}

export function usePageKeys(options: PageKeysOptions): { rootProps: PageKeysRootProps } {
  const { controller, view, title, url } = options;
  const splitId = useContext(SplitWindowContext) ?? undefined;
  const config = useRef(options);
  useLayoutEffect(() => {
    config.current = options;
  });
  const host = useRef<HTMLDivElement | null>(null);
  const wasConfirming = useRef(false);
  const confirming = options.confirmation?.active ?? false;
  useLayoutEffect(() => {
    if (confirming) discardWaiting(controller);
    else if (wasConfirming.current) {
      const element = host.current;
      if (element && !element.contains(element.ownerDocument.activeElement)) element.focus();
    }
    wasConfirming.current = confirming;
  }, [controller, confirming]);
  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      host.current = element;
      const current = config.current;
      if (current.elementRef) current.elementRef.current = element;
      const document = element.ownerDocument;
      const unattended = () =>
        (splitId === undefined || controller.snapshot().splitId === splitId) &&
        controller.snapshot().active === "main" &&
        (document.activeElement === document.body || document.activeElement === element);
      const handle: WindowHandle = {
        name: title,
        view,
        temporary: true,
        posKey: view,
        url: controller.splitUrl(splitId) ?? url ?? `/${view}`,
        opening: controller.splitOpening(splitId),
        contains: (target) =>
          target instanceof Node &&
          element.contains(target) &&
          !(target instanceof Element && target.closest("[data-schedule-conversation]") !== null),
        focus: () => {
          if (!element.contains(document.activeElement)) element.focus();
        },
        lines: () => [],
        position: () => ({ line: 0, column: 0, topLine: 0 }),
        place() {},
        scrollCursor() {},
      };
      const unregister = controller.registerWindow("main", handle, undefined, splitId);
      if (unattended()) element.focus();
      return () => {
        if (current.elementRef && current.elementRef.current === element)
          current.elementRef.current = null;
        host.current = null;
        unregister();
      };
    },
    [controller, splitId, view, title, url],
  );
  const onPointerDownCapture = useCallback(() => {
    discardWaiting(controller);
  }, [controller]);
  const onFocus = useCallback(
    (event?: { target: EventTarget | null }) => {
      const target = event?.target ?? null;
      if (target instanceof Element && target.closest("[data-schedule-conversation]") !== null)
        return;
      if (controller.scheduleConversationFocused()) controller.leaveScheduleConversation();
      const snapshot = controller.snapshot();
      const id = splitId ?? snapshot.splitId;
      if (snapshot.splitId !== id || snapshot.active !== "main") controller.focusWindow(id, "main");
    },
    [controller, splitId],
  );
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (
      controller.scheduleConversationFocused() ||
      (event.target instanceof Element &&
        event.target.closest("[data-schedule-conversation]") !== null)
    )
      return;
    const current = config.current;
    const active = current.controller;
    if (active.snapshot().resize !== null) {
      active.receiveItemKey(event.nativeEvent, "main", current.view, itemKeyTarget);
      return;
    }
    const target = event.target;
    if (isFieldTarget(target)) return;
    const token = active.bindingKey(event.nativeEvent);
    if (!token) return;
    const confirmation = current.confirmation;
    if (confirmation?.active) {
      const box = confirmation.container?.() ?? null;
      if (token === "y") {
        consume(event);
        confirmation.answer("y");
        return;
      }
      if (token === "n") {
        consume(event);
        confirmation.answer("n");
        return;
      }
      if (confirmation.escape && token === "<Esc>") {
        consume(event);
        confirmation.answer("escape");
        return;
      }
      if (token === "<Tab>" || token === "<S-Tab>") {
        consume(event);
        const buttons = box ? [...box.querySelectorAll<HTMLElement>("button:not([disabled])")] : [];
        if (buttons.length) {
          const focused = target instanceof Element ? target.closest<HTMLElement>("button") : null;
          const index = focused ? buttons.indexOf(focused) : -1;
          const delta = token === "<S-Tab>" ? -1 : 1;
          const next =
            index < 0
              ? delta > 0
                ? 0
                : buttons.length - 1
              : (index + delta + buttons.length) % buttons.length;
          buttons[next]?.focus();
        }
        return;
      }
      if (token === "<CR>") {
        const button =
          target instanceof Element ? target.closest<HTMLButtonElement>("button") : null;
        consume(event);
        if (button && box?.contains(button) && !button.disabled) button.click();
        return;
      }
      consume(event);
      return;
    }
    const prefix = active.snapshot().prefix;
    if (prefix) {
      if (token === "<Esc>") {
        consume(event);
        clearWaiting(active);
        return;
      }
      const full = `${prefix}${token}`;
      const matches = pageMatches(active, current.view, full);
      const exact = active.preferredBinding(matches, full);
      if (exact?.to && "action" in exact.to) {
        consume(event);
        clearWaiting(active);
        runPageAction(active, exact.to.action, current.view);
        return;
      }
      if (matches.length > 0) {
        consume(event);
        active.waitForKey(current.view, full, matches);
        return;
      }
      consume(event);
      clearWaiting(active);
      return;
    }
    if (token === "<CR>") {
      if (activatesWithEnter(target)) return;
      if (current.local?.(event, token)) consume(event);
      return;
    }
    if (browserKeys.includes(token)) {
      if (current.local?.(event, token)) consume(event);
      return;
    }
    if (current.local?.(event, token)) {
      consume(event);
      return;
    }
    if (token === active.leader || token === "<C-w>") {
      consume(event);
      const matches = pageMatches(active, current.view, token);
      active.waitForKey(current.view, token, matches);
      return;
    }
    const matches = pageMatches(active, current.view, token);
    const exact = active.preferredBinding(matches, token);
    if (exact?.to && "action" in exact.to) {
      consume(event);
      if (active.snapshot().number) active.update({ number: "" });
      runPageAction(active, exact.to.action, current.view);
      return;
    }
    if (matches.length > 0) {
      consume(event);
      active.waitForKey(current.view, token, matches);
      return;
    }
  };
  return {
    rootProps: {
      ref: attach,
      tabIndex: -1,
      onKeyDown,
      onPointerDownCapture,
      onFocus,
    },
  };
}
