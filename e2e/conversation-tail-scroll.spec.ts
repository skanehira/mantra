import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { databasePath } from "./database-path";
import { capture } from "./evidence";
import { conversationFrame } from "./start-conversation";

const chatId = "00000000000000000000000140";
const title = "画像を含む応答を末尾で追う会話";
const streamChatId = "00000000000000000000000141";
const streamTitle = "流れる出力を末尾で追う会話";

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

function insertConversation(
  db: Database.Database,
  id: string,
  conversationTitle: string,
  cwd: string,
) {
  const at = Date.now();
  const lines = Array.from({ length: 60 }, (_, index) => `前の応答の ${index + 1} 行目`);
  db.prepare(
    "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,last_seq,last_read_seq,last_activity_at) VALUES (?,'e2e-shop-api','chat',?,?,'idle',1,1,?)",
  ).run(id, cwd, conversationTitle, at);
  db.prepare(
    "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES (?,1,'assistant_text',?,?)",
  ).run(id, JSON.stringify({ text: lines.join("\n"), parent_tool_use_id: null }), at);
}

test.beforeAll(() =>
  withDatabase((db) => {
    const { path: cwd } = db
      .prepare("SELECT path FROM projects WHERE id = 'e2e-shop-api'")
      .get() as { path: string };
    insertConversation(db, chatId, title, cwd);
    insertConversation(db, streamChatId, streamTitle, cwd);
  }),
);

test.afterAll(() =>
  withDatabase((db) => {
    db.prepare("DELETE FROM conversations WHERE id=?").run(chatId);
    db.prepare("DELETE FROM conversations WHERE id=?").run(streamChatId);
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

test("上へスクロールして末尾の行が見えていないときは新しい出力や画像の読み込みで表示が動かず、末尾までスクロールして戻ると次の出力から末尾について行く", async ({
  page,
  request,
}) => {
  try {
    await page.goto(`/conversations/${streamChatId}`);
    const conversation = conversationFrame(page);
    const scroller = conversation.locator(".cm-scroller");
    const active = conversation.locator(".cm-activeLine");
    await expect(
      conversation.getByRole("textbox", { name: "バッファ", exact: true }),
    ).toBeFocused();
    await expect(active).toHaveText("前の応答の 60 行目");
    await capture(page, "末尾を追っている会話 (長い出力を送る前)");

    await page.keyboard.press("i");
    await page.keyboard.type("長い出力を流して");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await active.textContent()) ?? "").toMatch(/^流れる出力 \d+$/);

    const activeInView = async () => {
      const line = await active.boundingBox();
      const clip = await scroller.boundingBox();
      if (!line || !clip) return false;
      return line.y + line.height > clip.y + 1 && line.y < clip.y + clip.height - 1;
    };
    await scroller.hover();
    for (let i = 0; i < 3 && (await activeInView()); i += 1) await page.mouse.wheel(0, -200);
    await expect.poll(activeInView).toBe(false);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );

    const viewState = () =>
      scroller.evaluate((element) => {
        const clip = element.getBoundingClientRect();
        const lines = [...element.querySelectorAll(".cm-line")];
        const first = lines.find((line) => {
          const box = line.getBoundingClientRect();
          return box.bottom > clip.top + 1 && box.top < clip.bottom - 1;
        });
        return { scrollTop: element.scrollTop, first: first?.textContent ?? null };
      });
    const before = await viewState();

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
    expect({ state: await viewState(), active: await activeInView() }).toEqual({
      state: before,
      active: false,
    });
    await capture(
      page,
      "上へスクロールした状態で新しい出力と画像が届いても位置が変わらない会話の画面",
    );

    await scroller.evaluate((element) => {
      const line = element.querySelector(".cm-activeLine");
      if (!line) throw new Error("カーソルの行がありません");
      const clip = element.getBoundingClientRect();
      const box = line.getBoundingClientRect();
      element.scrollTop += box.bottom - clip.bottom + 8;
    });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    await expect.poll(activeInView).toBe(true);
    const returned = (await active.textContent()) ?? "";
    await expect.poll(async () => (await active.textContent()) ?? "").not.toBe(returned);
    await expect.poll(activeInView).toBe(true);
    await capture(page, "末尾までスクロールして戻り次の出力について行った状態");
  } finally {
    await request.post(`/api/conversations/${streamChatId}/stop`);
  }
});
