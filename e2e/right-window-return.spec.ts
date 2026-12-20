import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { join } from "node:path";
import { ulid } from "ulid";
import { capture } from "./evidence";
import { databasePath } from "./database-path";

test.use({ viewport: { width: 1440, height: 900 } });

test("（US-024）スレッドを右に開いたまま一覧へ移り、- で戻るとスレッドが開いたまま右のウィンドウが操作中になる", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  const home = process.env.MANTRA_E2E_HOME!;
  const chatId = ulid();
  const threadId = ulid();
  const chatTitle = "戻り先の会話";
  const threadTitle = "在庫の確認";
  const db = new Database(databasePath(home), { fileMustExist: true });
  db.pragma("foreign_keys = ON");
  const now = Date.now();
  db.transaction(() => {
    db.prepare(
      "INSERT INTO conversations(id, project_id, kind, cwd, title, run_state, last_seq, last_activity_at) VALUES (?, 'e2e-shop-api', 'chat', ?, ?, 'idle', 1, ?)",
    ).run(chatId, join(home, "shop-api"), chatTitle, now);
    db.prepare(
      "INSERT INTO conversation_events(conversation_id, seq, type, payload, created_at) VALUES (?, 1, 'assistant_text', ?, ?)",
    ).run(chatId, JSON.stringify({ text: "会話の本文", parent_tool_use_id: null }), now);
    db.prepare(
      "INSERT INTO conversations(id, project_id, kind, parent_conversation_id, cwd, title, run_state, last_seq, last_activity_at) VALUES (?, 'e2e-shop-api', 'thread', ?, ?, ?, 'idle', 1, ?)",
    ).run(threadId, chatId, join(home, "shop-api"), threadTitle, now);
    db.prepare(
      "INSERT INTO conversation_events(conversation_id, seq, type, payload, created_at) VALUES (?, 1, 'assistant_text', ?, ?)",
    ).run(
      threadId,
      JSON.stringify({
        text: "スレッドの 1 行目\nスレッドの 2 行目\nスレッドの 3 行目",
        parent_tool_use_id: null,
      }),
      now,
    );
  })();
  try {
    await page.goto(`/conversations/${chatId}?thread=${threadId}`);
    const thread = page.getByRole("region", { name: `スレッド: ${threadTitle}`, exact: true });
    const threadBuffer = thread.getByRole("textbox", { name: "バッファ", exact: true });
    await expect(threadBuffer).toBeFocused();
    await expect(thread.getByText("スレッドの 1 行目", { exact: true })).toBeVisible();
    await capture(page, "会話の右のウィンドウにスレッドを開き、スレッドを操作中の状態");

    const tree = page.getByRole("region", { name: "mantra", exact: true });
    const homeLink = tree.getByRole("button", { name: "一覧", exact: true });
    await homeLink.focus();
    await expect(homeLink).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("region", { name: "一覧", exact: true })).toBeVisible();
    await page.keyboard.press("-");
    await expect(page).toHaveURL(new RegExp(`/conversations/${chatId}\\?thread=${threadId}$`));

    const returned = page.getByRole("region", {
      name: `スレッド: ${threadTitle}`,
      exact: true,
    });
    const returnedBuffer = returned.getByRole("textbox", { name: "バッファ", exact: true });
    await expect(returnedBuffer).toBeFocused();
    await expect(returned.getByText("スレッドの 1 行目", { exact: true })).toBeVisible();
    const activeLine = returned.locator(".cm-line.cm-activeLine").first();
    const lineState = () =>
      activeLine.evaluate((element) => ({
        text: element.textContent,
        index: Array.from(element.parentElement!.querySelectorAll(".cm-line")).indexOf(element),
      }));
    const before = await lineState();
    await page.keyboard.press("j");
    await expect.poll(async () => (await lineState()).index).toBeGreaterThan(before.index);
    await expect.poll(async () => (await lineState()).text).not.toBe(before.text);
    await capture(page, "一覧から - で戻り、スレッドが開いたまま右のウィンドウが操作中の状態");
    expect(errors).toEqual([]);
  } finally {
    db.transaction(() => {
      db.prepare("DELETE FROM conversations WHERE id IN (?, ?)").run(threadId, chatId);
    })();
    db.close();
  }
});
