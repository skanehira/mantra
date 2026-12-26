import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { databasePath } from "./database-path";
import { capture } from "./evidence";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test("設定から補完のウィンドウで Git リポジトリのパスを入れて登録し、その節とツリーに表示する", async ({
  page,
}, testInfo) => {
  const path = testInfo.outputPath("tools-ui");
  mkdirSync(path, { recursive: true });
  execFileSync("git", ["-C", path, "init", "-b", "main"]);

  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const command = async (value: string) => {
    await page.keyboard.press("Shift+Semicolon");
    const input = page.getByRole("textbox", { name: "コマンド" });
    await input.fill(value);
    await input.press("Enter");
  };

  const db = new Database(databasePath(process.env.MANTRA_E2E_HOME!), { fileMustExist: true });
  const workspace = "00000000000000000000000120";
  try {
    db.prepare("INSERT INTO workspaces VALUES (?, '開発ツール', 20)").run(workspace);
    await page.goto("/");
    const initial = page.getByRole("button", { name: "仕事" });
    await expect(initial).toBeFocused();
    await initial.press("Enter");
    await expect(page.getByRole("region", { name: "一覧" })).toBeVisible();
    await command("set");
    const settings = page.getByRole("region", { name: "設定" });
    const register = settings.getByRole("button", { name: "プロジェクトを登録する" });
    await expect(settings.getByRole("button", { name: "エージェント", exact: true })).toBeFocused();
    await page.keyboard.press("l");
    await page.keyboard.press("/");
    await page.keyboard.insertText("プロジェクトを登録する");
    await page.keyboard.press("Enter");
    await expect(register).toBeFocused();
    await capture(page, "設定にあるプロジェクトの登録ボタン");
    await page.keyboard.press("Enter");
    const target = page.getByRole("button", { name: "登録先のワークスペース" });
    await expect(target).toBeFocused();
    await capture(page, "先に登録先のワークスペースを選ぶ");
    await target.press("ArrowDown");
    await expect(initial).toBeFocused();
    await initial.press("j");
    const destination = page.getByRole("button", { name: "開発ツール" });
    await expect(destination).toBeFocused();
    await destination.press("Enter");
    const input = page.getByRole("textbox", { name: "プロジェクトのパス" });
    await expect(input).toBeFocused();
    await page.keyboard.insertText(path.slice(0, -"ui".length));
    const completion = page.getByRole("listbox", { name: "補完の候補の一覧" });
    await expect(completion.getByRole("option", { name: `${path}/` })).toBeVisible();
    expect(await completion.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const popup = page.getByLabel("補完の候補", { exact: true });
    expect(await popup.evaluate((el) => el.getBoundingClientRect().bottom)).toBeCloseTo(
      await input.evaluate((el) => el.getBoundingClientRect().top),
      0,
    );
    await capture(page, "パスを途中まで打つと、補完のウィンドウにリポジトリが並ぶ");
    await page.keyboard.press("Enter");
    await expect(input).toHaveValue(`${path}/`);
    await expect(page.getByLabel("補完の候補", { exact: true })).toBeHidden();
    await capture(page, "Enter でリポジトリのパスを入れ、ウィンドウが閉じた");
    await page.keyboard.press("Enter");

    const tree = page.getByRole("region", { name: "mantra" });
    await expect(tree.getByText("tools-ui", { exact: true })).toBeVisible();
    await expect(settings.getByRole("tab", { name: "tools-ui", selected: true })).toBeVisible();
    await expect(settings.getByRole("button", { name: "エージェント" })).toBeFocused();
    await expect(
      page
        .locator("[data-tree-panel]")
        .getByRole("button", { name: "ワークスペース", exact: true })
        .filter({ hasText: "開発ツール" }),
    ).toBeVisible();
    await capture(page, "新しいプロジェクトをツリーと設定に表示");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    db.prepare("DELETE FROM projects WHERE workspace_id=?").run(workspace);
    db.prepare("DELETE FROM workspaces WHERE id=?").run(workspace);
    db.close();
  }
});

test("左のツリーと設定から登録を開き、Esc で補完と登録を順番に閉じて元のボタンに戻る", async ({
  page,
}, testInfo) => {
  const path = testInfo.outputPath("cancel-ui");
  mkdirSync(path, { recursive: true });
  execFileSync("git", ["-C", path, "init", "-b", "main"]);
  await page.goto("/settings");
  const settings = page.getByRole("region", { name: "設定", exact: true });
  await expect(settings.getByRole("button", { name: "エージェント", exact: true })).toBeFocused();
  const tree = page.getByRole("region", { name: "mantra" });
  const target = page.getByRole("button", { name: "登録先のワークスペース" });
  const pathField = page.getByRole("textbox", { name: "プロジェクトのパス" });
  const list = page.getByRole("listbox", { name: "補完の候補の一覧" });
  for (const area of [tree, settings]) {
    const register = area.getByRole("button", { name: "プロジェクトを登録する" });
    await page.keyboard.press("Control+w");
    await page.keyboard.press(area === tree ? "h" : "l");
    if (area === tree) {
      await expect(tree.getByRole("button", { name: "一覧" })).toBeFocused();
      await page.keyboard.press("j");
      await page.keyboard.press("j");
      await page.keyboard.press("h");
      await page.keyboard.press("j");
    } else {
      await expect(
        settings.getByRole("button", { name: "エージェント", exact: true }),
      ).toBeFocused();
      await page.keyboard.press("/");
      await page.keyboard.insertText("プロジェクトを登録する");
      await page.keyboard.press("Enter");
    }
    await expect(register).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(target).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(pathField).toBeFocused();
    await page.keyboard.insertText(path.slice(0, -2));
    await expect(list.getByRole("option", { name: path + "/" })).toBeVisible();
    const name = area === tree ? "ツリー" : "設定";
    await capture(page, name + "から登録を開き、候補を表示");
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(pathField).toBeFocused();
    await capture(page, name + "からの登録で補完だけを閉じた");
    await page.keyboard.press("Escape");
    await expect(pathField).toBeHidden();
    await expect(register).toBeFocused();
    await capture(page, "登録をやめて" + name + "のボタンに戻った");
  }
});

test("（US-001）Space P で登録の欄を開き、2 つのリポジトリのパスを 1 行ずつ書いて Enter を押すと、2 つとも登録され、最後に登録したプロジェクトの設定のタブが開く", async ({
  page,
}) => {
  const base = mkdtempSync(join(tmpdir(), "mantra-p-"));
  const first = join(base, "space-p-one");
  const second = join(base, "space-p-two");
  for (const directory of [first, second]) {
    mkdirSync(directory, { recursive: true });
    execFileSync("git", ["-C", directory, "init", "-b", "main"]);
  }
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const db = new Database(databasePath(process.env.MANTRA_E2E_HOME!), { fileMustExist: true });
  try {
    await page.goto("/");
    const list = page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox");
    await expect(list).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("Shift+P");
    const target = page.getByRole("button", { name: "登録先のワークスペース" });
    await expect(target).toBeFocused();
    await capture(page, "一覧から Space P で登録の欄を開いた");
    await page.keyboard.press("Enter");
    const path = page.getByRole("textbox", { name: "プロジェクトのパス" });
    await expect(path).toBeFocused();
    await page.keyboard.insertText(`${first}/\n${second}/`);
    await capture(page, "2 つのリポジトリのパスを 1 行に 1 つずつ書いた");
    await page.keyboard.press("Enter");
    const settings = page.getByRole("region", { name: "設定", exact: true });
    await expect(settings.getByRole("tab", { name: "space-p-two", selected: true })).toBeVisible();
    const tree = page.getByRole("region", { name: "mantra" });
    await expect(tree.getByText("space-p-one", { exact: true })).toBeVisible();
    await expect(tree.getByText("space-p-two", { exact: true })).toBeVisible();
    await capture(page, "2 つとも登録され、最後に登録したプロジェクトの設定のタブが開いた");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    db.prepare("DELETE FROM projects WHERE name IN ('space-p-one', 'space-p-two')").run();
    db.close();
    rmSync(base, { recursive: true, force: true });
  }
});
