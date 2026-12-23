import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { join } from "node:path";
import { capture } from "./evidence";
import { databasePath } from "./database-path";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

const workspaceId = "00000000000000000000000047";
const workspaceName = "並び替え用";
const projects = ["ord-alpha", "ord-beta", "ord-gamma"] as const;
const projectId = "e2e-shop-api";
const defaultColumns = ["urgent", "reply", "design", "implement", "merge", "pr", "pending", "done"];

let orderSnapshot: { id: string; sortOrder: number | null }[] = [];
let columnsSnapshot: string | null = null;

function openDatabase() {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  return { db: new Database(databasePath(home), { fileMustExist: true }), home };
}

function restoreColumns(db: Database.Database) {
  if (columnsSnapshot === null) {
    db.prepare("DELETE FROM settings WHERE key = 'board_column_order'").run();
  } else {
    db.prepare(
      "INSERT INTO settings (key, value) VALUES ('board_column_order', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    ).run(columnsSnapshot);
  }
}

function restoreProjectOrder(db: Database.Database) {
  const statement = db.prepare("UPDATE projects SET sort_order = ? WHERE id = ?");
  for (const { id, sortOrder } of orderSnapshot) statement.run(sortOrder, id);
}

test.beforeAll(() => {
  const { db, home } = openDatabase();
  try {
    orderSnapshot = db
      .prepare("SELECT id, sort_order AS sortOrder FROM projects ORDER BY rowid")
      .all() as { id: string; sortOrder: number | null }[];
    const columns = db
      .prepare("SELECT value FROM settings WHERE key = 'board_column_order'")
      .get() as { value: string } | undefined;
    columnsSnapshot = columns?.value ?? null;
    db.prepare("DELETE FROM settings WHERE key = 'board_column_order'").run();
    db.prepare("INSERT INTO workspaces VALUES (?, ?, 20)").run(workspaceId, workspaceName);
    for (const [index, id] of projects.entries()) {
      db.prepare(
        "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES (?, ?, ?, 'main', ?)",
      ).run(id, id, join(home, id), workspaceId);
      db.prepare(
        "INSERT INTO conversations (id, project_id, kind, cwd, title, last_activity_at) VALUES (?, ?, 'chat', ?, ?, ?)",
      ).run(`conv-${id}`, id, join(home, id), `${id} の会話`, Date.now() - index * 1000);
    }
  } finally {
    db.close();
  }
});

test.afterAll(() => {
  const { db } = openDatabase();
  try {
    restoreProjectOrder(db);
    restoreColumns(db);
    for (const id of projects)
      db.prepare("DELETE FROM conversations WHERE id = ?").run(`conv-${id}`);
    db.prepare("DELETE FROM projects WHERE workspace_id = ?").run(workspaceId);
    db.prepare("DELETE FROM workspaces WHERE id = ?").run(workspaceId);
  } finally {
    db.close();
  }
});

function watchErrors(page: import("@playwright/test").Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  return errors;
}

const columnOrder = (page: import("@playwright/test").Page) =>
  page
    .locator("[data-column]")
    .evaluateAll((elements) => elements.map((element) => element.getAttribute("data-column")));

test("（US-002）一覧のボードでカラムの見出しをマウスでドラッグして離すと、そのカラムが離した位置に移り、別のタブで開いた一覧とプロジェクトのボードでも同じ並びになる", async ({
  page,
}) => {
  const errors = watchErrors(page);
  const { db } = openDatabase();
  try {
    await page.goto("/");
    await page.getByRole("button", { name: "仕事", exact: true }).click();
    const inbox = page.getByRole("region", { name: "一覧", exact: true });
    await expect(inbox.getByRole("listbox")).toBeVisible();
    await expect.poll(() => columnOrder(page)).toEqual(defaultColumns);
    await capture(page, "一覧のボードの初期表示");

    const design = inbox.locator('[data-column="design"] [data-column-head]');
    const reply = inbox.locator('[data-column="reply"]');
    const designBox = (await design.boundingBox())!;
    const replyBox = (await reply.boundingBox())!;
    await page.mouse.move(designBox.x + designBox.width / 2, designBox.y + designBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(replyBox.x + replyBox.width * 0.25, designBox.y + designBox.height / 2, {
      steps: 8,
    });
    await capture(page, "設計のカラムを応答の手前へドラッグしている状態");
    await page.mouse.up();
    const moved = ["urgent", "design", "reply", "implement", "merge", "pr", "pending", "done"];
    await expect.poll(() => columnOrder(page)).toEqual(moved);
    await capture(page, "設計のカラムを応答の手前へ移した一覧");

    const other = await page.context().newPage();
    const otherErrors = watchErrors(other);
    try {
      await other.goto("/");
      await other.locator("[data-tree-panel], [data-workspace-toggle]").first().waitFor();
      const otherChoice = other.getByRole("button", { name: "仕事", exact: true });
      if (await otherChoice.isVisible()) await otherChoice.click();
      await expect(other.getByRole("region", { name: "一覧", exact: true })).toBeVisible();
      await expect.poll(() => columnOrder(other)).toEqual(moved);
      await capture(other, "別のタブで開いた一覧でも同じカラムの並び");

      await other.goto(`/projects/${projectId}`);
      await expect.poll(() => columnOrder(other)).toEqual(moved);
      await capture(other, "プロジェクトのボードでも同じカラムの並び");
      expect(otherErrors).toEqual([]);
    } finally {
      await other.close();
    }
    expect(errors).toEqual([]);
  } finally {
    restoreColumns(db);
    db.close();
  }
});

test("（US-002）左のツリーでプロジェクトの名前をマウスでドラッグして離すと、そのプロジェクトが離した位置に移り、切り替えの窓と移動先の候補でも同じ並びになり、プロジェクトの色は変わらない", async ({
  page,
}) => {
  const errors = watchErrors(page);
  const { db } = openDatabase();
  try {
    await page.goto("/");
    await page.getByRole("button", { name: workspaceName, exact: true }).click();
    const tree = page.getByRole("region", { name: "mantra", exact: true });
    const menu = page
      .locator("[data-tree-panel]")
      .getByRole("button", { name: "ワークスペース", exact: true });
    const blocks = () =>
      tree
        .locator("[data-project-block]")
        .evaluateAll((elements) =>
          elements.map((element) => element.getAttribute("data-project-block")),
        );
    await expect.poll(blocks).toEqual([...projects]);
    const colorOf = (id: string) =>
      tree
        .locator(`button[data-focus="project:${id}"] span[aria-hidden="true"]`)
        .first()
        .evaluate((element) => getComputedStyle(element).backgroundColor);
    const colors = Object.fromEntries(
      await Promise.all(projects.map(async (id) => [id, await colorOf(id)] as const)),
    );
    await capture(page, "並び替え前の左のツリーのプロジェクト");

    const gamma = tree.locator('button[data-focus="project:ord-gamma"]');
    const alphaBlock = tree.locator('[data-project-block="ord-alpha"]');
    const gammaBox = (await gamma.boundingBox())!;
    const alphaBox = (await alphaBlock.boundingBox())!;
    await page.mouse.move(gammaBox.x + gammaBox.width / 2, gammaBox.y + gammaBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(alphaBox.x + alphaBox.width / 2, alphaBox.y + alphaBox.height * 0.25, {
      steps: 8,
    });
    await capture(page, "ord-gamma の名前をドラッグしている左のツリー");
    await page.mouse.up();
    const moved = ["ord-gamma", "ord-alpha", "ord-beta"];
    await expect.poll(blocks).toEqual(moved);
    await expect(gamma).toBeFocused();
    await capture(page, "ord-gamma を先頭へ移した左のツリー");
    expect(
      Object.fromEntries(
        await Promise.all(projects.map(async (id) => [id, await colorOf(id)] as const)),
      ),
    ).toEqual(colors);

    const inbox = page.getByRole("region", { name: "一覧", exact: true });
    await inbox.getByRole("listbox").click();
    await page.keyboard.press("Space");
    await page.keyboard.press("p");
    const dialog = page.getByRole("dialog", { name: "切り替える" });
    await dialog.getByRole("tab", { name: "プロジェクト" }).click();
    const rows = await dialog.getByRole("option").allTextContents();
    expect(rows.flatMap((text) => projects.filter((name) => text.includes(name)))).toEqual(moved);
    await capture(page, "切り替えの窓でも同じプロジェクトの並び");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    const move = page.getByRole("button", { name: "登録済みのプロジェクトを移す" });
    if (!(await move.isVisible())) await menu.click();
    if (await page.getByRole("button", { name: "仕事", exact: true }).isVisible()) {
      await page.getByRole("button", { name: "仕事", exact: true }).click();
    } else {
      await menu.click();
      await page.getByRole("button", { name: "仕事", exact: true }).click();
    }
    if (!(await move.isVisible())) await menu.click();
    await move.click();
    const moveDialog = page.getByRole("dialog", { name: "登録済みのプロジェクトを移す" });
    const source = moveDialog.getByRole("combobox", { name: "移動元" });
    await source.selectOption({ label: workspaceName });
    await expect
      .poll(() =>
        moveDialog
          .getByRole("radio")
          .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value)),
      )
      .toEqual(moved);
    await capture(page, "移動先の候補でも同じプロジェクトの並び");
    await page.keyboard.press("Escape");
    expect(errors).toEqual([]);
  } finally {
    restoreProjectOrder(db);
    db.close();
  }
});
