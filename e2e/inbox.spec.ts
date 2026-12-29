import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { ulid } from "ulid";
import { capture } from "./evidence";
import { databasePath } from "./database-path";
import { conversationFrame } from "./start-conversation";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });
const projectId = "inbox-e2e-project";
const projectName = "inbox";
const targetId = "00000000000000000000000127";
const conversations = [
  ["00000000000000000000000108", "開発の方針"],
  ["00000000000000000000000109", "ボード検索の期限"],
  [targetId, "ボード検索の壁打ち"],
] as const;
const moveTargets = ["一括移動の対象 1", "一括移動の対象 2"] as const;
const mergeApprovalId = "00000000000000000000000107";
const mergeApprovalTitle = "在庫の引き当てを追加する";
test.beforeAll(() => {
  const home = process.env.MANTRA_E2E_HOME;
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
  const mergeAt = Date.now() - 3000;
  db.prepare(
    "INSERT INTO conversations (id, project_id, kind, cwd, title, run_state, stage, stage_changed_at, last_seq, last_activity_at) VALUES (?, ?, 'chat', ?, ?, 'idle', 'merge_approval', ?, 1, ?)",
  ).run(mergeApprovalId, projectId, home, mergeApprovalTitle, mergeAt, mergeAt);
  db.prepare(
    "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, 1, 'assistant_text', ?, ?)",
  ).run(
    mergeApprovalId,
    JSON.stringify({ text: "マージを承認してください。", parent_tool_use_id: null }),
    mergeAt,
  );
  for (const [index, title] of moveTargets.entries()) {
    const id = ulid();
    const at = Date.now() + (moveTargets.length - index) * 1000;
    db.prepare(
      "INSERT INTO conversations (id, project_id, kind, cwd, title, run_state, stage, stage_changed_at, stage_manual, last_seq, last_activity_at) VALUES (?, ?, 'chat', ?, ?, 'idle', 'done', ?, 1, 2, ?)",
    ).run(id, projectId, home, title, at, at);
    db.prepare(
      "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, 1, 'assistant_text', ?, ?)",
    ).run(id, JSON.stringify({ text: "作業が終わりました。", parent_tool_use_id: null }), at);
    db.prepare(
      "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, 2, 'turn_end', '{}', ?)",
    ).run(id, at);
  }
  db.close();
});
test.afterAll(() => {
  const db = new Database(databasePath(process.env.MANTRA_E2E_HOME!));
  db.pragma("foreign_keys = ON");
  db.prepare("DELETE FROM conversations WHERE project_id = ?").run(projectId);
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
    await expect(urgent.getByText(title, { exact: true })).toHaveCount(1);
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
  await expect(selected.getByText("ボード検索の期限", { exact: true })).toBeVisible();
  await page.keyboard.press("n");
  await expect(selected.getByText("ボード検索の壁打ち", { exact: true })).toBeVisible();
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
  const tree = page.getByRole("region", { name: "mantra" });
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
  await expect(conversationFrame(page)).toBeVisible();
  await capture(page, "ツリーから会話を開いた");
});

