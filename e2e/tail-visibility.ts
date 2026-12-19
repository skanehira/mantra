import { expect, type Locator } from "@playwright/test";

export type TailState = { text: string; last: boolean };

export async function tailState(region: Locator): Promise<TailState | null> {
  return region.locator("[data-html-buffer]").evaluate((element) => {
    const view = (
      element as HTMLElement & {
        __htmlView?: {
          state: {
            doc: { lines: number; lineAt(pos: number): { text: string; number: number } };
            selection: { main: { head: number } };
          };
        };
      }
    ).__htmlView;
    if (!view) return null;
    const line = view.state.doc.lineAt(view.state.selection.main.head);
    return { text: line.text, last: line.number === view.state.doc.lines };
  });
}

export async function expectTailShown(
  region: Locator,
  working: Locator,
  expected?: string,
): Promise<void> {
  await expect
    .poll(async () => {
      const state = await tailState(region);
      if (!state || !state.last) return false;
      if (expected !== undefined && state.text !== expected) return false;
      const scrollBox = await region.locator(".html-buffer-scroll").boundingBox();
      const workingBox = await working.boundingBox();
      const cursorBox = await region.locator('[data-cursor-line="true"]').last().boundingBox();
      if (!scrollBox || !workingBox || !cursorBox) return false;
      const within = (box: { y: number; height: number }) =>
        box.y >= scrollBox.y - 1 && box.y + box.height <= scrollBox.y + scrollBox.height + 1;
      return (
        within(cursorBox) &&
        within(workingBox) &&
        cursorBox.y + cursorBox.height <= workingBox.y + 2
      );
    })
    .toBe(true);
}
