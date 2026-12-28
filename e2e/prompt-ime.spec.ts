import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import Database from "better-sqlite3";
import { databasePath } from "./database-path";
import { capture } from "./evidence";
import { cursorAfterPreedit, cursorInField, replaceSearchText, searchText } from "./ime";
import { conversationFrame, startInProjectDirectory } from "./start-conversation";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test.beforeAll(() => {
  const configured = process.env.MANTRA_ANTHY_DIC;
  const candidates = configured
    ? [configured]
    : [
        join(homedir(), ".local/share/anthy-unicode/anthy.dic"),
        join(homedir(), ".nix-profile/share/anthy-unicode/anthy.dic"),
        "/opt/homebrew/share/anthy-unicode/anthy.dic",
        "/usr/local/share/anthy-unicode/anthy.dic",
        "/usr/share/anthy-unicode/anthy.dic",
      ];
  if (!candidates.some((path) => existsSync(path)))
    throw new Error(
      "anthy-unicode の辞書が見つかりません。MANTRA_ANTHY_DIC に anthy.dic のパスを指定してから流してください",
    );
});

async function openConversationPrompt(page: Page) {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const conversation = conversationFrame(page);
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  return conversation;
}

const candidates = (page: Page) => page.getByRole("listbox", { name: "日本語入力の候補" });
const preedit = (page: Page) => page.locator(".cm-ime-preedit");

test("（US-085）入力欄の Insert で Ctrl+j を押し、nihongo と打って Space で変換し Enter で確定すると、入力欄の本文に「日本語」が入り、送るとその文が会話の開発者の発言に出る", async ({
  page,
}) => {
  const conversation = await openConversationPrompt(page);
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await page.keyboard.press("Control+j");
  await expect(page.getByText("INSERT", { exact: true })).toBeVisible();
  await page.keyboard.type("nihongo");
  await expect(candidates(page)).toBeVisible();
  await capture(page, "nihongo と打ち、未確定の文字と自動の候補が出た状態");
  await page.keyboard.press("Space");
  await expect(candidates(page)).toBeHidden();
  await expect(preedit(page)).toHaveText("日本語");
  await capture(page, "Space で変換した状態");
  await page.keyboard.press("Enter");
  await expect(prompt).toHaveText("日本語");
  await expect(preedit(page)).toHaveCount(0);
  await capture(page, "Enter で確定し、本文に入った状態");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(conversation.locator(".cm-line.cm-band-you")).toHaveCount(1);
  await expect(
    conversation.getByRole("textbox", { name: "バッファ" }).getByText("日本語", { exact: true }),
  ).toBeVisible();
  await capture(page, "送った文が会話の開発者の発言に出た状態");
});

