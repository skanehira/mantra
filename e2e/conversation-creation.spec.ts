import { expect, test, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { databasePath } from "./database-path";
import { capture } from "./evidence";
import { startInProjectDirectory } from "./start-conversation";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

const projectId = "e2e-creation-project";
const prompt = "issue #12 と #13 を、それぞれ別の会話で進めて";
const firstReply = "issue #12 を確認しました。予約の重複から直します。";
const secondReply = "issue #13 を確認しました。取消の期限の判定から直します。";

let projectPath = "";

test.beforeAll(() => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  projectPath = join(realpathSync(home), "creation-repo");
  const db = new Database(databasePath(home));
  db.pragma("foreign_keys = ON");
  db.prepare(
    "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES (?,?,?,?,?)",
  ).run(projectId, "creation-repo", projectPath, "main", "01J0000000000000000000000W");
  db.close();
});
test.afterAll(() => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) return;
  const db = new Database(databasePath(home));
  db.pragma("foreign_keys = ON");
  db.transaction(() => {
    db.prepare("DELETE FROM conversations WHERE project_id = ?").run(projectId);
    db.prepare("DELETE FROM worktrees WHERE project_id = ?").run(projectId);
    db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
  })();
  db.close();
});

async function moveToLine(page: Page, conversation: ReturnType<Page["getByRole"]>, text: string) {
  await conversation.getByRole("textbox", { name: "バッファ" }).focus();
  await page.keyboard.press("g");
  await page.keyboard.press("g");
  const count = await conversation.locator(".cm-line").count();
  for (let step = 0; step < count; step += 1) {
    const active = conversation.locator(".cm-line.cm-activeLine");
    if ((await active.count()) === 1 && ((await active.textContent()) ?? "").includes(text)) return;
    await page.keyboard.press("j");
  }
  throw new Error(`${text} の行へカーソルを移せませんでした`);
}

test("（US-099）会話で AI に複数の issue を会話ごとに分けて作業するよう頼むと、issue ごとに新しい会話と worktree が作られ、元の会話の AI が作った番の末尾のリンクから Enter と同じタブで作った会話が開く", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "creation-repo");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const sourceUrl = new URL(page.url());
  const conversation = page.getByRole("region", { name: /^会話: / });
  await expect(conversation.getByRole("textbox", { name: "バッファ" })).toBeFocused();
  await page.keyboard.press("i");
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.type(prompt);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");

  await expect(
    conversation.getByText(
      "issue ごとに会話を分けました。それぞれ新しい worktree で作業を始めます。",
      {
        exact: true,
      },
    ),
  ).toBeVisible();
  const firstLink = conversation.locator(".cm-line.cm-link", { hasText: "#12 予約の重複を直す" });
  const secondLink = conversation.locator(".cm-line.cm-link", { hasText: "#13 取消の期限を直す" });
  await expect(firstLink).toBeVisible();
  await expect(secondLink).toBeVisible();
  const linkLines = await conversation.locator(".cm-line.cm-link").allTextContents();
  expect(linkLines).toHaveLength(2);
  expect(linkLines[0]).toContain("#12 予約の重複を直す");
  expect(linkLines[1]).toContain("#13 取消の期限を直す");
  const lines = await conversation.locator(".cm-line").allTextContents();
  const replyIndex = lines.findIndex((line) =>
    line.includes("issue ごとに会話を分けました。それぞれ新しい worktree で作業を始めます。"),
  );
  const firstLinkIndex = lines.findIndex((line) => line.includes("#12 予約の重複を直す"));
  expect(firstLinkIndex).toBeGreaterThan(replyIndex);
  expect(
    readdirSync(join(projectPath, ".claude", "worktrees")).filter((name) =>
      /^chat-\d{8}-\d{4}(?:-\d+)?$/.test(name),
    ),
  ).toHaveLength(2);
  await capture(page, "元の会話の AI が作った番の末尾に作った会話へのリンクが並んだ状態");

  await moveToLine(page, conversation, "#12 予約の重複を直す");
  await page.keyboard.press("Enter");
  await expect(page).not.toHaveURL(sourceUrl.href);
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const firstUrl = new URL(page.url());
  const firstTarget = page.getByRole("region", { name: "会話: #12 予約の重複を直す" });
  await expect(firstTarget).toBeVisible();
  await expect(firstTarget.getByText(/^mantra/)).toBeVisible();
  await expect(firstTarget.getByText(/^issue #12 を実装してください。/)).toBeVisible();
  await expect(firstTarget.getByText(firstReply, { exact: true })).toBeVisible();
  await capture(page, "作った会話が開き、mantra の最初の指示と AI の応答が出た状態");

  await page.goBack();
  await expect(page).toHaveURL(sourceUrl.href);
  await expect(firstLink).toBeVisible();
  await expect(secondLink).toBeVisible();
  await moveToLine(page, conversation, "#13 取消の期限を直す");
  await page.keyboard.press("Enter");
  await expect(page).not.toHaveURL(sourceUrl.href);
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const secondUrl = new URL(page.url());
  expect(secondUrl.href).not.toBe(firstUrl.href);
  const secondTarget = page.getByRole("region", { name: "会話: #13 取消の期限を直す" });
  await expect(secondTarget).toBeVisible();
  await expect(secondTarget.getByText(/^mantra/)).toBeVisible();
  await expect(secondTarget.getByText(/^issue #13 を実装してください。/)).toBeVisible();
  await expect(secondTarget.getByText(secondReply, { exact: true })).toBeVisible();

  await page.keyboard.press("Space");
  await page.keyboard.press("h");
  const inbox = page.getByRole("region", { name: "一覧", exact: true });
  const reply = inbox.locator('[data-column="reply"]');
  await expect(reply.getByText(/会話: #12 予約の重複を直す/)).toBeVisible();
  await expect(reply.getByText(/会話: #13 取消の期限を直す/)).toBeVisible();
  await capture(page, "作った会話が一覧の応答のカラムに加わった状態");
});
