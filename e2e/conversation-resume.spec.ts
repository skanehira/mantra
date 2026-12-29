import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { databasePath } from "./database-path";
import { capture } from "./evidence";
import { replaceSearchText, searchText } from "./ime";

const projectId = "e2e-resume-project";
const ids = {
  initial: "00000000000000000000000112",
  local: "00000000000000000000000113",
  closed: "00000000000000000000000114",
  stillClosed: "00000000000000000000000115",
  other: "00000000000000000000000116",
};
const titles = {
  initial: "いまの作業",
  local: "在庫 API の履歴",
  closed: "支払いの記録",
  stillClosed: "配送の調査",
};

function withDatabase(use: (db: Database.Database, home: string) => void) {
  const home = realpathSync(process.env.MANTRA_E2E_HOME!);
  const db = new Database(databasePath(home), { fileMustExist: true });
  try {
    db.pragma("foreign_keys = ON");
    db.transaction(() => use(db, home)).immediate();
  } finally {
    db.close();
  }
}

test.beforeAll(() =>
  withDatabase((db, home) => {
    const cwd = join(home, "resume-project");
    mkdirSync(cwd, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd });
    execFileSync(
      "git",
      [
        "-c",
        "user.name=E2E",
        "-c",
        "user.email=e2e@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "-qm",
        "initial",
        "--allow-empty",
      ],
      { cwd },
    );
    db.prepare(
      "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES (?, ?, ?, 'main', '01J0000000000000000000000W')",
    ).run(projectId, "resume-project", cwd);
    db.prepare(
      "INSERT INTO worktrees (id, project_id, path, branch, origin, removed_at) VALUES (?, ?, ?, ?, 'user', ?)",
    ).run("resume-deleted", projectId, join(home, "resume-deleted-worktree"), "deleted", 1);
    const at = Date.now();
    const chat = db.prepare(
      "INSERT INTO conversations (id, project_id, kind, title, cwd, run_state, last_seq, last_activity_at, stage, stage_changed_at, stage_manual) VALUES (?, ?, 'chat', ?, ?, 'idle', 1, ?, ?, ?, ?)",
    );
    const record = db.prepare(
      "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, 1, 'assistant_text', ?, ?)",
    );
    for (const [id, title, text] of [
      [ids.initial, titles.initial, "いまの方針です。"],
      [ids.local, titles.local, "在庫データの読み方をまとめました。"],
      [ids.closed, titles.closed, "支払いの調査を終えました。"],
    ] as const) {
      chat.run(
        id,
        projectId,
        title,
        cwd,
        at,
        id === ids.closed ? "done" : null,
        id === ids.closed ? at : null,
        id === ids.closed ? 1 : 0,
      );
      record.run(id, JSON.stringify({ text, parent_tool_use_id: null }), at);
    }
    chat.run(
      ids.stillClosed,
      projectId,
      titles.stillClosed,
      cwd,
      at - 60_000,
      "done",
      at - 60_000,
      1,
    );
    record.run(
      ids.stillClosed,
      JSON.stringify({ text: "配送の調査を終えました。", parent_tool_use_id: null }),
      at - 60_000,
    );
    db.prepare("UPDATE conversations SET last_seq=3 WHERE id=?").run(ids.local);
    const addTool = db.prepare(
      "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    addTool.run(
      ids.local,
      2,
      "tool_use",
      JSON.stringify({
        tool_use_id: "inventory",
        name: "Bash",
        input: { command: "inventory-summary" },
        parent_tool_use_id: null,
      }),
      at,
    );
    addTool.run(
      ids.local,
      3,
      "tool_result",
      JSON.stringify({
        tool_use_id: "inventory",
        is_error: false,
        content: "在庫集計の出力",
        truncated: false,
        bytes: Buffer.byteLength("在庫集計の出力"),
      }),
      at,
    );
    chat.run(ids.other, "e2e-shop-api", titles.local, join(home, "shop-api"), at, null, null, 0);
    record.run(
      ids.other,
      JSON.stringify({ text: "別プロジェクトの履歴です。", parent_tool_use_id: null }),
      at,
    );
  }),
);

test.afterAll(() =>
  withDatabase((db) => {
    db.prepare("DELETE FROM conversations WHERE project_id=? OR id=?").run(projectId, ids.other);
    db.prepare("DELETE FROM cli_session_imports WHERE project_id=?").run(projectId);
    db.prepare("DELETE FROM cli_session_workspaces WHERE project_id=?").run(projectId);
    db.prepare("DELETE FROM worktrees WHERE project_id=?").run(projectId);
    db.prepare("DELETE FROM projects WHERE id=?").run(projectId);
  }),
);