test("（US-085）変換で文節を伸ばして 1 文節にし、候補を選び直して確定してから、画面を読み込み直して同じ読みを変換すると、確定したときと同じ文が 1 つの文節で出る", async ({
  page,
}) => {
  const saved: string[] = [];
  page.on("requestfinished", (request) => {
    if (request.method() === "PUT" && request.url().endsWith("/api/ime/learning"))
      saved.push(request.postData() ?? "");
  });
  const reading = "すまほ";
  const segments = preedit(page).locator(":scope > span");
  const conversation = await openConversationPrompt(page);
  await page.keyboard.press("Control+j");
  await page.keyboard.type("sumaho");
  await expect(candidates(page)).toBeVisible();
  await page.keyboard.press("Space");
  await expect(candidates(page)).toBeHidden();
  await expect.poll(() => segments.count()).toBeGreaterThan(1);
  const ordinary = (await preedit(page).textContent()) ?? "";
  await capture(page, "sumaho を変換し、2 つ以上の文節に分かれた状態");
  for (let press = 0; press < reading.length && (await segments.count()) > 1; press++)
    await page.keyboard.press("Control+o");
  await expect(segments).toHaveCount(1);

  await page.keyboard.press("Space");
  const options = candidates(page).getByRole("option");
  let chosen = reading;
  for (let index = 1; chosen === reading || chosen === ordinary; index++) {
    if (index > 1) await page.keyboard.press("Control+n");
    await expect(options.nth(index)).toHaveAttribute("aria-selected", "true");
    chosen = (await preedit(page).textContent()) ?? "";
  }
  await capture(page, "1 文節にして候補を選び直した状態");
  await page.keyboard.press("Enter");
  await expect(preedit(page)).toHaveCount(0);
  await expect
    .poll(() =>
      saved.some((body) =>
        (JSON.parse(body) as { files: { name: string; content: string }[] }).files.some(
          ({ name, content }) =>
            name === "private_words_default" &&
            Buffer.from(content, "base64").toString("utf8").includes(chosen),
        ),
      ),
    )
    .toBe(true);

  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(conversation.getByRole("textbox", { name: "バッファ" })).toBeFocused();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.press("Control+j");
  await page.keyboard.type("sumaho");
  await expect(candidates(page)).toBeVisible();
  await page.keyboard.press("Space");
  await expect(preedit(page)).toHaveText(chosen);
  await expect(segments).toHaveCount(1);
  await capture(page, "読み込み直した後、確定した文が 1 つの文節で出た状態");
});

test("（US-085）入力欄に 3 行書き、3 行目の末尾で日本語入力をオンにして hontou と打つと、候補のウィンドウが 3 行目のすぐ上に出て、ウィンドウの下端が 3 行目の上端にそろい、1 行目と 2 行目に重なる", async ({
  page,
}) => {
  await openConversationPrompt(page);
  await page.keyboard.type("first line");
  await page.keyboard.press("Enter");
  await page.keyboard.type("second line");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+j");
  await page.keyboard.type("hontou");
  await expect(candidates(page)).toBeVisible();
  const window = page.getByLabel("日本語入力の候補のウィンドウ", { exact: true });
  await expect
    .poll(() =>
      window.evaluate((element) => {
        const bottom = element.getBoundingClientRect().bottom;
        const preedit = document.querySelector(".cm-ime-preedit")!.getBoundingClientRect();
        return {
          gap: Math.abs(bottom - preedit.top) <= 1,
          belowFrameTop: bottom > element.parentElement!.getBoundingClientRect().top,
        };
      }),
    )
    .toEqual({ gap: true, belowFrameTop: true });
  await capture(page, "3 行目で hontou と打ち、候補のウィンドウが 3 行目のすぐ上に出た状態");
});

test("（US-085）主のウィンドウに Vim の検索のメッセージが出ているときも、日本語入力の候補のウィンドウはそのメッセージより手前に出る", async ({
  page,
}) => {
  const conversation = await openConversationPrompt(page);
  await conversation.getByRole("textbox", { name: "バッファ" }).click();
  await page.keyboard.press("/");
  await page.keyboard.type("LOCAL/m");
  await page.keyboard.press("Enter");
  await expect(conversation.locator(".cm-vim-message")).toBeVisible();
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await prompt.click();
  await page.keyboard.press("Control+j");
  await page.keyboard.type("ha");
  await expect(candidates(page)).toBeVisible();
  const window = page.getByLabel("日本語入力の候補のウィンドウ", { exact: true });
  await expect
    .poll(() =>
      window.evaluate((element) => {
        const message = document.querySelector(".cm-vim-message");
        if (!message) return null;
        const a = element.getBoundingClientRect();
        const b = message.getBoundingClientRect();
        const left = Math.max(a.left, b.left);
        const top = Math.max(a.top, b.top);
        const right = Math.min(a.right, b.right);
        const bottom = Math.min(a.bottom, b.bottom);
        if (right <= left || bottom <= top) return { overlap: false };
        const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        return { overlap: true, inWindow: hit !== null && element.contains(hit) };
      }),
    )
    .toEqual({ overlap: true, inWindow: true });
  await capture(
    page,
    "主のウィンドウの Vim のメッセージの上に、日本語入力の候補のウィンドウが重なった状態",
  );
});

