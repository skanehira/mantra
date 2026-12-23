import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { capture } from "./evidence";
import { databasePath } from "./database-path";

const chatId = "00000000000000000000000201";
const title = "分割の元になる会話";

function withDatabase(work: (db: Database.Database) => void) {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  const db = new Database(databasePath(home), { fileMustExist: true });
  try {
    db.pragma("foreign_keys = ON");
    db.transaction(() => work(db)).immediate();
  } finally {
    db.close();
  }
}

test.beforeAll(() =>
  withDatabase((db) => {
    const at = Date.now();
    const { path: cwd } = db
      .prepare("SELECT path FROM projects WHERE id = 'e2e-shop-api'")
      .get() as { path: string };
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,last_seq,last_activity_at) VALUES (?,'e2e-shop-api','chat',?,?,'idle',1,?)",
    ).run(chatId, cwd, title, at);
    db.prepare(
      "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES (?,1,'assistant_text',?,?)",
    ).run(chatId, JSON.stringify({ text: "元の会話の本文", parent_tool_use_id: null }), at);
  }),
);

test.afterAll(() =>
  withDatabase((db) => {
    db.prepare("DELETE FROM conversations WHERE id=?").run(chatId);
  }),
);

test.use({ viewport: { width: 1440, height: 900 } });

test("会話の画面で :new を実行するとモーダルが開き、プロジェクトを選んで始めると上下に分かれ、元の会話を上に残したまま下の分割ウィンドウに新しい会話が開いて入力欄にフォーカスがある", async ({
  page,
}) => {
  let created: string | undefined;
  try {
    await page.goto(`/conversations/${chatId}`);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
    await capture(page, "分割する前の会話の画面");

    await page.keyboard.press(":");
    await expect(page.getByRole("textbox", { name: "コマンド", exact: true })).toBeFocused();
    await page.keyboard.type("new");
    await page.keyboard.press("Enter");

    const dialog = page.getByRole("dialog", { name: "会話を始める" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("combobox", { name: "プロジェクト" })).toHaveValue("shop-api");
    await capture(page, ":new で開いた会話を始めるモーダル");

    const response = page.waitForResponse(
      (value) =>
        new URL(value.url()).pathname === "/api/conversations" &&
        value.request().method() === "POST",
    );
    await page.keyboard.press("l");
    await page.keyboard.press("Enter");
    const body = (await (await response).json()) as { conversation: { id: string } };
    created = body.conversation.id;
    await expect(page).toHaveURL(`/conversations/${created}`);
    await expect(dialog).toHaveCount(0);

    const splits = page.locator("[data-split-window]");
    await expect(splits).toHaveCount(2);
    const [upper, lower] = await Promise.all([
      splits.nth(0).boundingBox(),
      splits.nth(1).boundingBox(),
    ]);
    expect(upper).not.toBeNull();
    expect(lower).not.toBeNull();
    expect(Math.abs(upper!.height - lower!.height)).toBeLessThan(2);
    expect(lower!.y).toBeGreaterThanOrEqual(upper!.y + upper!.height - 1);
    expect(Math.abs(upper!.width - lower!.width)).toBeLessThan(2);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "新しい会話", exact: true })).toBeVisible();
    const prompt = page.getByRole("textbox", { name: "指示", exact: true });
    await expect(prompt).toBeFocused();
    await expect(page.getByRole("status").first()).toContainText("INSERT");
    await capture(page, "上下に分割され下の新しい会話の入力欄にフォーカスがある状態");
  } finally {
    if (created)
      withDatabase((db) => {
        db.prepare("DELETE FROM conversations WHERE id=?").run(created);
      });
  }
});

