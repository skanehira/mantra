import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { join } from "node:path";
import { capture } from "./evidence";
import { databasePath } from "./database-path";
import { conversationFrame } from "./start-conversation";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test("別のワークスペースに切り替えると、会話と右の表示が消え、ツリーとボードが入れ替わる", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME!;
  const db = new Database(databasePath(home), { fileMustExist: true });
  const space = "00000000000000000000000042";
  const tree = page.getByRole("region", { name: "mantra" });
  const conversation = page.getByRole("region", { name: "注文 CSV の準備", exact: true });
  const right = page.getByRole("region", { name: "タイムライン", exact: true });
  try {
    db.prepare("INSERT INTO workspaces VALUES (?, '個人開発', 10)").run(space);
    db.prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('personal','notes-cli',?,'main',?)",
    ).run(join(home, "notes-cli"), space);
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,last_activity_at) VALUES ('00000000000000000000000119','personal','chat',?,'目次を整える',?)",
    ).run(join(home, "notes-cli"), Date.now());
    await page.goto("/");
    await page.getByRole("button", { name: "仕事" }).click();
    const original = page
      .getByRole("region", { name: "一覧", exact: true })
      .getByRole("option")
      .filter({ hasText: "注文 CSV の準備" });
    await expect(original.first()).toBeVisible();
    await tree.getByRole("button", { name: "shop-api を開閉" }).click();
    await tree.getByRole("button").filter({ hasText: "注文 CSV の準備" }).last().click();
    await conversation.getByRole("textbox", { name: "バッファ" }).click();
    await expect(conversation.getByRole("textbox", { name: "バッファ" })).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("t");
    await expect(right.getByRole("listbox")).toBeFocused();
    await capture(page, "切り替え前の会話とタイムラインの表示");
    await page.keyboard.press("Space");
    await page.keyboard.press("w");
    await expect(page.getByRole("button", { name: "個人開発" })).toBeVisible();
    await capture(page, "表示先のワークスペースを選ぶ");
    await page.getByRole("button", { name: "個人開発" }).click();
    await expect(tree.getByRole("button").filter({ hasText: "notes-cli" }).first()).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "一覧" })
        .getByText(/目次を整える/)
        .first(),
    ).toBeVisible();
    await expect(tree.getByText("shop-api", { exact: true })).toHaveCount(0);
    await expect(original).toHaveCount(0);
    await expect(right).toBeHidden();
    await expect(conversation).toBeHidden();
    await capture(page, "個人開発のツリーと一覧");
  } finally {
    await page.close();
    db.prepare("DELETE FROM conversations WHERE id='00000000000000000000000119'").run();
    db.prepare("DELETE FROM projects WHERE id='personal'").run();
    db.prepare("DELETE FROM workspaces WHERE id=?").run(space);
    db.close();
  }
});

