import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { databasePath } from "./database-path";
import { capture } from "./evidence";
import { conversationFrame, startInNewWorktree } from "./start-conversation";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

const projectId = "e2e-handoff-project";
const designPrompt = "/dev-feat-spec 予約の取消期限を設計して。承認します。";
let projectPath = "";

test.beforeAll(() => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  projectPath = join(realpathSync(home), "handoff-repo");
  const db = new Database(databasePath(home));
  db.pragma("foreign_keys = ON");
  db.prepare(
    "INSERT INTO projects (id,name,path,default_branch,workspace_id) VALUES (?,?,?,?,?)",
  ).run(projectId, "handoff-repo", projectPath, "main", "01J0000000000000000000000W");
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

test("（US-040）設計を承認して設計の手順が済むと、同じ会話の工程が実装に移り、番が終わると同じ会話に実装の指示が届いて実装が始まる", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInNewWorktree(page, "handoff-repo");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const designUrl = new URL(page.url());
  const worktreesDir = join(projectPath, ".claude", "worktrees");
  const worktreeNames = () =>
    readdirSync(worktreesDir).filter((name) => /^chat-\d{8}-\d{4}(?:-\d+)?$/.test(name));
  expect(worktreeNames()).toHaveLength(1);
  const worktreeName = worktreeNames()[0]!;
  const worktreePath = join(worktreesDir, worktreeName);
  const conversation = conversationFrame(page);
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.type(designPrompt);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");

  await expect(
    conversation.getByText("設計書を反映し、同じ会話で実装に進みました。", { exact: true }),
  ).toBeVisible();
  await expect(conversation.getByText(/^mantra/).last()).toBeVisible();
  await expect(
    conversation.getByText(/^\/dev-feat-impl 予約の取消期限を実装してください。/),
  ).toBeVisible();
  await expect(
    conversation.getByText(
      new RegExp(`^作業場所　${worktreePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
    ),
  ).toBeVisible();
  await expect(conversation.getByText("設計書を確認しました。", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(designUrl.href);
  expect(worktreeNames()).toEqual([worktreeName]);
  expect(
    execFileSync("git", ["-C", projectPath, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
    })
      .split("\n")
      .filter((line) => line.startsWith("branch ")),
  ).toEqual(["branch refs/heads/main", `branch refs/heads/${worktreeName}`]);
  await capture(page, "同じ会話で工程が実装に移り、mantra の札で実装の指示が届いた状態");

  await page.keyboard.press("Space");
  await page.keyboard.press("h");
  const inbox = page.getByRole("region", { name: "一覧", exact: true });
  const implement = inbox.locator('[data-column="implement"]');
  await expect(implement.getByText(/予約の取消期限を設計して/)).toBeVisible();
  const done = inbox.locator('[data-column="done"]');
  await expect(done.getByText(/予約の取消期限を設計して/)).toHaveCount(0);
  await expect(inbox.getByText("実装 · 予約の取消期限")).toHaveCount(0);
  await capture(page, "会話のカードが一覧の実装のカラムへ移り、新しい会話は加わっていない状態");
});
