import { ulid } from "ulid";
import { expect, test as base } from "@playwright/test";
import Database from "better-sqlite3";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capture } from "./evidence";
import { databasePath } from "./database-path";

const title = "在庫の引き当ての相談";
const firstLine = "export const reservationTimeout = 30;";
const syntaxLine = "const enabled = true";
const matchLine = "export const reserve = () => reservationTimeout;";

const test = base.extend<{ fileConversation: string }>({
  fileConversation: async ({ browserName: _browserName }, use) => {
    const home = process.env.SUKUNA_E2E_HOME;
    if (!home) throw new Error("E2E のデータディレクトリがありません。");

    const id = ulid();
    const cwd = join(home, id);
    mkdirSync(cwd);
    const db = new Database(databasePath(home), { fileMustExist: true });
    db.pragma("foreign_keys = ON");
    try {
      execFileSync("git", ["init", "-q", "-b", "main", cwd]);
      mkdirSync(join(cwd, "src"));
      writeFileSync(
        join(cwd, "src/confirm.ts"),
        [firstLine, "", syntaxLine, "", matchLine, ""].join("\n"),
      );
      db.transaction(() => {
        db.prepare(
          "INSERT INTO projects(id,name,path,default_branch,workspace_id) VALUES (?, ?, ?, 'main','01J0000000000000000000000W')",
        ).run(id, "inventory-api", cwd);
        db.prepare(
          "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,last_activity_at) VALUES (?, ?, 'chat', ?, ?, 'idle', ?)",
        ).run(id, id, cwd, title, Date.now());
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

test("会話からキーだけでツリーと検索を開き、一致したファイルの行を読む", async ({
  page,
  fileConversation,
}) => {
  await page.goto(`/conversations/${fileConversation}`);
  const conversation = page.getByRole("region", { name: `会話: ${title}`, exact: true });
  await expect(conversation.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();

  await page.keyboard.press("Space");
  await page.keyboard.press("e");
  const tree = page.getByRole("region", { name: "ファイル", exact: true });
  await expect(tree.getByRole("listbox")).toBeFocused();
  await expect(tree.getByText(/▸ src$/)).toBeInViewport();
  await capture(page, "会話の右にファイルツリーを表示");

  await page.keyboard.press("j");
  await expect(tree.locator('[role="option"][aria-selected="true"]')).toHaveText(/▸ src$/);
  await page.keyboard.press("l");
  await expect(tree.getByText("confirm.ts", { exact: true })).toBeInViewport();
  await page.keyboard.press("j");
  await expect(tree.locator('[role="option"][aria-selected="true"]')).toHaveText("confirm.ts");
  await page.keyboard.press("Enter");

  const file = page.getByRole("region", { name: /^src\/confirm\.ts\b/ });
  const contents = file.getByRole("textbox", { name: "バッファ", exact: true });
  await expect(contents).toBeFocused();
  await expect(file.getByText(firstLine, { exact: true })).toBeInViewport();
  await capture(page, "ツリーから開いたファイルの本文");

  const highlightedLine = contents.locator(".cm-line").filter({ hasText: syntaxLine });
  const boolean = highlightedLine.getByText("true", { exact: true });
  const syntaxColor = await boolean.evaluate((element) => getComputedStyle(element).color);
  await page.keyboard.press("3");
  await page.keyboard.press("Shift+KeyG");
  await page.keyboard.press("Shift+Digit4");
  const normalCursor = file.locator(".cm-vimCursorLayer .cm-cursor-primary");
  await expect(normalCursor).toHaveText("e");
  await page.keyboard.press("v");
  const visualCursor = highlightedLine.locator(".cm-buffer-visual-line-end-cursor");
  const cursorCharacter = visualCursor.getByText("e", { exact: true });
  await expect(visualCursor).toHaveCSS("background-color", "rgb(71, 83, 214)");
  await expect(cursorCharacter).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(highlightedLine.getByText("tru", { exact: true })).toHaveCSS("color", syntaxColor);
  await capture(page, "TypeScript の構文強調がある行末で最後の文字を選択");

  const treeBuffer = tree.getByRole("listbox");
  await treeBuffer.focus();
  await expect(treeBuffer).toBeFocused();
  await expect(cursorCharacter).toHaveCSS("color", syntaxColor);
  await expect(visualCursor).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(highlightedLine.locator(".cm-buffer-visual-selection")).toHaveCSS(
    "background-color",
    "rgb(221, 225, 255)",
  );
  await contents.focus();
  await page.keyboard.press("Escape");

  await page.keyboard.press("Space");
  await page.keyboard.press("/");
  const command = page.getByRole("textbox", { name: "コマンド", exact: true });
  await expect(command).toBeFocused();
  await page.keyboard.type("reserve");
  await page.keyboard.press("Enter");

  const results = page.getByRole("region", { name: "ファイルの中身を検索", exact: true });
  await expect(results.getByRole("listbox")).toBeFocused();
  await expect(results.getByText(/src\/confirm\.ts:5:/)).toBeInViewport();
  await capture(page, "reserve が一致した検索結果");

  await page.keyboard.press("j");
  await page.keyboard.press("Enter");
  await expect(contents).toBeFocused();
  const cursor = file.locator(".cm-line.cm-activeLine");
  await expect(cursor).toHaveText(matchLine);
  await expect(cursor).toBeInViewport();
  await capture(page, "検索で一致した5行目にカーソルがあるファイル");
});

test("Markdown のファイルの Mermaid の図を描き、図の中の HTML は要素にせず、縦に長い図はウィンドウに収めてモーダルで読む", async ({
  page,
  fileConversation,
}) => {
  const home = process.env.SUKUNA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  const steps = Array.from({ length: 26 }, (_, index) => `S${index}[手順 ${index + 1}]`);
  writeFileSync(
    join(home, fileConversation, "DIAGRAM.md"),
    [
      "# 引き当ての流れ",
      "",
      "```mermaid",
      "graph TD",
      '  A["<img src=x onerror=window.mermaidInjected=1>"] --> B[引き当て]',
      "```",
      "",
      "```mermaid",
      "graph TD",
      ...steps.slice(1).map((step, index) => `  ${steps[index]} --> ${step}`),
      "```",
      "",
    ].join("\n"),
  );

  await page.goto(`/conversations/${fileConversation}/file?path=DIAGRAM.md&line=4`);
  const diagrams = page.locator(".md-mermaid img");
  await expect(diagrams).toHaveCount(2);
  const svgMarkup = async (image: ReturnType<typeof diagrams.nth>) =>
    decodeURIComponent(((await image.getAttribute("src")) ?? "").split(",")[1] ?? "");
  const svgText = async (image: ReturnType<typeof diagrams.nth>) =>
    page.evaluate(
      (markup) =>
        new DOMParser().parseFromString(markup, "image/svg+xml").documentElement.textContent ?? "",
      await svgMarkup(image),
    );
  const diagram = diagrams.first();
  await expect(diagram).toBeVisible();
  await expect.poll(() => svgText(diagram)).toContain("引き当て");
  await expect.poll(() => svgMarkup(diagram)).not.toContain("<img");
  await capture(page, "Markdown のファイルに描いた Mermaid の図");

  await expect(page.locator(".markdown-body img")).toHaveCount(2);
  expect(await page.evaluate(() => "mermaidInjected" in window)).toBe(false);

  const tall = diagrams.nth(1);
  await expect.poll(() => svgText(tall)).toContain("手順 26");
  const inline = () =>
    tall.evaluate((image: HTMLImageElement) => {
      const box = image.getBoundingClientRect();
      const window = image.closest(".cm-scroller")!.clientHeight;
      const { naturalWidth: width, naturalHeight: height } = image;
      return {
        fits: box.height <= window / 2 + 0.5,
        reaches: Math.abs(box.height - window / 2) < 1,
        ratio: Math.abs(box.width / box.height - width / height) < 0.01,
        shrunk: box.height < height,
      };
    });
  const fitted = { fits: true, reaches: true, ratio: true, shrunk: true };
  expect(await inline()).toEqual(fitted);
  await tall.scrollIntoViewIfNeeded();
  await capture(page, "縦に長い図をウィンドウの高さの半分に縮めた表示");
  await page.setViewportSize({ width: 1440, height: 600 });
  await expect.poll(inline).toEqual(fitted);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(inline).toEqual(fitted);

  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName("図 1 / 2");
  const small = dialog.getByRole("img", { name: "図 1 / 2" });
  await expect
    .poll(() =>
      small.evaluate((image: HTMLImageElement) => {
        const box = image.getBoundingClientRect();
        return {
          enlarged: image.naturalWidth > 0 && box.width > image.naturalWidth,
          ratio: Math.abs(box.width / box.height - image.naturalWidth / image.naturalHeight) < 0.01,
        };
      }),
    )
    .toEqual({ enlarged: true, ratio: true });
  await capture(page, "画面に収まる図をモーダルで拡大");

  await page.keyboard.press("L");
  await expect(dialog).toHaveAccessibleName("図 2 / 2");
  const scrolled = dialog.getByRole("img", { name: "図 2 / 2" });
  const natural = () =>
    scrolled.evaluate((image: HTMLImageElement) => {
      const box = image.getBoundingClientRect();
      return {
        natural: image.naturalHeight > 0 && box.height === image.naturalHeight,
        moved: image.parentElement!.scrollTop > 0,
      };
    });
  await expect.poll(natural).toEqual({ natural: true, moved: false });
  await capture(page, "画面に収まらない図を元の大きさでモーダルに表示");
  await page.keyboard.press("j");
  await expect.poll(natural).toEqual({ natural: true, moved: true });
});

test("（US-077）PC の Markdown ファイルで行や文字を選んでも表示は整えたままで、コピーすると選んだ範囲の原文を写せる", async ({
  page,
  context,
  baseURL,
  fileConversation,
}) => {
  const home = process.env.SUKUNA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL });
  const url = "https://example.com/manuals/inventory/reservation/very/long/path/to/the/guide";
  writeFileSync(
    join(home, fileConversation, "NOTES.md"),
    [
      "# 在庫のメモ",
      "",
      "- alpha **beta** gamma delta",
      `- see [guide](${url}) now`,
      "- **bold** words here too",
      "- last **item**",
      "",
      "plain words for the column check",
      "",
    ].join("\n"),
  );

  await page.goto(`/conversations/${fileConversation}/file?path=NOTES.md&line=3`);
  const file = page.getByRole("region", { name: /^NOTES\.md\b/ });
  await expect(file.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
  const lineText = async (index: number) =>
    (await file.locator(`[data-source-line="${index}"]`).allTextContents()).join("");
  const cursor = file.locator(".cm-vimCursorLayer .cm-cursor-primary");
  const cursorX = async () => (await cursor.boundingBox())!.x;
  await expect.poll(() => lineText(2)).toBe("alpha **beta** gamma delta");
  await expect.poll(() => lineText(3)).toBe(`see [guide](${url}) now`);
  await expect.poll(() => lineText(4)).toBe("**bold** words here too");
  await expect.poll(() => file.locator(".cm-md-raw").count()).toBe(0);
  await capture(
    page,
    "Normal モードのカーソルの行も整えて出し、リンクを原文で表示した Markdown のファイル",
  );

  await page.keyboard.press("/");
  await page.keyboard.insertText("alpha");
  await page.keyboard.press("Enter");
  await expect(cursor).toHaveAttribute("data-char", "a");
  const start = await cursorX();
  const width = (await cursor.boundingBox())!.width;
  await page.keyboard.press("j");
  expect(Math.abs((await cursorX()) - start)).toBeLessThan(width);
  await page.keyboard.press("k");
  await expect(cursor).toHaveAttribute("data-char", "a");
  expect(Math.abs((await cursorX()) - start)).toBeLessThan(width);

  await page.keyboard.press("v");
  await page.keyboard.press("j");
  await page.keyboard.press("Shift+Digit4");
  await expect.poll(() => file.locator(".md-selected").count()).toBeGreaterThan(0);
  await expect.poll(() => file.locator(".cm-md-raw").count()).toBe(0);
  expect(await lineText(2)).toBe("alpha **beta** gamma delta");
  expect(await lineText(3)).toBe(`see [guide](${url}) now`);
  await expect(file.locator("strong").filter({ hasText: "beta" })).toBeVisible();
  await expect
    .poll(async () => (await file.locator(".md-selected").allTextContents()).join(""))
    .toContain(`[guide](${url})`);
  await capture(page, "v で行の途中から次の行まで選んでも整えた表示のままの Markdown ファイル");

  await page.keyboard.press("y");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(`alpha **beta** gamma delta\n- see [guide](${url}) now`);
  await page.keyboard.press("Escape");
  await expect.poll(() => file.locator(".md-selected").count()).toBe(0);
  expect(await lineText(2)).toBe("alpha **beta** gamma delta");
  await expect(file.locator("strong").filter({ hasText: "beta" })).toBeVisible();
  await capture(page, "Esc で選択を抜いて選択色が消えた状態");
});

test("（US-024）PC の Markdown のバッファで、行を選んで j を押しても画面内に入る行へ移るときはスクロールせず、画面外の行へ移るときは最小限だけスクロールして選択した行が見える", async ({
  page,
  fileConversation,
}) => {
  const home = process.env.SUKUNA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  writeFileSync(
    join(home, fileConversation, "LONG.md"),
    Array.from({ length: 120 }, (_, index) => `- 行 ${String(index).padStart(3, "0")}`).join("\n"),
  );
  await page.goto(`/conversations/${fileConversation}/file?path=LONG.md&line=1`);
  const file = page.getByRole("region", { name: /^LONG\.md\b/ });
  const buffer = file.getByRole("textbox", { name: "バッファ", exact: true });
  await expect(buffer).toBeFocused();
  const scroller = file.locator(".html-buffer-scroll");
  const scrollTop = () => scroller.evaluate((element) => element.scrollTop);
  const initial = await scrollTop();

  await page.keyboard.press("Shift+KeyV");
  await page.keyboard.press("j");
  expect(await scrollTop()).toBe(initial);

  await page.keyboard.press("6");
  await page.keyboard.press("0");
  await page.keyboard.press("j");
  await expect.poll(scrollTop).toBeGreaterThan(initial);
  const cursorLine = file.locator('[data-cursor-line="true"]').first();
  await expect(cursorLine).toBeVisible();
  const geometry = await page.evaluate(() => {
    const line = document.querySelector<HTMLElement>('[data-cursor-line="true"]')!;
    const scroll = document.querySelector<HTMLElement>(".html-buffer-scroll")!;
    return {
      line: line.getBoundingClientRect().toJSON(),
      scroll: scroll.getBoundingClientRect().toJSON(),
      text: line.textContent,
    };
  });
  expect(geometry.text).toContain("行 061");
  expect(geometry.line.top).toBeGreaterThanOrEqual(geometry.scroll.top);
  expect(geometry.scroll.bottom - geometry.line.bottom).toBeGreaterThanOrEqual(0);
  expect(geometry.scroll.bottom - geometry.line.bottom).toBeLessThanOrEqual(8);
  await capture(
    page,
    "行選択のまま画面外の行へ j で移り、選択した行が見える所まで最小限にスクロールした状態",
  );
});
