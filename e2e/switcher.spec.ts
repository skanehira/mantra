import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { join } from "node:path";
import { databasePath } from "./database-path";
import { capture } from "./evidence";
import { searchText } from "./ime";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test("（US-090）`Space p` で切り替えの窓を開き、表示中でないワークスペースの会話の題名の離れた文字を打って Enter を押すと、表示先がそのワークスペースに切り替わってその会話が開く", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME!;
  const db = new Database(databasePath(home), { fileMustExist: true });
  const space = "00000000000000000000000046";
  const conversation = "00000000000000000000000131";
  const waiting = "00000000000000000000000132";
  const workspace = page
    .locator("[data-tree-panel]")
    .getByRole("button", { name: "ワークスペース", exact: true });
  try {
    db.prepare("INSERT INTO workspaces VALUES (?, '読書会', 30)").run(space);
    db.prepare(
      "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES ('switcher-notes','reading-notes',?,'main',?)",
    ).run(join(home, "reading-notes"), space);
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,last_activity_at) VALUES (?,'switcher-notes','chat',?,'目次の並べ替え','working',?)",
    ).run(conversation, join(home, "reading-notes"), Date.now());
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,stage,stage_changed_at,last_activity_at) VALUES (?,'switcher-notes','chat',?,'予約の空き枠を実装する','idle','merge_approval',?,?)",
    ).run(waiting, join(home, "reading-notes"), Date.now() - 60_000, Date.now() - 60_000);

    await page.goto("/");
    await page.getByRole("button", { name: "仕事" }).click();
    await expect(workspace).toHaveText(/仕事/);
    await expect(
      page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
    ).toBeFocused();

    await page.keyboard.press("Space");
    await page.keyboard.press("p");
    const dialog = page.getByRole("dialog", { name: "切り替える" });
    await expect(dialog.getByRole("combobox")).toBeFocused();
    await expect(
      dialog.getByRole("option").filter({ hasText: "予約の空き枠を実装する" }),
    ).toBeVisible();
    await capture(
      page,
      "切り替えの窓を開いた状態 (マージ承認待ちの会話が PR のアイコンとマージ承認待ちで並ぶ)",
    );
    const search = dialog.getByRole("combobox");
    await page.keyboard.type("目");
    await expect.poll(() => searchText(search)).toBe("目");
    await page.keyboard.press("Backspace");
    await expect.poll(() => searchText(search)).toBe("");
    await page.keyboard.type("並目");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("目");
    await expect.poll(() => searchText(search)).toBe("並目目");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("目並");
    await expect.poll(() => searchText(search)).toBe("目並");
    await expect(dialog.getByRole("option", { selected: true })).toContainText("目次の並べ替え");
    await capture(page, "切り替えの窓で題名の離れた文字を打った状態");

    await page.keyboard.press("Enter");
    await expect(workspace).toHaveText(/読書会/);
    await expect(page.getByRole("region", { name: "目次の並べ替え" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/conversations/${conversation}$`));
    await capture(page, "表示先が切り替わり会話が開いた状態");
  } finally {
    await page.close();
    db.prepare("DELETE FROM conversations WHERE id IN (?, ?)").run(conversation, waiting);
    db.prepare("DELETE FROM projects WHERE id='switcher-notes'").run();
    db.prepare("DELETE FROM workspaces WHERE id=?").run(space);
    db.close();
  }
});