test("（US-085）入力欄に画像を貼って画像の段が増えたときも、入力欄の Vim の検索のメッセージは補完・日本語入力の候補のウィンドウより後ろに隠れる", async ({
  page,
  context,
  baseURL,
}) => {
  await context.grantPermissions(["clipboard-write"], { origin: baseURL });
  await page.setViewportSize({ width: 900, height: 800 });
  await openConversationPrompt(page);
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#2f6fdf";
    context.fillRect(0, 0, 1280, 720);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("no png"))), "image/png"),
    );
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  });
  for (let index = 0; index < 16; index += 1) await page.keyboard.press("ControlOrMeta+v");
  await expect(page.getByRole("listbox", { name: "貼った画像" }).getByRole("option")).toHaveCount(
    16,
  );
  await page.locator("[data-main-window] .cm-content").first().click();
  await page.keyboard.press("/");
  await page.keyboard.type("zzz");
  await page.keyboard.press("Enter");
  await page.locator('[aria-label="指示"] .cm-content').click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("n");
  const message = page.locator('[aria-label="指示"] .cm-vim-message');
  await expect(message).toBeVisible();
  await page.keyboard.press("i");
  await page.keyboard.type("/dev");
  const completion = page.getByLabel("補完の候補", { exact: true });
  await expect(completion.getByRole("option")).toHaveCount(2);
  await expect
    .poll(() =>
      completion.evaluate((element) => {
        const target = document.querySelector('[aria-label="指示"] .cm-vim-message');
        if (!target) return null;
        const a = element.getBoundingClientRect();
        const b = target.getBoundingClientRect();
        const left = Math.max(a.left, b.left);
        const top = Math.max(a.top, b.top);
        const right = Math.min(a.right, b.right);
        const bottom = Math.min(a.bottom, b.bottom);
        if (right <= left || bottom <= top) return { overlap: false };
        const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        return { overlap: true, inWindow: hit !== null && element.contains(hit) };
      }),
    )
    .toEqual({ overlap: true, inWindow: true });
  await capture(
    page,
    "画像を貼った入力欄の Vim のメッセージの上に、入力欄の補完のウィンドウが重なった状態",
  );
  await page.keyboard.press("Control+e");
  for (let index = 0; index < 4; index += 1) await page.keyboard.press("Backspace");
  await page.keyboard.press("Control+j");
  await page.keyboard.type("ha");
  await expect(candidates(page)).toBeVisible();
  const window = page.getByLabel("日本語入力の候補のウィンドウ", { exact: true });
  await expect
    .poll(() =>
      window.evaluate((element) => {
        const target = document.querySelector('[aria-label="指示"] .cm-vim-message');
        if (!target) return null;
        const a = element.getBoundingClientRect();
        const b = target.getBoundingClientRect();
        const left = Math.max(a.left, b.left);
        const top = Math.max(a.top, b.top);
        const right = Math.min(a.right, b.right);
        const bottom = Math.min(a.bottom, b.bottom);
        if (right <= left || bottom <= top) return { overlap: false };
        const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        return { overlap: true, inWindow: hit !== null && element.contains(hit) };
      }),
    )
    .toEqual({ overlap: true, inWindow: true });
  await capture(
    page,
    "画像を貼った入力欄の Vim のメッセージの上に、日本語入力の候補のウィンドウが重なった状態",
  );
});

