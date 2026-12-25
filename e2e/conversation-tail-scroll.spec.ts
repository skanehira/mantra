import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { databasePath } from "./database-path";
import { capture } from "./evidence";
import { conversationFrame } from "./start-conversation";

const chatId = "00000000000000000000000140";
const title = "画像を含む応答を末尾で追う会話";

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
    const lines = Array.from({ length: 60 }, (_, index) => `前の応答の ${index + 1} 行目`);
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,last_seq,last_read_seq,last_activity_at) VALUES (?,'e2e-shop-api','chat',?,?,'idle',1,1,?)",
    ).run(chatId, cwd, title, at);
    db.prepare(
      "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES (?,1,'assistant_text',?,?)",
    ).run(chatId, JSON.stringify({ text: lines.join("\n"), parent_tool_use_id: null }), at);
  }),
);

test.afterAll(() =>
  withDatabase((db) => {
    db.prepare("DELETE FROM conversations WHERE id=?").run(chatId);
  }),
);

test.use({ viewport: { width: 1000, height: 900 } });

test("末尾を追っている会話で AI の応答の画像が読み込まれても、最後の行は画面の下端に留まる", async ({
  page,
}) => {
  await page.goto(`/conversations/${chatId}`);
  const conversation = conversationFrame(page);
  const scroller = conversation.locator(".cm-scroller");
  const active = conversation.locator(".cm-activeLine");
  await expect(conversation.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
  await expect(active).toHaveText("前の応答の 60 行目");
  await capture(page, "末尾を追っている会話 (カーソルは最後の行)");

  await page.keyboard.press("i");
  await page.keyboard.type("長い報告を Markdown で書いて");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");

  await expect(active).toHaveText("以上です。");
  const image = conversation.locator(".cm-md-images").getByRole("img", { name: "変更後の画面" });
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );

  const gap = await scroller.evaluate((element) => {
    const line = element.querySelector(".cm-activeLine");
    return line
      ? element.getBoundingClientRect().bottom - line.getBoundingClientRect().bottom
      : Number.POSITIVE_INFINITY;
  });
  expect(gap).toBeLessThanOrEqual(40);
  await capture(page, "画像が読み込まれたあとも最後の行が画面の下端に留まった状態");
});
