import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import Database from "better-sqlite3";
import { databasePath } from "./database-path";
import { capture } from "./evidence";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test("（US-001）Space D で解除の窓を開き、2 つのプロジェクトを選んで Enter を押し、y で確定すると、2 つともツリーと設定から消える", async ({
  page,
}, testInfo) => {
  const workspace = "01J0000000000000000000000W";
  const firstPath = testInfo.outputPath("e2e-removal-one");
  const secondPath = testInfo.outputPath("e2e-removal-two");
  mkdirSync(firstPath, { recursive: true });
  mkdirSync(secondPath, { recursive: true });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const db = new Database(databasePath(process.env.MANTRA_E2E_HOME!), { fileMustExist: true });
  try {
    db.prepare(
      "INSERT INTO projects(id,name,path,default_branch,workspace_id) VALUES ('e2e-removal-one','e2e-removal-one',?,'main',?)",
    ).run(firstPath, workspace);
    db.prepare(
      "INSERT INTO projects(id,name,path,default_branch,workspace_id) VALUES ('e2e-removal-two','e2e-removal-two',?,'main',?)",
    ).run(secondPath, workspace);
    await page.goto("/");
    const list = page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox");
    await expect(list).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("Shift+D");
    const dialog = page.getByRole("dialog", { name: "登録を解除する" });
    const search = dialog.getByRole("combobox", { name: "プロジェクトの名前で絞り込む" });
    await expect(search).toBeFocused();
    await expect(dialog.getByRole("option").first()).toBeVisible();
    await capture(page, "一覧から Space D で解除の窓を開いた");
    await page.keyboard.type("e2e-removal");
    await expect(dialog.getByRole("option")).toHaveCount(2);
    await capture(page, "解除の窓でプロジェクトの名前を絞り込んだ");
    await page.keyboard.press("Tab");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("option", { selected: true })).toHaveCount(2);
    await capture(page, "解除の窓で 2 つのプロジェクトを選んだ");
    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(page.getByLabel("操作の確認")).toBeVisible();
    await capture(page, "解除の確認が出た");
    await page.keyboard.press("y");
    const tree = page.getByRole("region", { name: "mantra" });
    await expect(tree.getByText("e2e-removal-one", { exact: true })).toBeHidden();
    await expect(tree.getByText("e2e-removal-two", { exact: true })).toBeHidden();
    await tree.getByRole("button", { name: "設定" }).click();
    const settings = page.getByRole("region", { name: "設定", exact: true });
    await expect(settings).toBeVisible();
    await expect(settings.getByText("e2e-removal-one", { exact: true })).toBeHidden();
    await expect(settings.getByText("e2e-removal-two", { exact: true })).toBeHidden();
    await capture(page, "2 つのプロジェクトがツリーと設定から消えた");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    db.prepare("DELETE FROM projects WHERE id IN ('e2e-removal-one','e2e-removal-two')").run();
    db.close();
  }
});