test("空の移動先に登録済みプロジェクトを移し、空のワークスペースを削除すると候補から消えて表示先の名前の選択が出る", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME!;
  const db = new Database(databasePath(home), { fileMustExist: true });
  const space = "00000000000000000000000043";
  const empty = "00000000000000000000000045";
  const conversation = "00000000000000000000000120";
  const tree = page.getByRole("region", { name: "mantra" });
  const menu = page
    .locator("[data-tree-panel]")
    .getByRole("button", { name: "ワークスペース", exact: true });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) errors.push(message.text());
  });
  try {
    db.prepare("INSERT INTO workspaces VALUES (?, '個人開発', 10), (?, '読書会', 11)").run(
      space,
      empty,
    );
    db.prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('move-notes','notes-cli',?,'main','01J0000000000000000000000W')",
    ).run(join(home, "notes-cli"));
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,last_activity_at) VALUES (?,'move-notes','chat',?,'読書メモをまとめる',?)",
    ).run(conversation, join(home, "notes-cli"), Date.now());
    await page.goto("/");
    await page.getByRole("button", { name: "個人開発" }).click();
    const move = page.getByRole("button", { name: "登録済みのプロジェクトを移す" });
    await expect(move).toBeVisible();
    await capture(page, "空の個人開発の一覧");
    await move.click();
    const source = page.getByRole("combobox", { name: "移動元" });
    await expect(source).toBeFocused();
    await capture(page, "移動先を個人開発に固定した移動元の選択");
    await source.selectOption({ label: "仕事" });
    const project = page.getByRole("radio", { name: "notes-cli" });
    await expect(project).toBeVisible();
    await capture(page, "仕事に登録中のプロジェクト");
    await project.click();
    const submit = page.getByRole("button", { name: "ここに移す" });
    await expect(submit).toBeEnabled();
    await capture(page, "notes-cli を選択");
    await submit.click();
    const settings = page.getByRole("region", { name: "設定", exact: true });
    await expect(tree.getByRole("button").filter({ hasText: "notes-cli" }).first()).toBeVisible();
    await expect(settings.getByRole("tab", { name: "notes-cli", selected: true })).toBeVisible();
    await capture(page, "移動した notes-cli のツリーと設定");
    await menu.click();
    await page.getByRole("button", { name: "読書会" }).click();
    await expect(menu.filter({ hasText: "読書会" })).toBeVisible();
    await menu.click();
    const remove = page.getByRole("button", { name: "このワークスペースを削除" });
    await expect(remove).toBeVisible();
    await capture(page, "空の読書会のメニュー");
    await remove.click();
    await expect(page.getByLabel("操作の確認")).toBeVisible();
    await capture(page, "削除する空のワークスペースの名前の確認");
    await page.keyboard.press("y");
    await expect(page.getByRole("region", { name: "一覧", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "個人開発" })).toBeVisible();
    await expect(page.getByRole("button", { name: "読書会" })).toHaveCount(0);
    await capture(page, "削除後に出た表示先の名前の選択");
    await page.getByRole("button", { name: "個人開発" }).click();
    await tree.getByRole("button", { name: "notes-cli を開閉" }).click();
    const chat = tree.getByRole("button").filter({ hasText: "読書メモをまとめる" }).last();
    await expect(chat).toBeVisible();
    await capture(page, "選び直した個人開発のプロジェクトと会話");
    await page.reload();
    await chat.click();
    await expect(conversationFrame(page).getByRole("textbox", { name: "バッファ" })).toBeVisible();
    await capture(page, "再読み込み後も同じ会話を開ける");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    db.prepare("DELETE FROM conversations WHERE id=?").run(conversation);
    db.prepare("DELETE FROM projects WHERE id='move-notes'").run();
    db.prepare("DELETE FROM workspaces WHERE id IN (?, ?)").run(space, empty);
    db.close();
  }
});

test("左上で「すべてのワークスペース」を選ぶと、ツリーと一覧に全ワークスペースの会話が並ぶ", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME!;
  const db = new Database(databasePath(home), { fileMustExist: true });
  const space = "00000000000000000000000044";
  const conversation = "00000000000000000000000121";
  const workConversation = "00000000000000000000000122";
  const tree = page.getByRole("region", { name: "mantra" });
  const board = page.getByRole("region", { name: "一覧", exact: true });
  const menu = page
    .locator("[data-tree-panel]")
    .getByRole("button", { name: "ワークスペース", exact: true });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) errors.push(message.text());
  });
  try {
    db.prepare("INSERT INTO workspaces VALUES (?, '個人開発', 10)").run(space);
    db.prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('all-notes','notes-cli',?,'main',?)",
    ).run(join(home, "notes-cli"), space);
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,last_activity_at) VALUES (?,'all-notes','chat',?,'目次を整える',?)",
    ).run(conversation, join(home, "notes-cli"), Date.now());
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,last_activity_at) VALUES (?,'e2e-shop-api','chat',?,'返品の受付を足す',?)",
    ).run(workConversation, join(home, "shop-api"), Date.now());
    await page.goto("/");
    await page.getByRole("button", { name: "仕事" }).click();
    const personal = board.getByRole("option").filter({ hasText: "目次を整える" });
    const original = board.getByRole("option").filter({ hasText: "返品の受付を足す" });
    await expect(original.first()).toBeVisible();
    await expect(personal).toHaveCount(0);
    await capture(page, "仕事だけを表示した一覧");
    await menu.click();
    const all = page.getByRole("button", { name: "すべてのワークスペース" });
    await expect(all).toBeVisible();
    await capture(page, "候補の先頭のすべてのワークスペース");
    await all.click();
    await expect(tree.getByRole("button").filter({ hasText: "notes-cli" }).first()).toBeVisible();
    await expect(tree.getByRole("button").filter({ hasText: "shop-api" }).first()).toBeVisible();
    await expect(personal.first()).toBeVisible();
    await expect(original.first()).toBeVisible();
    await capture(page, "全ワークスペースの会話が並ぶツリーと一覧");
    expect(errors).toEqual([]);
  } finally {
    await page.close();
    db.prepare("DELETE FROM conversations WHERE id=?").run(workConversation);
    db.prepare("DELETE FROM conversations WHERE id=?").run(conversation);
    db.prepare("DELETE FROM projects WHERE id='all-notes'").run();
    db.prepare("DELETE FROM workspaces WHERE id=?").run(space);
    db.close();
  }
});
