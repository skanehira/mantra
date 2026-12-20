import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { capture } from "./evidence";
import { databasePath } from "./database-path";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });
const projectId = "tree-truncation-e2e-project";
const longId = "00000000000000000000000120";
const shortId = "00000000000000000000000121";
const longTitle = "Webhook の二重受信で注文が 2 回確定する不具合の調査と決済履歴の確認手順の見直し";
const conversations = [
  [longId, longTitle],
  [shortId, "短い題名"],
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

test("（US-002）左のツリーの要対応の長い題名を 1 行に省略し、フォーカスかマウスに合わせて全文のカードを右隣に出す", async ({
  page,
}) => {
  await page.goto("/");
  const tree = page.getByRole("region", { name: "mantra", exact: true });
  const urgentLong = tree.locator('button[data-focus^="urgent:"]').filter({ hasText: longTitle });
  const urgentShort = tree.locator('button[data-focus^="urgent:"]').filter({ hasText: "短い題名" });
  await expect(urgentLong).toHaveCount(1);
  await expect(urgentShort).toHaveCount(1);
  const title = urgentLong.getByText(longTitle, { exact: true });
  expect(
    await title.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        lines: Math.round(el.clientHeight / parseFloat(style.lineHeight)),
        clipped: el.scrollWidth > el.clientWidth,
        ellipsis: style.textOverflow,
        nowrap: style.whiteSpace,
        clamp: style.webkitLineClamp,
      };
    }),
  ).toEqual({
    lines: 1,
    clipped: true,
    ellipsis: "ellipsis",
    nowrap: "nowrap",
    clamp: "none",
  });
  const titleBox = (await title.boundingBox())!;
  for (const detail of [
    urgentLong.getByText("tt", { exact: true }),
    urgentLong.getByText(/前$/).last(),
  ]) {
    await expect(detail).toBeVisible();
    expect((await detail.boundingBox())!.y).toBeGreaterThanOrEqual(
      titleBox.y + titleBox.height - 1,
    );
  }
  await capture(page, "要対応の長い題名を 1 行に省略した状態");

  await page.mouse.move(900, 450);
  await page.keyboard.press("Control+w");
  await page.keyboard.press("h");
  for (
    let moves = 0;
    moves < 100 && !(await urgentLong.evaluate((el) => el.matches(":focus")));
    moves++
  )
    await page.keyboard.press("j");
  await expect(urgentLong).toBeFocused();
  const full = page.getByRole("tooltip");
  await expect(full).toBeVisible();
  await expect(full).toHaveText(longTitle);
  const treeBox = (await tree.boundingBox())!;
  const rowBox = (await urgentLong.boundingBox())!;
  const cardBox = (await full.boundingBox())!;
  expect(Math.abs(cardBox.x - (treeBox.x + treeBox.width + 12))).toBeLessThanOrEqual(1);
  expect(
    Math.abs(cardBox.y + cardBox.height / 2 - (rowBox.y + rowBox.height / 2)),
  ).toBeLessThanOrEqual(1);
  expect(cardBox.width).toBeLessThanOrEqual(18 * 16 + 1);
  expect(
    await full.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        background: style.backgroundColor,
        border: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`,
        radius: style.borderTopLeftRadius,
        shadowed: style.boxShadow !== "none",
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        fontWeight: style.fontWeight,
        color: style.color,
        padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft],
        overflowWrap: style.overflowWrap,
        pointerEvents: style.pointerEvents,
      };
    }),
  ).toEqual({
    background: "rgb(255, 255, 255)",
    border: "1px solid rgb(225, 228, 234)",
    radius: "8px",
    shadowed: true,
    fontSize: "13px",
    lineHeight: "19px",
    fontWeight: "500",
    color: "rgb(26, 29, 36)",
    padding: ["8px", "12px", "8px", "12px"],
    overflowWrap: "anywhere",
    pointerEvents: "none",
  });
  const textLayout = await full.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el.firstElementChild!);
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const left = box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
    const right = box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
    const rects = [...range.getClientRects()];
    return {
      lines: rects.length,
      fits: rects.every((rect) => rect.left >= left - 0.5 && rect.right <= right + 0.5),
    };
  });
  expect({ wrapped: textLayout.lines > 1, fits: textLayout.fits }).toEqual({
    wrapped: true,
    fits: true,
  });
  const arrow = full.locator("[data-tree-tip-arrow]");
  await expect(arrow).toHaveCount(1);
  const arrowBox = (await arrow.boundingBox())!;
  expect(Math.round(arrowBox.width)).toBe(9);
  expect(Math.round(arrowBox.height)).toBe(14);
  expect(
    Math.abs(arrowBox.y + arrowBox.height / 2 - (rowBox.y + rowBox.height / 2)),
  ).toBeLessThanOrEqual(1);
  expect(arrowBox.x).toBeLessThan(cardBox.x);
  expect(arrowBox.x + arrowBox.width).toBeLessThanOrEqual(cardBox.x + 2);
  const onTop = await full.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const previous = el.style.pointerEvents;
    el.style.pointerEvents = "auto";
    try {
      const top = document.elementFromPoint(box.x + box.width - 4, box.y + box.height / 2);
      return el.contains(top);
    } finally {
      el.style.pointerEvents = previous;
    }
  });
  expect(onTop).toBe(true);
  await capture(page, "要対応の長い題名にフォーカスして右隣に白いカードで全文を出す");

  await page.keyboard.press("k");
  await expect(urgentShort).toBeFocused();
  await expect(full).toBeHidden();
  await page.keyboard.press("j");
  await expect(urgentLong).toBeFocused();
  await expect(full).toBeVisible();

  await tree.getByRole("button", { name: "tt を開閉" }).click();
  await page.mouse.move(900, 450);
  const projectLong = tree.locator('button[data-focus^="project:"]').filter({ hasText: longTitle });
  const projectShort = tree
    .locator('button[data-focus^="project:"]')
    .filter({ hasText: "短い題名" });
  await expect(projectLong).toHaveCount(1);
  await expect(projectShort).toHaveCount(1);
  for (
    let moves = 0;
    moves < 100 && !(await projectLong.evaluate((el) => el.matches(":focus")));
    moves++
  )
    await page.keyboard.press("j");
  await expect(projectLong).toBeFocused();
  await expect(full).toBeVisible();
  await expect(full).toHaveText(longTitle);
  const projectRowBox = (await projectLong.boundingBox())!;
  const projectCardBox = (await full.boundingBox())!;
  expect(Math.abs(projectCardBox.x - (treeBox.x + treeBox.width + 12))).toBeLessThanOrEqual(1);
  expect(
    Math.abs(
      projectCardBox.y + projectCardBox.height / 2 - (projectRowBox.y + projectRowBox.height / 2),
    ),
  ).toBeLessThanOrEqual(1);
  const projectArrowBox = (await arrow.boundingBox())!;
  expect(
    Math.abs(
      projectArrowBox.y + projectArrowBox.height / 2 - (projectRowBox.y + projectRowBox.height / 2),
    ),
  ).toBeLessThanOrEqual(1);
  await capture(page, "プロジェクトの下の同じ題名にフォーカスしても同じカードが出る");

  await page.keyboard.press("j");
  await expect(projectShort).toBeFocused();
  await expect(full).toBeHidden();
  const hoverBox = (await projectLong.boundingBox())!;
  await page.mouse.move(hoverBox.x + hoverBox.width / 2, hoverBox.y + hoverBox.height / 2);
  await expect(full).toBeVisible();
  await expect(full).toHaveText(longTitle);
  await page.mouse.move(900, 450);
  await expect(full).toBeHidden();
  await page.keyboard.press("k");
  await expect(projectLong).toBeFocused();
  await expect(full).toBeVisible();
  await page.keyboard.press("Control+w");
  await page.keyboard.press("l");
  await expect(full).toBeHidden();
  await capture(page, "主のウィンドウへ移ると全文のカードが消える");
});
