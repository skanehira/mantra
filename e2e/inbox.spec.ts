import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { capture } from "./evidence";
import { databasePath } from "./database-path";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });
const projectId = "inbox-e2e-project";
const projectName = "inbox";
const targetId = "00000000000000000000000127";
const conversations = [
  ["00000000000000000000000108", "開発の方針"],
  ["00000000000000000000000109", "ボード検索の期限"],
  [targetId, "ボード検索の壁打ち"],
] as const;
test.beforeAll(() => {
  const home = process.env.SUKUNA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  const db = new Database(databasePath(home));
  db.pragma("foreign_keys = ON");
  db.prepare(
    "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES (?, ?, ?, ?, '01J0000000000000000000000W')",
  ).run(projectId, projectName, home, "main");
  for (const [index, [id, title]] of conversations.entries()) {
    const at = Date.now() - index * 1000;
    db.prepare(
      "INSERT INTO conversations (id, project_id, kind, cwd, title, run_state, last_seq, last_activity_at) VALUES (?, ?, 'chat', ?, ?, 'idle', 1, ?)",
    ).run(id, projectId, home, title, at);
    db.prepare(
      "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, 1, 'assistant_text', ?, ?)",
    ).run(id, JSON.stringify({ text: "どの方針で進めますか?", parent_tool_use_id: null }), at);
    db.prepare(
      "INSERT INTO questions (id, conversation_id, seq, kind, text) VALUES (?, ?, 1, 'text', ?)",
    ).run(`q-${id}`, id, "どの方針で進めますか?");
  }
  const at = Date.now();
  db.prepare(
    "INSERT INTO issues (id, project_id, number, title, state, created_at, updated_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(`${projectId}-ready`, projectId, 1, "ボードの実装待ち", "ready", at, at, null);
  db.prepare(
    "INSERT INTO issues (id, project_id, number, title, state, created_at, updated_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(`${projectId}-done`, projectId, 2, "ボードの完了", "done", at, at, at);
  db.close();
});
test.afterAll(() => {
  const db = new Database(databasePath(process.env.SUKUNA_E2E_HOME!));
  db.pragma("foreign_keys = ON");
  db.prepare("DELETE FROM conversations WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM issues WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM projects WHERE id = ?").run(projectId);
  db.close();
});

test("（US-024）一覧のボードの上で、Vim と同じキーでカードを選び、会話を開くまでをキーボードだけで行える", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    const pendingConversationApi =
      new URL(message.location().url || page.url()).pathname === `/api/conversations/${targetId}` &&
      message.text() ===
        "Failed to load resource: the server responded with a status of 404 (Not Found)";
    if ((message.type() === "error" || message.type() === "warning") && !pendingConversationApi)
      errors.push(message.text());
  });
  await page.goto("/");
  const inbox = page.getByRole("region", { name: "一覧", exact: true });
  const board = inbox.getByRole("listbox");
  const urgent = inbox.getByRole("group", { name: "要対応", exact: true });
  const selected = inbox.getByRole("option", { selected: true });
  const selectedColumn = selected.locator("xpath=ancestor::*[@data-column][1]");
  for (const [, title] of conversations)
    await expect(urgent.getByText(`会話: ${title}`, { exact: true })).toHaveCount(1);
  await expect(board).toBeFocused();
  await expect(selectedColumn).toHaveAttribute("data-column", "urgent");
  await capture(page, "一覧のボードの初期表示");

  await page.keyboard.press("l");
  await expect(selectedColumn).not.toHaveAttribute("data-column", "urgent");
  await page.keyboard.press("9");
  await page.keyboard.press("l");
  await expect(selectedColumn).toHaveAttribute("data-column", "done");
  await capture(page, "9l で右端の完了のカラムへ移った状態");
  await page.keyboard.press("0");
  await expect(selectedColumn).toHaveAttribute("data-column", "urgent");

  await page.keyboard.press("G");
  await expect(urgent.getByRole("option").last()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("g");
  await page.keyboard.press("g");
  await expect(urgent.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("j");
  await expect(urgent.getByRole("option").nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("k");
  await expect(urgent.getByRole("option").first()).toHaveAttribute("aria-selected", "true");

  await page.keyboard.press("/");
  await expect(page.getByRole("textbox", { name: "検索" })).toBeFocused();
  await page.keyboard.insertText("ボード検索");
  await page.keyboard.press("Enter");
  await expect(board).toBeFocused();
  await expect(selected.getByText("会話: ボード検索の期限", { exact: true })).toBeVisible();
  await page.keyboard.press("n");
  await expect(selected.getByText("会話: ボード検索の壁打ち", { exact: true })).toBeVisible();
  await capture(page, "検索と n で開く会話のカードを選んだ状態");

  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(`/conversations/${targetId}`);
  await capture(page, "Enter で会話を開いた状態");
  expect(errors).toEqual([]);
});

test("左のツリーで要対応を畳んでプロジェクトを展開し、絞り込みを解除して会話を開く", async ({
  page,
}) => {
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 470 });
  await page.goto("/");
  const tree = page.getByRole("region", { name: "sukuna" });
  const urgent = tree.getByRole("button", { name: /^要対応/ });
  const toggle = tree.getByRole("button", { name: "inbox を開閉" });
  const other = tree.getByRole("button", { name: "shop-api を開閉" });
  const list = tree.locator("[data-tree-list]");
  const footer = () =>
    Promise.all(
      ["設定", "ヘルプ"].map(async (name) => {
        const button = tree.getByRole("button", { name });
        await expect(button).toBeInViewport();
        return button.boundingBox();
      }),
    );
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(other).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Control+w");
  await page.keyboard.press("h");
  await expect(tree.getByRole("button", { name: "一覧" })).toBeFocused();
  await capture(page, "要対応を開いたツリー");
  const start = await footer();
  await expect.poll(() => list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await list.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await footer()).toEqual(start);
  await page.keyboard.press("j");
  await page.keyboard.press("j");
  await expect(urgent).toBeFocused();
  await page.keyboard.press("h");
  await expect(urgent).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("j");
  for (
    let n = 0;
    n < 40 &&
    !(await tree
      .getByText("inbox", { exact: true })
      .evaluate((el) => el.closest("button")?.matches(":focus")));
    n++
  )
    await page.keyboard.press("j");
  await page.keyboard.press("l");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await capture(page, "要対応を畳み、プロジェクトの会話を展開");
  await page.keyboard.press("/");
  await page.keyboard.insertText("注文 CSV");
  await expect(other).toHaveAttribute("aria-expanded", "true");
  const found = tree
    .locator('[data-focus^="project:e2e-shop-api:conversation:"]')
    .filter({ hasText: "注文 CSV の準備" });
  await expect(found).toBeVisible();
  await found.scrollIntoViewIfNeeded();
  await capture(page, "検索で shop-api の会話を一時的に展開");
  await page.keyboard.press("Escape");
  await expect(urgent).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(other).toHaveAttribute("aria-expanded", "false");
  expect(await footer()).toEqual(start);
  const chat = tree.getByRole("button").filter({ hasText: "ボード検索の壁打ち" });
  for (let n = 0; n < 50 && !(await chat.evaluate((el) => el.matches(":focus"))); n++)
    await page.keyboard.press("j");
  await expect(chat).toBeFocused();
  await capture(page, "検索をやめると以前の開閉に戻る");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/conversations/" + targetId);
  await expect(page.getByRole("region", { name: /^会話: / })).toBeVisible();
  await capture(page, "ツリーから会話を開いた");
});