test("切り替えの窓で会話を選んで Ctrl+v を押すと、窓が閉じ、左右に画面が分かれて右の分割ウィンドウにその会話が開き、指示をまだ送っていないので入力欄にフォーカスがある", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  const secondId = "00000000000000000000000202";
  const secondTitle = "分割で開く会話";
  const db = new Database(databasePath(home), { fileMustExist: true });
  try {
    const { path: cwd } = db
      .prepare("SELECT path FROM projects WHERE id = 'e2e-shop-api'")
      .get() as { path: string };
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,last_seq,last_activity_at) VALUES (?,'e2e-shop-api','chat',?,?,'idle',0,?)",
    ).run(secondId, cwd, secondTitle, Date.now());
    await page.goto(`/conversations/${chatId}`);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("p");
    const dialog = page.getByRole("dialog", { name: "切り替える" });
    await expect(dialog.getByRole("combobox")).toBeFocused();
    await page.keyboard.type("分割で開く");
    await expect(dialog.getByRole("option", { selected: true })).toContainText(secondTitle);
    await capture(page, "切り替えの窓で分割して開く会話を選んだ状態");

    await page.keyboard.press("Control+v");
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/conversations/${secondId}$`));
    const splits = page.locator("[data-split-window]");
    await expect(splits).toHaveCount(2);
    const [left, right] = await Promise.all([
      splits.nth(0).boundingBox(),
      splits.nth(1).boundingBox(),
    ]);
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x + 1);
    expect(Math.abs(left!.width - right!.width)).toBeLessThan(2);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: secondTitle, exact: true })).toBeVisible();
    const prompt = page.getByRole("textbox", { name: "指示", exact: true });
    await expect(prompt).toBeFocused();
    await expect(page.getByRole("status").first()).toContainText("INSERT");
    await capture(page, "切り替えの窓から左右に分割して会話を開いた状態");
  } finally {
    db.prepare("DELETE FROM conversations WHERE id=?").run(secondId);
    db.close();
  }
});

test("会話の画面で :new terminal を実行すると上下に分かれ、その会話の作業ディレクトリで下の分割ウィンドウにターミナルが開き、Space c の送り先がその会話になる", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  await page.goto(`/conversations/${chatId}`);
  await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();

  await page.keyboard.press(":");
  await page.keyboard.type("new terminal");
  await page.keyboard.press("Enter");

  const terminal = page.getByRole("region", { name: /^ターミナル/ });
  await expect(terminal).toBeVisible();
  await expect(terminal.locator(".xterm-helper-textarea")).toBeFocused();
  await expect(page.locator("[data-split-window]")).toHaveCount(2);
  const splits = page.locator("[data-split-window]");
  const [upper, lower] = await Promise.all([
    splits.nth(0).boundingBox(),
    splits.nth(1).boundingBox(),
  ]);
  expect(lower!.y).toBeGreaterThanOrEqual(upper!.y + upper!.height - 1);
  await capture(page, ":new terminal で上下に分割して開いたターミナル");

  await page.keyboard.type("printf 'split-pwd:%s\\n' \"$PWD\"");
  await page.keyboard.press("Enter");
  await expect(terminal.locator(".xterm-rows")).toContainText("split-pwd:");
  await expect(terminal.locator(".xterm-rows")).toContainText("shop-api");
  await capture(page, "会話の作業ディレクトリで実行したターミナルの出力");

  await page.keyboard.press("Control+]");
  await expect(page.getByRole("status").first()).toContainText("NORMAL");
  await page.keyboard.press("k");
  await page.keyboard.press("Space");
  await page.keyboard.press("c");
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(prompt).toBeFocused();
  await expect(page.locator('div[aria-label="指示"]').filter({ hasText: title })).toBeVisible();
  await capture(page, "ターミナルの出力を引用した指示の入力欄 (送り先は元の会話)");
});

test("会話の画面で :new を実行して新しい分割ウィンドウの会話を始め、2 つの会話で同時に AI が返事を返すと、元の会話の分割ウィンドウにも返事が最後まで表示される", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  let created: string | undefined;
  try {
    await page.goto(`/conversations/${chatId}`);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
    await page.keyboard.press("i");
    const promptA = page.getByRole("textbox", { name: "指示", exact: true });
    await expect(promptA).toBeFocused();
    await page.keyboard.type("並行の返事 A");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect(promptA).toHaveCount(0);
    const splits = page.locator("[data-split-window]");
    await expect(splits.nth(0).getByText("返事1", { exact: true })).toBeVisible();
    await capture(page, "元の会話で AI が返事を返している状態");

    await page.keyboard.press(":");
    await page.keyboard.type("new");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "会話を始める" });
    await expect(dialog).toBeVisible();
    const response = page.waitForResponse(
      (value) =>
        new URL(value.url()).pathname === "/api/conversations" &&
        value.request().method() === "POST",
    );
    await page.keyboard.press("l");
    await page.keyboard.press("Enter");
    const body = (await (await response).json()) as { conversation: { id: string } };
    created = body.conversation.id;
    await expect(dialog).toHaveCount(0);
    await expect(splits).toHaveCount(2);
    const promptB = page.getByRole("textbox", { name: "指示", exact: true });
    await expect(promptB).toBeFocused();
    await capture(page, "上下に分割して新しい会話の入力欄にフォーカスがある状態");

    await page.keyboard.type("並行の返事 B");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    for (const pane of [splits.nth(0), splits.nth(1)]) {
      await expect(pane.getByText("返事20", { exact: true })).toBeVisible({ timeout: 20000 });
    }
    await capture(page, "2 つの分割ウィンドウの両方に AI の返事が最後まで表示された状態");
    expect(errors).toEqual([]);
  } finally {
    if (created)
      withDatabase((db) => {
        db.prepare("DELETE FROM conversations WHERE id=?").run(created);
      });
  }
});
