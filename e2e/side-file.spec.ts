import { ulid } from "ulid";
import { expect, test as base } from "@playwright/test";
import Database from "better-sqlite3";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capture } from "./evidence";
import { databasePath } from "./database-path";

const title = "定例のメモの相談";
const answer = "議題は docs/agenda.md:2 に並べ替えました。";
const agenda = ["# 定例の議題", "1. 在庫の引き当て (10 分)", "2. 決済の再試行 (5 分)", ""];

const test = base.extend<{ conversation: string }>({
  conversation: async ({ browserName: _browserName }, use) => {
    const home = process.env.SUKUNA_E2E_HOME;
    if (!home) throw new Error("E2E のデータディレクトリがありません。");
    const id = ulid();
    const cwd = join(home, id);
    mkdirSync(join(cwd, "docs"), { recursive: true });
    const db = new Database(databasePath(home), { fileMustExist: true });
    db.pragma("foreign_keys = ON");
    try {
      execFileSync("git", ["init", "-q", "-b", "main", cwd]);
      writeFileSync(join(cwd, "docs/agenda.md"), agenda.join("\n"));
      db.transaction(() => {
        db.prepare(
          "INSERT INTO projects(id,name,path,default_branch,workspace_id) VALUES (?, ?, ?, 'main','01J0000000000000000000000W')",
        ).run(id, "meeting-notes", cwd);
        db.prepare(
          "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,last_seq,last_activity_at) VALUES (?, ?, 'chat', ?, ?, 'idle', 1, ?)",
        ).run(id, id, cwd, title, Date.now());
        db.prepare(
          "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES (?,1,'assistant_text',?,?)",
        ).run(id, JSON.stringify({ text: answer, parent_tool_use_id: null }), Date.now());
      })();
      await use(id);
    } finally {
      try {
        db.transaction(() => {
          db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
          db.prepare("DELETE FROM projects WHERE id = ?").run(id);
        })();
      } finally {
        db.close();
        rmSync(cwd, { recursive: true, force: true });
      }
    }
  },
});

test.use({ viewport: { width: 1440, height: 900 } });

test("（US-049）会話で回答に書かれたパスにカーソルを置いて gf を押すと、主のウィンドウが左右に分かれて会話の右にそのファイルが読み取り専用で開き、会話も見えたまま残る", async ({
  page,
  conversation,
}) => {
  await page.goto(`/conversations/${conversation}`);
  const talk = page.getByRole("region", { name: `会話: ${title}`, exact: true });
  const talkBuffer = talk.getByRole("textbox", { name: "バッファ", exact: true });
  await expect(talkBuffer).toBeFocused();
  await expect(talk.getByText(answer, { exact: true })).toBeInViewport();
  await capture(page, "回答にパスが書かれた会話");

  await talk.getByText(answer, { exact: true }).click({ position: { x: 90, y: 5 } });
  await page.keyboard.press("0");
  await page.keyboard.press("f");
  await page.keyboard.press("d");
  await page.keyboard.press("g");
  await page.keyboard.press("f");

  const side = page.getByRole("region", { name: /^docs\/agenda\.md\b.*読み取り専用$/ });
  await expect(side.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
  await expect(
    side.locator(".cm-line").filter({ hasText: /^1\.在庫の引き当て \(10 分\)$/ }),
  ).toBeInViewport();
  await expect(talk.getByText(answer, { exact: true })).toBeInViewport();
  await expect(page).toHaveURL(new RegExp(`/conversations/${conversation}$`));
  await capture(page, "gf で会話の右に開いたファイル");

  await page.keyboard.press("Control+w");
  await page.keyboard.press("h");
  await expect(talkBuffer).toBeFocused();
  await expect(
    side.locator(".cm-line").filter({ hasText: /^1\.在庫の引き当て \(10 分\)$/ }),
  ).toBeInViewport();
  await capture(page, "Ctrl+w h で会話へ戻った画面");
});