test("（US-085）入力欄の Insert で Ctrl+j を押すと、カーソルの右上に「あ」が出て 1 秒たつと消え、ステータス行のモードの札は「INSERT」のままである", async ({
  page,
}) => {
  await openConversationPrompt(page);
  await capture(page, "入力欄を開き、挿入モードでまだ入力していない状態");
  await page.keyboard.press("Control+j");
  const label = page.getByRole("status", { name: "入力モード" });
  await expect(label).toBeVisible();
  await expect(label).toHaveText("あ");
  await expect(page.getByText("INSERT", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      label.evaluate((element) => {
        const frame = element.parentElement!;
        const cursor = frame.querySelector(".cm-cursor-primary");
        if (!cursor) return null;
        const cursorRect = cursor.getBoundingClientRect();
        const labelRect = element.getBoundingClientRect();
        const frameRect = frame.getBoundingClientRect();
        const inner = {
          left: frameRect.left + frame.clientLeft,
          top: frameRect.top + frame.clientTop,
          right: frameRect.left + frame.clientLeft + frame.clientWidth,
          bottom: frameRect.top + frame.clientTop + frame.clientHeight,
        };
        return {
          rightGap: Math.abs(labelRect.left - (cursorRect.right + 4)) <= 1,
          topGap: Math.abs(labelRect.bottom - (cursorRect.top - 4)) <= 1,
          inside:
            labelRect.left >= inner.left &&
            labelRect.top >= inner.top &&
            labelRect.right <= inner.right &&
            labelRect.bottom <= inner.bottom,
        };
      }),
    )
    .toEqual({ rightGap: true, topGap: true, inside: true });
  await capture(page, "Ctrl+j を押し、カーソルの右上に入力モードの「あ」の札が出た状態");
  await page.keyboard.press("Control+j");
  await expect(label).toHaveText("直");
  await expect(page.getByText("INSERT", { exact: true })).toBeVisible();
  await capture(page, "Ctrl+j をもう一度押し、入力モードの「直」の札が出た状態");
});

const imeProjectId = "e2e-ime-project";
const imeConversationId = "00000000000000000000000181";
const imeOtherConversationId = "00000000000000000000000182";
const imeProjectName = "日本語プロジェクト";
const imeConversationTitle = "日本語の会話";
const imeOtherConversationTitle = "別の会話";

function withImeDatabase(use: (db: Database.Database, home: string) => void) {
  const home = realpathSync(process.env.MANTRA_E2E_HOME!);
  const db = new Database(databasePath(home), { fileMustExist: true });
  try {
    db.pragma("foreign_keys = ON");
    db.transaction(() => use(db, home)).immediate();
  } finally {
    db.close();
  }
}

function labelMetrics(label: Locator) {
  return label.evaluate((element) => {
    const frame = element.parentElement!;
    const cursor = frame.querySelector(".cm-cursor-primary");
    if (!cursor) return null;
    const cursorRect = cursor.getBoundingClientRect();
    const labelRect = element.getBoundingClientRect();
    const frameRect = frame.getBoundingClientRect();
    const inner = {
      left: frameRect.left + frame.clientLeft,
      top: frameRect.top + frame.clientTop,
      right: frameRect.left + frame.clientLeft + frame.clientWidth,
      bottom: frameRect.top + frame.clientTop + frame.clientHeight,
    };
    return {
      rightGap: Math.abs(labelRect.left - (cursorRect.right + 4)) <= 1,
      topGap: Math.abs(labelRect.bottom - (cursorRect.top - 4)) <= 1,
      inside:
        labelRect.left >= inner.left &&
        labelRect.top >= inner.top &&
        labelRect.right <= inner.right &&
        labelRect.bottom <= inner.bottom,
    };
  });
}

function candidateWindowMetrics(window: Locator) {
  return window.evaluate((element) => {
    const editor = element.parentElement!.querySelector(".cm-editor")!;
    const editorRect = editor.getBoundingClientRect();
    const windowRect = element.getBoundingClientRect();
    const modal = element.closest('[role="dialog"]')!.getBoundingClientRect();
    return {
      left: Math.abs(windowRect.left - editorRect.left) <= 1,
      width: Math.abs(windowRect.width - editorRect.width) <= 1,
      gap: Math.abs(windowRect.top - (editorRect.bottom + 1)) <= 1,
      insideModal:
        windowRect.left >= modal.left &&
        windowRect.right <= modal.right &&
        windowRect.top >= modal.top &&
        windowRect.bottom <= modal.bottom,
    };
  });
}

test.describe("検索欄の日本語入力", () => {
  test.beforeAll(() =>
    withImeDatabase((db, home) => {
      const cwd = join(home, "ime-project");
      mkdirSync(cwd, { recursive: true });
      if (!existsSync(join(cwd, ".git"))) {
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
      }
      db.prepare(
        "INSERT INTO projects (id, name, path, default_branch, workspace_id) VALUES (?, ?, ?, 'main', '01J0000000000000000000000W')",
      ).run(imeProjectId, imeProjectName, cwd);
      const at = Date.now();
      const chat = db.prepare(
        "INSERT INTO conversations (id, project_id, kind, title, cwd, run_state, last_seq, last_activity_at) VALUES (?, ?, 'chat', ?, ?, 'idle', 1, ?)",
      );
      const record = db.prepare(
        "INSERT INTO conversation_events (conversation_id, seq, type, payload, created_at) VALUES (?, 1, 'assistant_text', ?, ?)",
      );
      chat.run(imeConversationId, imeProjectId, imeConversationTitle, cwd, at);
      record.run(
        imeConversationId,
        JSON.stringify({ text: "日本語の本文です。", parent_tool_use_id: null }),
        at,
      );
      chat.run(imeOtherConversationId, imeProjectId, imeOtherConversationTitle, cwd, at - 60_000);
      record.run(
        imeOtherConversationId,
        JSON.stringify({ text: "英語だけの本文です。", parent_tool_use_id: null }),
        at - 60_000,
      );
    }),
  );

  test.afterAll(() =>
    withImeDatabase((db) => {
      db.prepare("DELETE FROM conversation_events WHERE conversation_id IN (?, ?)").run(
        imeConversationId,
        imeOtherConversationId,
      );
      db.prepare("DELETE FROM conversations WHERE project_id = ?").run(imeProjectId);
      db.prepare("DELETE FROM cli_session_imports WHERE project_id = ?").run(imeProjectId);
      db.prepare("DELETE FROM cli_session_workspaces WHERE project_id = ?").run(imeProjectId);
      db.prepare("DELETE FROM projects WHERE id = ?").run(imeProjectId);
    }),
  );

  test("（US-085）:resume のプロジェクト名と会話の題名の検索欄で Ctrl+j を押して日本語入力で語を打ち、変換して Enter で確定すると候補が絞られ、選んで Enter でプロジェクトと会話を決める", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(
      page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
    ).toBeFocused();
    await page.keyboard.press(":");
    await page.keyboard.insertText("resume");
    await page.keyboard.press("Enter");
    const chooser = page.getByRole("dialog", { name: "プロジェクトを選ぶ" });
    const projectSearch = chooser.getByRole("combobox", { name: "プロジェクト名を検索" });
    await expect(projectSearch).toBeFocused();
    const label = page.getByRole("status", { name: "入力モード" });
    await page.keyboard.press("Control+j");
    await expect(label).toBeVisible();
    await expect(label).toHaveText("あ");
    expect(await labelMetrics(label)).toEqual({ rightGap: true, topGap: true, inside: true });
    await page.keyboard.type("nihongo");
    expect(await searchText(projectSearch)).toBe("");
    await expect(chooser.locator(".cm-ime-preedit")).toHaveText("にほんご");
    await expect(page.getByRole("listbox", { name: "日本語入力の候補" })).toBeVisible();
    await expect.poll(() => cursorAfterPreedit(projectSearch)).toEqual({ after: true, gap: true });
    const windowLabel = page.getByLabel("日本語入力の候補のウィンドウ", { exact: true });
    await expect
      .poll(() => candidateWindowMetrics(windowLabel))
      .toEqual({ left: true, width: true, gap: true, insideModal: true });
    await capture(
      page,
      ":resume のプロジェクト名の検索欄で nihongo と打ち、未確定の文字と候補のウィンドウが出た状態",
    );
    await page.keyboard.press("Space");
    await expect(chooser.locator(".cm-ime-preedit")).toHaveText("日本語");
    await page.keyboard.press("Enter");
    expect(await searchText(projectSearch)).toBe("日本語");
    await expect(
      chooser.getByRole("option", { name: imeProjectName, exact: true }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      chooser.getByRole("listbox", { name: "プロジェクトの候補" }).getByRole("option"),
    ).toHaveCount(1);
    await capture(page, ":resume で日本語と確定し、プロジェクトの候補が絞られた状態");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "会話を探す" });
    const titleSearch = dialog.getByRole("combobox", { name: "会話の題名を検索" });
    await expect(titleSearch).toBeFocused();
    await page.keyboard.type("nihongo");
    expect(await searchText(titleSearch)).toBe("");
    await expect(dialog.locator(".cm-ime-preedit")).toHaveText("にほんご");
    await page.keyboard.press("Space");
    await page.keyboard.press("Enter");
    expect(await searchText(titleSearch)).toBe("日本語");
    await expect(
      dialog.getByRole("option", { name: new RegExp(imeConversationTitle) }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      dialog.getByRole("option", { name: new RegExp(imeOtherConversationTitle) }),
    ).toHaveCount(0);
    await capture(page, ":resume の会話の題名の検索欄で日本語と確定し、会話の候補が絞られた状態");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/conversations/${imeConversationId}$`));
    await expect(
      page.getByRole("region", { name: imeConversationTitle }).getByText("日本語の本文です。", {
        exact: true,
      }),
    ).toBeVisible();
  });

  test("（US-085）:find の検索欄で Ctrl+j を押して日本語入力で語を打ち、変換して Enter で確定すると候補が絞られ、選んで Enter で会話を開く", async ({
    page,
  }) => {
    withImeDatabase((db) => {
      db.prepare(
        "UPDATE conversations SET last_activity_at = ?, last_read_seq = 0 WHERE id = ?",
      ).run(Date.now(), imeConversationId);
    });
    await page.goto(`/conversations/${imeOtherConversationId}`);
    await expect(
      page
        .getByRole("region", { name: imeOtherConversationTitle })
        .getByRole("textbox", { name: "バッファ" }),
    ).toBeFocused();
    await page.keyboard.press(":");
    await page.keyboard.insertText("find あ");
    await page.keyboard.press("Enter");
    const finder = page.getByRole("dialog", { name: "会話を検索" });
    const search = finder.getByRole("combobox", { name: "会話の題名や本文を検索" });
    expect(await searchText(search)).toBe("あ");
    await replaceSearchText(page, search, "");
    expect(await searchText(search)).toBe("");
    await expect(search).toBeFocused();
    await page.keyboard.press("Control+j");
    await expect(page.getByRole("status", { name: "入力モード" })).toHaveText("あ");
    await page.keyboard.press(";");
    await page.keyboard.type("a".repeat(80));
    await expect(finder.locator(".cm-ime-preedit")).toHaveText("a".repeat(80));
    await expect.poll(() => cursorInField(search)).toEqual({ inside: true, scrolled: true });
    await page.keyboard.press("Control+j");
    await expect(page.getByRole("status", { name: "入力モード" })).toHaveText("直");
    expect(await searchText(search)).toBe("a".repeat(80));
    await expect.poll(() => cursorInField(search)).toEqual({ inside: true, scrolled: true });
    await replaceSearchText(page, search, "");
    await page.keyboard.press("Control+j");
    await expect(page.getByRole("status", { name: "入力モード" })).toHaveText("あ");
    await page.keyboard.type("nihongo");
    await expect(finder.locator(".cm-ime-preedit")).toHaveText("にほんご");
    await expect(page.getByRole("listbox", { name: "日本語入力の候補" })).toBeVisible();
    await expect.poll(() => cursorAfterPreedit(search)).toEqual({ after: true, gap: true });
    await capture(
      page,
      ":find の検索欄で nihongo と打ち、未確定の文字と候補のウィンドウが出た状態",
    );
    await page.keyboard.press("Space");
    await expect(finder.locator(".cm-ime-preedit")).toHaveText("日本語");
    await page.keyboard.press("Enter");
    expect(await searchText(search)).toBe("日本語");
    const finderOption = finder.getByRole("option", { name: new RegExp(imeConversationTitle) });
    await expect(finderOption).toBeVisible();
    await expect(finderOption).toHaveAttribute("aria-selected", "true");
    await expect(
      finder.getByRole("option", { name: new RegExp(imeOtherConversationTitle) }),
    ).toHaveCount(0);
    await capture(page, ":find で日本語と確定し、会話の候補が絞られた状態");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/conversations/${imeConversationId}$`));
  });

  test("（US-085）Space p の切り替えの窓の検索欄で Ctrl+j を押し、ローマ字を打って変換し Enter で確定すると候補が絞られ、選んで Enter で会話が開く", async ({
    page,
  }) => {
    withImeDatabase((db) => {
      db.prepare(
        "UPDATE conversations SET last_activity_at = ?, last_read_seq = 0 WHERE id = ?",
      ).run(Date.now(), imeConversationId);
    });
    await page.goto("/");
    await expect(
      page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
    ).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("p");
    const dialog = page.getByRole("dialog", { name: "切り替える" });
    const search = dialog.getByRole("combobox", { name: "名前や題名で絞り込む" });
    await expect(search).toBeFocused();
    await expect(
      dialog.getByRole("option").filter({ hasText: imeConversationTitle }),
    ).toBeVisible();
    const label = page.getByRole("status", { name: "入力モード" });
    await page.keyboard.press("Control+j");
    await expect(label).toBeVisible();
    await expect(label).toHaveText("あ");
    expect(await labelMetrics(label)).toEqual({ rightGap: true, topGap: true, inside: true });
    await capture(page, "切り替えの窓の検索欄で Ctrl+j を押し、入力モードの「あ」の札が出た状態");
    await page.keyboard.type("nihongo");
    expect(await searchText(search)).toBe("");
    await expect(dialog.locator(".cm-ime-preedit")).toHaveText("にほんご");
    await expect(page.getByRole("listbox", { name: "日本語入力の候補" })).toBeVisible();
    await expect.poll(() => cursorAfterPreedit(search)).toEqual({ after: true, gap: true });
    const windowLabel = page.getByLabel("日本語入力の候補のウィンドウ", { exact: true });
    await expect
      .poll(() => candidateWindowMetrics(windowLabel))
      .toEqual({ left: true, width: true, gap: true, insideModal: true });
    await capture(
      page,
      "切り替えの窓の検索欄で nihongo と打ち、未確定の文字と候補のウィンドウが出た状態",
    );
    await page.keyboard.press("Space");
    await expect(dialog.locator(".cm-ime-preedit")).toHaveText("日本語");
    await page.keyboard.press("Enter");
    expect(await searchText(search)).toBe("日本語");
    const target = dialog.getByRole("option", { name: new RegExp(imeConversationTitle) });
    await expect(target).toBeVisible();
    await expect(
      dialog.getByRole("option", { name: new RegExp(imeOtherConversationTitle) }),
    ).toHaveCount(0);
    for (let step = 0; step < 5 && (await target.getAttribute("aria-selected")) !== "true"; step++)
      await page.keyboard.press("ArrowDown");
    await expect(target).toHaveAttribute("aria-selected", "true");
    await capture(page, "切り替えの窓の検索欄で日本語と確定し、会話の候補が絞られた状態");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/conversations/${imeConversationId}$`));
  });
});
