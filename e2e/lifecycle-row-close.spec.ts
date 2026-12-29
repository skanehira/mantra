import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { capture } from "./evidence";
import { databasePath } from "./database-path";

const id = "00000000000000000000000103";
const title = "行から片付ける見積もりの相談";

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
    ).run(id, cwd, title, at);
    db.prepare(
      "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES (?,1,'assistant_text',?,?)",
    ).run(
      id,
      JSON.stringify({ text: "見積もりの前提をまとめました。", parent_tool_use_id: null }),
      at,
    );
  }),
);
test.afterAll(() =>
  withDatabase((db) => {
    db.prepare("DELETE FROM notifications WHERE target_kind='conversation' AND target_id=?").run(
      id,
    );
    db.prepare("DELETE FROM conversations WHERE id=?").run(id);
  }),
);

test.use({ viewport: { width: 1440, height: 900 } });

test("（US-076）一覧で残りの無い会話の行の dd を押すと、会話を開かずに取り下げ、一覧のまま完了のカラムへ移る", async ({
  page,
}) => {
  await page.goto("/");
  const inbox = page.getByRole("region", { name: "一覧", exact: true });
  const buffer = inbox.getByRole("listbox");
  const row = inbox.getByText(title, { exact: true });
  const done = inbox.getByRole("group", { name: "完了", exact: true });
  await expect(row).toBeVisible();
  await expect(buffer).toBeFocused();
  await capture(page, "取り下げ前の一覧");

  await page.keyboard.press("/");
  await expect(inbox.page().getByRole("textbox", { name: "検索" })).toBeFocused();
  await page.keyboard.insertText(title);
  await page.keyboard.press("Enter");
  await expect(buffer).toBeFocused();
  await page.keyboard.press("d");
  await page.keyboard.press("d");
  await expect(done.getByText(title, { exact: true })).toBeVisible();
  await expect(done.getByText(/^取り下げ/)).toBeVisible();
  await expect(page.getByRole("dialog", { name: "会話を取り下げますか?" })).toHaveCount(0);
  await expect(page).toHaveURL("/");
  await expect(buffer).toBeFocused();
  await done.scrollIntoViewIfNeeded();
  await capture(page, "取り下げた会話が完了のカラムへ移った一覧");
});
