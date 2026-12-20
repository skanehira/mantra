import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { capture } from "./evidence";
import { databasePath } from "./database-path";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });
const projectId = "tree-truncation-e2e-project";
const longId = "00000000000000000000000120";
const longTitle = "Webhook の二重受信で注文が 2 回確定する不具合の調査と決済履歴の確認手順の見直し";
const conversations = [
  [longId, longTitle],
  ["00000000000000000000000121", "短い題名"],
] as const;
test.beforeAll(() => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  const db = new Database(databasePath(home));
  db.pragma("foreign_keys = ON");
  db.prepare(
    "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES (?, ?, ?, ?, '01J0000000000000000000000W')",
  ).run(projectId, "tt", home, "main");
  for (const [id, title] of conversations)
    db.prepare(
      "INSERT INTO conversations (id, project_id, kind, cwd, title, run_state, last_seq, last_activity_at) VALUES (?, ?, 'chat', ?, ?, 'idle', 0, ?)",
    ).run(id, projectId, home, title, Date.now());
  db.close();
});
test.afterAll(() => {
  const db = new Database(databasePath(process.env.MANTRA_E2E_HOME!));
  db.pragma("foreign_keys = ON");
  db.prepare("DELETE FROM conversations WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
  db.close();
});

test("要対応の長い題名を 2 行に省略し、フォーカスがあるときだけツリーの右隣に全文を出す", async ({
  page,
}) => {
  await page.goto("/");
  const tree = page.getByRole("region", { name: "mantra", exact: true });
  const row = tree.getByRole("button").filter({ hasText: longTitle });
  await expect(row).toHaveCount(1);
  const rowText = row.getByText(longTitle, { exact: true });
  expect(
    await rowText.evaluate((el) => ({
      lines: Math.round(el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)),
      clamped: el.scrollHeight > el.clientHeight,
      limit: getComputedStyle(el).webkitLineClamp,
    })),
  ).toEqual({ lines: 2, clamped: true, limit: "2" });
  const titleBox = (await rowText.boundingBox())!;
  for (const detail of [row.getByText("tt", { exact: true }), row.getByText(/前$/).last()]) {
    await expect(detail).toBeVisible();
    expect((await detail.boundingBox())!.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);
  }
  await capture(page, "要対応で長い題名の下に所属と経過が残る");
  await page.keyboard.press("Control+w");
  await page.keyboard.press("h");
  for (let moves = 0; moves < 100 && !(await row.evaluate((el) => el.matches(":focus"))); moves++)
    await page.keyboard.press("j");
  await expect(row).toBeFocused();
  const full = page.getByRole("tooltip");
  await expect(full).toBeVisible();
  await expect(full).toHaveText(longTitle);
  const treeBox = (await tree.boundingBox())!;
  const fullBox = (await full.boundingBox())!;
  const rowBox = (await row.boundingBox())!;
  expect(Math.abs(fullBox.x - treeBox.x - treeBox.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(fullBox.y - rowBox.y)).toBeLessThanOrEqual(1);
  expect(fullBox.x + fullBox.width).toBeLessThanOrEqual(page.viewportSize()!.width - 8);
  expect(await full.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
  const layout = await full.evaluate((el) => {
    const text = document.createRange();
    text.selectNodeContents(el);
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const right = box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
    const fits = [...text.getClientRects()].every((line) => line.right <= right);
    const previous = el.style.pointerEvents;
    el.style.pointerEvents = "auto";
    try {
      const top = document.elementFromPoint(box.x + 4, box.y + box.height / 2);
      return { fits, onTop: el.contains(top) };
    } finally {
      el.style.pointerEvents = previous;
    }
  });
  expect(layout).toEqual({ fits: true, onTop: true });
  await capture(page, "フォーカスのある会話の全文がツリーの右に出る");
  await page.keyboard.press("k");
  await expect(full).toBeHidden();
  await page.keyboard.press("j");
  await expect(full).toBeVisible();

  await page.keyboard.press("Control+w");
  await page.keyboard.press("l");
  await expect(full).toBeHidden();
  await capture(page, "主のウィンドウへ移ると全文の表示が消える");
});