test("（US-002）一覧のボードで会話のカードを選び、:status pending を実行して Enter を押すと、そのカードがペンディングのカラムへ移る", async ({
  page,
}) => {
  const id = "00000000000000000000000128";
  const title = "あとで見直す会話";
  const home = process.env.MANTRA_E2E_HOME!;
  const seed = new Database(databasePath(home));
  seed.pragma("foreign_keys = ON");
  const at = Date.now() + 1000;
  seed
    .prepare(
      "INSERT INTO conversations (id, project_id, kind, cwd, title, run_state, last_seq, last_activity_at) VALUES (?, ?, 'chat', ?, ?, 'idle', 2, ?)",
    )
    .run(id, projectId, home, title, at);
  seed
    .prepare(
      "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, 1, 'assistant_text', ?, ?)",
    )
    .run(id, JSON.stringify({ text: "あとで見直します", parent_tool_use_id: null }), at);
  seed
    .prepare(
      "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, 2, 'turn_end', '{}', ?)",
    )
    .run(id, at);
  seed.close();
  try {
    await page.goto("/");
    const inbox = page.getByRole("region", { name: "一覧", exact: true });
    const board = inbox.getByRole("listbox");
    await expect(board).toBeFocused();
    await page.keyboard.press("/");
    await expect(page.getByRole("textbox", { name: "検索" })).toBeFocused();
    await page.keyboard.insertText(title);
    await page.keyboard.press("Enter");
    await expect(board).toBeFocused();
    const selected = inbox.getByRole("option", { selected: true });
    await expect(selected.getByText(title, { exact: true })).toBeVisible();
    await expect(selected.locator("xpath=ancestor::*[@data-column][1]")).toHaveAttribute(
      "data-column",
      "urgent",
    );
    await capture(page, "一覧のボードで会話のカードを選んだ状態");

    await page.keyboard.press(":");
    await page.keyboard.insertText("status pending");
    await page.keyboard.press("Enter");

    const pending = inbox.locator('[data-column="pending"]');
    await expect(pending.getByText(title, { exact: true })).toBeVisible();
    await expect(
      inbox.locator('[data-column="urgent"]').getByText(title, { exact: true }),
    ).toHaveCount(0);
    await capture(page, ":status pending でカードをペンディングのカラムへ移した状態");
  } finally {
    const cleanup = new Database(databasePath(home));
    cleanup.pragma("foreign_keys = ON");
    cleanup.prepare("DELETE FROM conversations WHERE id = ?").run(id);
    cleanup.close();
  }
});

