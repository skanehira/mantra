import { expect, test, type Locator, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { databasePath } from "./database-path";
import { capture } from "./evidence";
import { conversationFrame } from "./start-conversation";

test.use({ viewport: { width: 1440, height: 900 } });

const width = async (locator: Locator) => (await locator.boundingBox())!.width;

test("右のウィンドウの境目をドラッグして広げると、開き直しても再読み込みしても窓の幅を戻しても、変えた幅で出る", async ({
  page,
}) => {
  await page.goto("/projects/e2e-shop-api");
  const project = page.getByRole("region", { name: "shop-api", exact: true });
  await expect(project.getByRole("listbox")).toBeFocused();
  await page.keyboard.press(" ");
  await page.keyboard.press("k");
  const right = page.getByRole("region", { name: "worktree", exact: true });
  await expect(right).toBeVisible();
  const pane = right.locator("..");
  const row = pane.locator("..");
  const tree = page.getByRole("region", { name: "mantra", exact: true }).locator("..");
  const limit = async () => (await width(row)) - (await width(tree)) - 30 * 16;
  expect(await width(pane)).toBe(23 * 16);
  await capture(page, "右のウィンドウを既定の幅で開いた状態");

  const edge = page.getByRole("separator", { name: "右のウィンドウの幅" });
  await edge.hover();
  await expect(edge).toHaveCSS("cursor", "col-resize");
  const box = (await edge.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 100, y, { steps: 4 });
  await expect.poll(() => width(pane)).toBe(23 * 16 + 100);
  await page.mouse.move(box.x - 900, y, { steps: 8 });
  const widest = await limit();
  await expect.poll(() => width(pane)).toBe(widest);
  await capture(page, "境目を左へドラッグして主のウィンドウに30remを残す所まで広げた状態");
  await page.mouse.up();

  await page.keyboard.press("q");
  await expect(right).toHaveCount(0);
  await page.keyboard.press(" ");
  await page.keyboard.press("k");
  await expect(right).toBeVisible();
  expect(await width(pane)).toBe(widest);

  await page.reload();
  await expect(right).toBeVisible();
  await expect.poll(() => width(pane)).toBe(widest);

  await page.setViewportSize({ width: 1000, height: 900 });
  const narrow = await limit();
  expect(narrow).toBeLessThan(widest);
  await expect.poll(() => width(pane)).toBe(narrow);
  await capture(page, "ブラウザの窓を狭めて右のウィンドウが縮んだ状態");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => width(pane)).toBe(widest);
});

test.describe("末尾の近くまで読んだ右のウィンドウ", () => {
  test.use({ viewport: { width: 1440, height: 210 } });

  test("境目をドラッグして広げると、先頭に見えていた行が同じ位置に残る", async ({ page }) => {
    const db = new Database(databasePath(process.env.MANTRA_E2E_HOME!), { fileMustExist: true });
    const insert = db.prepare(
      "INSERT INTO timeline_reports (conversation_id, through_seq, created_at, text) VALUES ('00000000000000000000000101', ?, ?, ?)",
    );
    for (const index of [1, 2, 3, 4])
      insert.run(-index, Date.now() - index * 60_000, `- 報告 ${index}`);
    try {
      await readNearEndAndWiden(page);
    } finally {
      db.prepare(
        "DELETE FROM timeline_reports WHERE conversation_id = '00000000000000000000000101' AND through_seq < 0",
      ).run();
      db.close();
    }
  });
});

async function readNearEndAndWiden(page: Page) {
  await page.goto("/conversations/00000000000000000000000101");
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(conversationFrame(page).getByRole("textbox")).toBeFocused();
  await page.keyboard.press(" ");
  await page.keyboard.press("t");
  const timeline = page.getByRole("region", { name: "タイムライン", exact: true });
  await expect(timeline.getByRole("listbox")).toBeFocused();
  const pane = timeline.locator("..");
  const topLine = () =>
    timeline.evaluate((element) => {
      const top = element.querySelector('[role="listbox"]')!.getBoundingClientRect().top;
      const lines = [...element.querySelectorAll('[role="option"]')];
      const index = lines.findIndex((line) => line.getBoundingClientRect().bottom > top + 1);
      return { index, offset: Math.round(top - lines[index]!.getBoundingClientRect().top) };
    });
  const edge = page.getByRole("separator", { name: "右のウィンドウの幅" });
  const drag = async (dx: number) => {
    const box = (await edge.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 8 });
    await page.mouse.up();
  };
  await drag(112);
  await expect.poll(() => width(pane)).toBe(16 * 16);
  await page.keyboard.press("G");
  await expect(timeline.locator('[role="option"]').last()).toBeInViewport();
  const before = await topLine();

  await drag(-464);

  await expect.poll(() => width(pane)).toBe(45 * 16);
  await expect.poll(topLine).toEqual(before);
}
