import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { BufferController } from "../../buffer/controller";

const focusableSelector =
  'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(focusableSelector));
}

export function moveFocusBetweenColumns(
  event: ReactKeyboardEvent<HTMLElement>,
  options: {
    controller: BufferController;
    conversation: HTMLElement | null;
    settings: HTMLElement | null;
  },
): boolean {
  if (event.key !== "Tab" || event.shiftKey) return false;
  const { controller, conversation, settings } = options;
  if (!conversation || !settings) return false;
  const target = event.target as HTMLElement | null;
  if (!target) return false;
  const body = conversation.querySelector<HTMLElement>(".cm-content");
  if (body && (target === body || body.contains(target))) {
    const state = controller.snapshot();
    if (state.active === "schedule-conversation" && state.mode === "NORMAL") {
      const first = focusables(settings)[0];
      if (first) {
        event.preventDefault();
        first.focus();
        return true;
      }
    }
    return false;
  }
  if (settings.contains(target)) {
    const list = focusables(settings);
    if (list.length > 0 && target === list[list.length - 1] && body) {
      event.preventDefault();
      body.focus();
      return true;
    }
  }
  return false;
}