test("（US-024）一覧のボードで同じカラムの 2 枚のカードを m でマークし、移動先のカラムを選び直してから Enter でまとめて移す", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  await page.goto("/");
  const inbox = page.getByRole("region", { name: "一覧", exact: true });
  const board = inbox.getByRole("listbox");
  await expect(board).toBeFocused();
  await page.keyboard.press("/");
  await expect(page.getByRole("textbox", { name: "検索" })).toBeFocused();
  await page.keyboard.insertText("一括移動");
  await page.keyboard.press("Enter");
  await expect(board).toBeFocused();
  const selected = inbox.getByRole("option", { selected: true });
  const selectedColumn = selected.locator("xpath=ancestor::*[@data-column][1]");
  const targetColumn = (name: string) => inbox.locator(`[data-column="${name}"]`);
  const rectInBoard = (selector: string) =>
    board.evaluate((element, selector) => {
      const host = element as HTMLElement;
      const target = host.querySelector<HTMLElement>(selector);
      if (!target) return null;
      const box = host.getBoundingClientRect();
      const rect = target.getBoundingClientRect();
      return { left: rect.left - box.left, right: rect.right - box.left, width: host.clientWidth };
    }, selector);
  const expectInBoard = (selector: string) =>
    expect
      .poll(async () => {
        const rect = await rectInBoard(selector);
        return rect !== null && rect.left >= 0 && rect.right <= rect.width;
      })
      .toBe(true);
  const expectOutOfBoard = (selector: string) =>
    expect
      .poll(async () => {
        const rect = await rectInBoard(selector);
        return rect !== null && (rect.right <= 0 || rect.left >= rect.width);
      })
      .toBe(true);
  const cursorCard = '[role="option"][aria-selected="true"]';
  await expect(selectedColumn).toHaveAttribute("data-column", "done");
  await expect(selected.getByText("一括移動の対象 1", { exact: true })).toBeVisible();
  await page.keyboard.press("m");
  await expect(selected.getByText("マーク", { exact: true })).toBeVisible();
  await page.keyboard.press("n");
  await expect(selected.getByText("一括移動の対象 2", { exact: true })).toBeVisible();
  await expect(selectedColumn).toHaveAttribute("data-column", "done");
  await page.keyboard.press("m");
  await expect(selected.getByText("マーク", { exact: true })).toBeVisible();
  await expect(
    inbox.locator('[data-column="done"] [role="option"]').filter({ hasText: "マーク" }),
  ).toHaveCount(2);
  await capture(page, "完了のカラムの 2 枚のカードをマークした状態");

  await expectOutOfBoard('[data-column="reply"]');
  await page.keyboard.press("h");
  await expect(targetColumn("pending").getByText("移動先", { exact: true })).toBeVisible();
  await page.keyboard.press("l");
  await expect(inbox.getByText("移動先", { exact: true })).toHaveCount(0);
  await page.keyboard.press("h");
  await expect(targetColumn("pending").getByText("移動先", { exact: true })).toBeVisible();
  await page.keyboard.press("0");
  await expect(targetColumn("reply").getByText("移動先", { exact: true })).toBeVisible();
  await expectInBoard('[data-column="reply"]');
  await capture(page, "画面に収まらない応答のカラムを移動先に選んだ状態");
  await page.keyboard.press("$");
  await expect(inbox.getByText("移動先", { exact: true })).toHaveCount(0);
  await page.keyboard.press("^");
  await expect(targetColumn("reply").getByText("移動先", { exact: true })).toBeVisible();
  await page.keyboard.press("2");
  await page.keyboard.press("l");
  await expect(targetColumn("implement").getByText("移動先", { exact: true })).toBeVisible();
  await page.keyboard.press("h");
  await expect(targetColumn("design").getByText("移動先", { exact: true })).toBeVisible();
  await capture(page, "移動先に設計のカラムを選んだ状態");

  await expect(selected.getByText("一括移動の対象 2", { exact: true })).toBeVisible();
  await expectOutOfBoard(cursorCard);
  await page.keyboard.press("Escape");
  await expect(inbox.getByText("マーク", { exact: true })).toHaveCount(0);
  await expect(selected.getByText("一括移動の対象 2", { exact: true })).toBeVisible();
  await expectInBoard(cursorCard);
  await capture(page, "Esc でマークを消し、カーソルのカードが見える位置へ戻った状態");

  await page.keyboard.press("m");
  await expect(selected.getByText("マーク", { exact: true })).toBeVisible();
  await page.keyboard.press("k");
  await expect(selected.getByText("一括移動の対象 1", { exact: true })).toBeVisible();
  await page.keyboard.press("m");
  await expect(
    inbox.locator('[data-column="done"] [role="option"]').filter({ hasText: "マーク" }),
  ).toHaveCount(2);
  await page.keyboard.press("/");
  await expect(page.getByRole("textbox", { name: "検索" })).toBeFocused();
  await page.keyboard.insertText("ボード検索の期限");
  await page.keyboard.press("Enter");
  await expect(board).toBeFocused();
  await expect(selected.getByText("ボード検索の期限", { exact: true })).toBeVisible();
  await expect(selectedColumn).toHaveAttribute("data-column", "urgent");
  await expect(
    inbox.locator('[data-column="done"] [role="option"]').filter({ hasText: "マーク" }),
  ).toHaveCount(2);

  await page.keyboard.press("h");
  await expect(targetColumn("pending").getByText("移動先", { exact: true })).toBeVisible();
  await expectInBoard('[data-column="pending"]');
  await expectOutOfBoard(cursorCard);
  await page.keyboard.press("Enter");
  await expect(
    targetColumn("pending").getByText("一括移動の対象 1", { exact: true }),
  ).toBeVisible();
  await expect(
    targetColumn("pending").getByText("一括移動の対象 2", { exact: true }),
  ).toBeVisible();
  await expect(targetColumn("done").getByText("一括移動の対象 1", { exact: true })).toHaveCount(0);
  await expect(targetColumn("done").getByText("一括移動の対象 2", { exact: true })).toHaveCount(0);
  await expect(inbox.getByText("移動先", { exact: true })).toHaveCount(0);
  await expect(inbox.getByText("マーク", { exact: true })).toHaveCount(0);
  await expect(selected.getByText("ボード検索の期限", { exact: true })).toBeVisible();
  await expectInBoard(cursorCard);
  await capture(
    page,
    "2 枚のカードがペンディングのカラムへ移り、カーソルのカードが見える位置へ戻った状態",
  );
  expect(errors).toEqual([]);
});
