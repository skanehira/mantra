import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { databasePath } from "./database-path";
import { capture } from "./evidence";
import { conversationFrame, startInNewWorktree } from "./start-conversation";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

const projectId = "e2e-handoff-project";
const designPrompt =
  "予約の取消期限を設計して。実装スキルは api-build を使ってください。承認します。";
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

test("（US-040）設計の会話が worktree で作業しているときは、実装の会話がその worktree とブランチを引き継ぎ、双方のリンクで Enter を押すと同じタブで行き来できる", async ({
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
    conversation.getByText("設計書を反映し、実装を新しい会話に依頼しました。", { exact: true }),
  ).toBeVisible();
  const implementationLink = conversation.getByText("実装の会話へ　実装 · 予約の取消期限", {
    exact: true,
  });
  await expect(implementationLink).toBeVisible();
  await capture(page, "設計が完了し、実装の会話へのリンクが出た状態");

  await moveToLine(page, conversation, "実装の会話へ");
  await page.keyboard.press("Enter");
  await expect(page).not.toHaveURL(designUrl.href);
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const implementation = page.getByRole("region", {
    name: "実装 · 予約の取消期限",
  });
  await expect(implementation).toBeVisible();
  await expect(implementation.getByText(/^mantra/)).toBeVisible();
  await expect(
    implementation.getByText(/^\/api-build 予約の取消期限を実装してください。/),
  ).toBeVisible();
  await expect(implementation.getByText("設計書を確認しました。", { exact: true })).toBeVisible();
  await expect(implementation.getByText(/^設計の会話へ　予約の取消期限を設計して/)).toBeVisible();
  await expect(
    implementation.getByText(
      new RegExp(`^作業場所　${worktreePath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
    ),
  ).toBeVisible();
  expect(worktreeNames()).toEqual([worktreeName]);
  expect(
    execFileSync("git", ["-C", projectPath, "worktree", "list", "--porcelain"], {
      encoding: "utf8",
    })
      .split("\n")
      .filter((line) => line.startsWith("branch ")),
  ).toEqual(["branch refs/heads/main", `branch refs/heads/${worktreeName}`]);
  await implementation.getByRole("textbox", { name: "バッファ" }).focus();
  await page.keyboard.press("g");
  await page.keyboard.press("g");
  await capture(page, "実装の会話が開き、mantra の最初の依頼が出た状態");

  await moveToLine(page, implementation, "設計の会話へ");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(designUrl.href);
  await expect(implementationLink).toBeVisible();
  await capture(page, "設計の会話に戻り、実装の会話へのリンクが残っている状態");

  await page.keyboard.press("Space");
  await page.keyboard.press("h");
  const inbox = page.getByRole("region", { name: "一覧", exact: true });
  const done = inbox.locator('[data-column="done"]');
  await expect(done.getByText(/予約の取消期限を設計して/)).toBeVisible();
  await expect(done.getByText(/設計完了/)).toBeVisible();
  await capture(page, "設計の会話が完了のカラムに移った状態");
});
