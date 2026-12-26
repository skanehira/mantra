import type { Locator, Page } from "@playwright/test";

export const searchText = (field: Locator) =>
  field.evaluate((element) => {
    const clone = element.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".cm-ime-preedit, .cm-placeholder").forEach((node) => node.remove());
    return clone.textContent ?? "";
  });

export const cursorAfterPreedit = (field: Locator) =>
  field.evaluate((element) => {
    const editor = element.closest(".cm-editor");
    const preedit = editor?.querySelector(".cm-ime-preedit");
    const cursor = editor?.querySelector(".cm-cursor-primary");
    if (!preedit || !cursor) return null;
    const preeditRect = preedit.getBoundingClientRect();
    const cursorRect = cursor.getBoundingClientRect();
    return {
      after: cursorRect.left >= preeditRect.right - 1,
      gap: Math.abs(cursorRect.left - preeditRect.right) <= 2,
    };
  });

export async function replaceSearchText(page: Page, field: Locator, text: string) {
  await field.focus();
  await page.keyboard.press("ControlOrMeta+a");
  if (text) await page.keyboard.type(text);
  else await page.keyboard.press("Backspace");
}

export const cursorInField = (field: Locator) =>
  field.evaluate((element) => {
    const editor = element.closest(".cm-editor");
    const cursor = editor?.querySelector(".cm-cursor-primary");
    const scroller = editor?.querySelector(".cm-scroller");
    if (!editor || !cursor || !scroller) return null;
    const cursorRect = cursor.getBoundingClientRect();
    const editorRect = editor.getBoundingClientRect();
    return {
      inside: cursorRect.left >= editorRect.left && cursorRect.right <= editorRect.right,
      scrolled: scroller.scrollLeft > 0,
    };
  });
