import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { capture } from "./evidence";
import { databasePath } from "./database-path";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1360), height: 900 } });
const projectId = "conversation-title-e2e-project";
const conversationId = "00000000000000000000000130";
test.beforeAll(() => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  const db = new Database(databasePath(home));
  db.pragma("foreign_keys = ON");
  db.prepare(
    "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES (?, ?, ?, ?, '01J0000000000000000000000W')",
  ).run(projectId, "title-e2e", home, "main");
  db.prepare(
    "INSERT INTO conversations (id, project_id, kind, cwd, title, run_state, last_seq, last_activity_at) VALUES (?, ?, 'chat', ?, ?, 'idle', 0, ?)",
  ).run(conversationId, projectId, home, "エラー処理の調査", Date.now());
  db.close();
});
test.afterAll(() => {
  const db = new Database(databasePath(process.env.MANTRA_E2E_HOME!));
  db.pragma("foreign_keys = ON");
  db.prepare("DELETE FROM conversations WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
  db.close();
});

test("（US-091）会話の設定の題名の欄に新しい題名を打って「変える」を押すと、会話のウィンドウの題名とツリーの行が新しい題名に替わる", async ({
  page,
}) => {
  const renamed = "決済 API のリトライ上限";
  await page.goto(`/conversations/${conversationId}`);
  const conversation = page.getByRole("region", { name: "会話: エラー処理の調査" });
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(conversation.getByRole("textbox", { name: "バッファ" })).toBeFocused();

  await page.keyboard.press("Space");
  await page.keyboard.press(",");
  const dialog = page.getByRole("dialog", { name: "会話の設定" });
  const field = dialog.getByRole("textbox", { name: "題名" });
  await expect(field).toHaveValue("エラー処理の調査");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(field).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(renamed);
  await expect(field).toHaveValue(renamed);
  await capture(page, "会話の設定で題名を書き換えた");

  await page.keyboard.press("Tab");
  const change = dialog.getByRole("button", { name: "変える" });
  await expect(change).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(change).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await expect(page.getByRole("region", { name: `会話: ${renamed}` })).toBeVisible();
  await expect(
    page
      .getByRole("region", { name: "mantra", exact: true })
      .getByRole("button")
      .filter({ hasText: renamed }),
  ).toHaveCount(1);
  await capture(page, "題名が替わった会話の画面");
});