async function resume(page: Page, fromProject: boolean) {
  await page.keyboard.press(":");
  await page.keyboard.insertText("resume");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", {
    name: fromProject ? "会話を探す" : "プロジェクトを選ぶ",
  });
  await expect(dialog.getByRole("combobox")).toBeFocused();
  return dialog;
}

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test("（US-048）プロジェクトの CLI と Mantra の履歴を見て会話へ移り、一覧の完了から閉じた会話を再開する", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error") errors.push(message.text());
  });
  await page.goto("/conversations/" + ids.initial);
  await expect(
    page.getByRole("region", { name: titles.initial }).getByRole("textbox", { name: "バッファ" }),
  ).toBeFocused();
  const dialog = await resume(page, true);
  const search = dialog.getByRole("combobox");
  const preview = dialog.getByRole("region", { name: "プレビュー" });
  await expect(dialog.getByRole("option", { name: /Claude Code/ })).toBeVisible();
  await expect(dialog.getByRole("option", { name: /Codex CLI/ })).toBeVisible();
  await expect(dialog.getByRole("option", { name: /Mantra/ }).first()).toBeVisible();
  await expect(preview.getByRole("textbox", { name: "バッファ" })).toBeVisible();
  await capture(page, "プロジェクトの Mantra と CLI の会話候補");

  await page.keyboard.type("ab");
  await expect.poll(() => searchText(search)).toBe("ab");
  await page.keyboard.press("Backspace");
  await expect.poll(() => searchText(search)).toBe("a");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("x");
  await expect.poll(() => searchText(search)).toBe("xa");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await expect.poll(() => searchText(search)).toBe("");

  await replaceSearchText(page, search, "予壁");
  await expect(dialog.getByRole("option", { name: /Claude Code/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(preview.getByText("予約 API の概要を見てください。", { exact: true })).toBeVisible();
  await capture(page, "Claude Code の会話を絞り込み履歴を表示");

  await replaceSearchText(page, search, "決再試");
  await expect(dialog.getByRole("option", { name: /Codex CLI/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(preview.getByText("再試行のテストを見てください。", { exact: true })).toBeVisible();
  await capture(page, "Codex CLI の会話を絞り込み履歴を表示");
  await dialog.getByRole("button", { name: "Mantra で開く" }).click();
  const imported = page.getByRole("region", { name: "決済の再試行テストを整理する" });
  const importedBuffer = imported.getByRole("textbox", { name: "バッファ" });
  await expect(importedBuffer).toBeFocused();
  await expect(importedBuffer.getByText("再試行のテストを見てください。")).toBeVisible();
  await page.keyboard.press("i");
  await page.keyboard.insertText("新しい作業場所で続きを確認します。");
  await page.keyboard.press("Control+Enter");
  await expect(importedBuffer.getByText("新しい作業場所で続きを確認します。")).toBeVisible();
  await expect(
    importedBuffer.getByText("新しい worktree で続きの指示を受け取りました。"),
  ).toBeVisible();
  await capture(page, "新しい worktree の会話で続きの指示に AI が応答");

  await resume(page, true);
  await replaceSearchText(page, search, "在履");
  await expect(dialog.getByRole("option", { name: /在庫 API の履歴/ })).toHaveCount(1);
  await expect(
    preview.getByText("在庫データの読み方をまとめました。", { exact: true }),
  ).toBeVisible();
  await preview.getByRole("button", { name: /ツールの実行を表示/ }).click();
  await page.keyboard.press("Tab");
  await expect(preview.getByRole("button", { name: /結果を表示/ })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(preview.getByText(/在庫集計の出力/)).toBeVisible();
  await capture(page, "題名の離れた文字で探した Mantra の会話とツール結果");
  await search.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/conversations/${ids.local}$`));

  await page.goto("/");
  const board = page.getByRole("region", { name: "一覧", exact: true });
  const reopeningCard = board.getByText(titles.closed, { exact: true });
  const stillClosedCard = board.getByText(titles.stillClosed, { exact: true });
  const done = board.getByRole("group", { name: "完了", exact: true });
  await expect(board.getByRole("listbox")).toBeFocused();
  await expect(done.getByText(titles.closed, { exact: true })).toBeVisible();
  await expect(done.getByText(titles.stillClosed, { exact: true })).toBeVisible();
  await expect(done.getByText(/^完了/).first()).toBeVisible();
  await capture(page, "終了した会話が完了のカラムに並ぶ一覧");
  const projects = await resume(page, false);
  await expect(projects.getByRole("option", { name: "resume-project", exact: true })).toBeVisible();
  await capture(page, "一覧から会話検索を開いた時のプロジェクト候補");
  await projects.getByRole("option", { name: "resume-project", exact: true }).click();
  await replaceSearchText(page, search, "支記");
  await expect(preview.getByText("支払いの調査を終えました。", { exact: true })).toBeVisible();
  await search.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/conversations/${ids.closed}$`));
  const chat = page.getByRole("region", { name: titles.closed });
  await expect(chat.getByRole("textbox", { name: "バッファ" })).toBeFocused();
  await expect(page.getByRole("status", { name: "メッセージ" })).toHaveCount(0);
  await capture(page, "終了した会話を開いた状態");

  await page.keyboard.press("i");
  await page.keyboard.insertText("続きの指示を送ります。");
  await page.keyboard.press("Control+Enter");
  await expect(chat.getByText("続きの指示を送ります。", { exact: true })).toBeVisible();
  await capture(page, "続きの送信を受け付けた状態");
  await page.keyboard.press("Space");
  await page.keyboard.press("h");
  await expect(reopeningCard).toBeVisible();
  await expect(done.getByText(titles.closed, { exact: true })).toHaveCount(0);
  await expect(done.getByText(titles.stillClosed, { exact: true })).toBeVisible();
  await expect(stillClosedCard).toBeVisible();
  await capture(page, "続きを送って開き直した会話を元のカラムに表示");
  expect(errors).toEqual([]);
});
