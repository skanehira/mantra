import { ulid } from "ulid";
import { expect, test as base, type Locator } from "@playwright/test";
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
    const home = process.env.MANTRA_E2E_HOME;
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
  const conversation = page.getByRole("region", { name: title, exact: true });
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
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
  const home = process.env.MANTRA_E2E_HOME;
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
  const diagram = page.locator(".cm-mermaid svg").first();
  await expect(diagram).toBeVisible();
  await expect(diagram).toContainText("引き当て");
  await capture(page, "Markdown のファイルに描いた Mermaid の図");

  await expect(page.locator(".cm-mermaid img")).toHaveCount(0);
  expect(await page.evaluate(() => "mermaidInjected" in window)).toBe(false);

  const tall = page.locator(".cm-mermaid svg").nth(1);
  await expect(tall).toContainText("手順 26");
  const inline = () =>
    tall.evaluate((svg: SVGSVGElement) => {
      const box = svg.getBoundingClientRect();
      const window = svg.closest(".cm-scroller")!.clientHeight;
      const { width, height } = svg.viewBox.baseVal;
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

  await page.keyboard.press("Control+l");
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

test("（US-077）Markdown のファイルを v で選ぶと、選択がかかる行だけが記号を含むソースの文字で表示され、Esc で選択を抜けると整えた表示に戻る", async ({
  page,
  fileConversation,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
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
      "1. first step",
      "2. second step",
      "",
    ].join("\n"),
  );

  await page.goto(`/conversations/${fileConversation}/file?path=NOTES.md&line=3`);
  const file = page.getByRole("region", { name: /^NOTES\.md\b/ });
  await expect(file.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
  const line = (index: number) => file.locator(".cm-line").nth(index);
  const cursor = file.locator(".cm-vimCursorLayer .cm-cursor-primary");
  const cursorX = async () => (await cursor.boundingBox())!.x;
  await expect(line(2)).not.toContainText("**");
  for (const key of ["w", "w", "w"]) await page.keyboard.press(key);
  await expect(cursor).toHaveText("g");
  const start = await cursorX();
  await capture(page, "Normal モードのカーソルの行も整えて出した Markdown のファイル");

  await page.keyboard.press("j");
  await expect(cursor).toHaveText("o");
  await expect(line(3)).not.toContainText(url);
  expect(Math.abs((await cursorX()) - start)).toBeLessThan(1);
  await page.keyboard.press("j");
  await expect(cursor).toHaveText("h");
  expect(Math.abs((await cursorX()) - start)).toBeLessThan(1);
  for (const key of ["j", "j", "j"]) await page.keyboard.press(key);
  await expect(file.locator(".cm-line.cm-activeLine")).toHaveText(
    "plain words for the column check",
  );
  const width = (await cursor.boundingBox())!.width;
  expect(Math.abs((await cursorX()) - start)).toBeLessThan(width);
  for (const key of ["k", "k", "k", "k", "k"]) await page.keyboard.press(key);
  await expect(cursor).toHaveText("g");
  expect(Math.abs((await cursorX()) - start)).toBeLessThan(1);

  for (const key of ["5", "j", "h", "l"]) await page.keyboard.press(key);
  await expect(file.locator(".cm-line.cm-activeLine")).toHaveText(
    "plain words for the column check",
  );
  const plain = await cursorX();
  for (const key of ["4", "k"]) await page.keyboard.press(key);
  await expect(file.locator(".cm-line.cm-activeLine")).toHaveText("see guide now");
  expect(Math.abs((await cursorX()) - plain)).toBeLessThan(width);
  await page.keyboard.press("k");

  await page.keyboard.press("j");
  await page.keyboard.press("v");
  await page.keyboard.press("j");
  await expect(line(3)).toContainText(`[guide](${url})`);
  await expect(line(4)).toContainText("**bold**");
  await expect(line(2)).not.toContainText("**");
  await expect(line(5)).not.toContainText("**");
  await capture(page, "v で 2 行を選び、選択がかかる行だけに記号と URL が出た状態");

  await page.keyboard.press("Escape");
  await expect(line(3)).not.toContainText(url);
  await expect(line(4)).not.toContainText("**");
  await capture(page, "Esc で選択を抜けて整えた表示に戻った状態");

  for (const key of ["k", "0", "w", "w"]) await page.keyboard.press(key);
  await expect(line(3)).toContainText(`[guide](${url})`);
  await capture(page, "カーソルの下のリンクだけを原文で出した状態");

  for (const key of ["7", "j", "0"]) await page.keyboard.press(key);
  const marker = line(10).locator(".cm-file-marker");
  const covered = marker.locator(".cm-file-mark-cursor");
  await expect(covered).toHaveText("2.");
  await expect(cursor).toBeHidden();
  const box = (await marker.boundingBox())!;
  const mark = (await covered.boundingBox())!;
  expect(mark.x).toBeGreaterThan(box.x);
  expect(mark.x + mark.width).toBeLessThanOrEqual(box.x + box.width);
  await capture(page, "番号付きリストの印の上のカーソル");
});

test("（US-077）Markdown のファイルの長い行はウィンドウの幅で折り返し、横スクロールせずに表とコードの箱がウィンドウに収まる", async ({
  page,
  fileConversation,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  const paragraph =
    "長い段落の行はウィンドウの幅に収まらないときに折り返される必要があります。日本語の文章を続けて、右端ではみ出さずに次の行へ折り返されることを確かめます。さらに文章を足して、ウィンドウの幅より確実に長くします。";
  const code =
    "const veryLongLineInsideTheCodeBlock = 'this code block line is long enough that it must wrap inside the gray box instead of widening the scroller past the window edge, and it keeps going so that the line is wider than the whole window and has to wrap onto the next line inside the box';";
  writeFileSync(
    join(home, fileConversation, "WRAP.md"),
    [
      paragraph,
      "",
      "| 列 A | 列 B | 列 C | 列 D | 列 E | 列 F |",
      "| --- | --- | --- | --- | --- | --- |",
      "| 左のセルの内容がとても長い場合はどうなるでしょうか | 中央のセル | 右のセル | 値 1 | 値 2 | 値 3 |",
      "",
      "```",
      code,
      "```",
      "",
    ].join("\n"),
  );

  await page.goto(`/conversations/${fileConversation}/file?path=WRAP.md&line=1`);
  const file = page.getByRole("region", { name: /^WRAP\.md\b/ });
  await expect(file.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
  const metrics = await file.locator(".cm-scroller").evaluate((scroller) => {
    const lines = [...scroller.querySelectorAll<HTMLElement>(".cm-line")];
    const cells = [...scroller.querySelectorAll<HTMLElement>(".cm-file-table-cell")];
    const box = scroller.getBoundingClientRect();
    const lineHeight = (line: HTMLElement) =>
      Number.parseFloat(getComputedStyle(line).lineHeight) || line.getBoundingClientRect().height;
    return {
      scrollWidth: scroller.scrollWidth,
      clientWidth: scroller.clientWidth,
      boxRight: box.right,
      paragraphRatio: lines[0].getBoundingClientRect().height / lineHeight(lines[0]),
      codeRatio:
        lines.find((line) => line.classList.contains("cm-file-code-line"))!.getBoundingClientRect()
          .height / lineHeight(lines.find((line) => line.classList.contains("cm-file-code-line"))!),
      maxRight: Math.max(...[...lines, ...cells].map((node) => node.getBoundingClientRect().right)),
    };
  });
  expect(metrics.scrollWidth).toBe(metrics.clientWidth);
  expect(metrics.paragraphRatio).toBeGreaterThan(1.5);
  expect(metrics.codeRatio).toBeGreaterThan(1.2);
  expect(metrics.maxRight).toBeLessThanOrEqual(metrics.boxRight);
  await capture(page, "長い段落と表とコードの行がウィンドウの幅で折り返した Markdown のファイル");
});

test("（US-077）Markdown のファイルの表示では、リストの中のコードの囲みと見出しの印が本文の大きさに揃い、ブロックの間の余白の引用の線が行の線と揃う", async ({
  page,
  fileConversation,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  writeFileSync(
    join(home, fileConversation, "CODE.md"),
    [
      "3. `fixed.py` は名前を取り出します。",
      "   ```",
      '   {"contentBlockDelta": {"delta": {"text": "x"}}}',
      "   ```",
      "",
      "- 項目",
      "",
      "      indented",
      "",
      "- # 項目の見出し",
      "",
      "> 引用1",
      ">",
      "> 引用2",
      "",
      "# 見出し",
      "",
    ].join("\n"),
  );

  await page.goto(`/conversations/${fileConversation}/file?path=CODE.md&line=1`);
  const file = page.getByRole("region", { name: /^CODE\.md\b/ });
  await expect(file.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
  const measured = await file.locator(".cm-content").evaluate((content) => {
    const lines = [...content.querySelectorAll<HTMLElement>(".cm-line")];
    const px = (value: string) => Number.parseFloat(value);
    const boxLeft = (line: HTMLElement) => px(getComputedStyle(line, "::before").left);
    const paddingLeft = (line: HTMLElement) => px(getComputedStyle(line).paddingLeft);
    const pad = lines.find((line) => line.classList.contains("cm-file-code-pad-top"))!;
    const code = lines.find((line) => line.textContent?.includes("contentBlockDelta"))!;
    const indented = lines.find((line) => line.textContent === "indented")!;
    const listHeading = lines.find((line) => line.textContent === "項目の見出し")!;
    const heading = lines.find((line) => line.textContent === "見出し")!;
    const quote = lines.find((line) => line.textContent === "引用1")!;
    const margin = [...content.querySelectorAll<HTMLElement>(".cm-file-margin")].find(
      (element) => element.style.backgroundImage !== "",
    )!;
    return {
      pad: { boxLeft: boxLeft(pad), paddingLeft: paddingLeft(pad) },
      code: {
        boxLeft: boxLeft(code),
        paddingLeft: paddingLeft(code),
        fontSize: getComputedStyle(code).fontSize,
      },
      indented: { boxLeft: boxLeft(indented), paddingLeft: paddingLeft(indented) },
      listHeading: {
        paddingLeft: paddingLeft(listHeading),
        underlineLeft: px(getComputedStyle(listHeading, "::after").left),
        markerWidth: px(getComputedStyle(listHeading.querySelector(".cm-file-marker")!).width),
      },
      headingFontSize: getComputedStyle(heading).fontSize,
      margin: {
        height: px(getComputedStyle(margin).height),
        barLeft: px(getComputedStyle(margin).backgroundPosition.split(" ")[0]),
        barWidth: px(getComputedStyle(margin).backgroundSize.split(" ")[0]),
      },
      quote: {
        barLeft: px(getComputedStyle(quote).backgroundPosition.split(" ")[0]),
        barWidth: px(getComputedStyle(quote).backgroundSize.split(" ")[0]),
      },
    };
  });
  expect(measured).toEqual({
    pad: { boxLeft: 34, paddingLeft: 34 },
    code: { boxLeft: 34, paddingLeft: 50, fontSize: "11.05px" },
    indented: { boxLeft: 34, paddingLeft: 50 },
    listHeading: { paddingLeft: 34, underlineLeft: 34, markerWidth: 26 },
    headingFontSize: "26px",
    margin: { height: 13, barLeft: 8, barWidth: 3.25 },
    quote: { barLeft: 8, barWidth: 3.25 },
  });
  await capture(page, "Markdown のファイルの表示のコードの囲みと余白の引用の線");
});

test("（US-077）PC の部品のウィンドウの Markdown のリストの印とタスクのチェックボックスは、ファイルの表示と同じ位置に揃う。見出しの行でも本文の行でも同じ", async ({
  page,
  request,
  fileConversation,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  const markdown = [
    "- # 見出しの項目",
    "- 通常の項目",
    "",
    "*     code行の項目",
    "",
    "+ ```",
    "  フェンスの項目",
    "  ```",
    "",
    "- | 表の項目 |",
    "  | --- |",
    "  | セル |",
    "",
    "1. # 番号の見出し",
    "1. 通常の番号",
    "",
    "- [ ] タスクの項目",
    "",
  ].join("\n");
  writeFileSync(join(home, fileConversation, "LIST.md"), markdown);
  const created = await request.post(`/api/conversations/${fileConversation}/stock`, {
    data: {
      kind: "instruction",
      text: markdown,
      quote: {
        kind: "conversation",
        mode: "line",
        text: "",
        start: { seq: 1, line: 0, col: 0 },
        end: { seq: 1, line: 0, col: 1 },
      },
    },
  });
  expect(created.status()).toBe(201);

  await page.goto(`/conversations/${fileConversation}/file?path=LIST.md&line=1`);
  const file = page.getByRole("region", { name: /^LIST\.md\b/ });
  await expect(file.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
  await expect(file.getByText("見出しの項目", { exact: true })).toBeVisible();
  await page.keyboard.press("Space");
  await page.keyboard.press("l");
  const stock = page.getByRole("region", { name: /^ストック: / });
  await expect(stock.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(stock.getByText("見出しの項目", { exact: true })).toBeVisible();
  await expect(stock.locator("[data-list-marker]")).toHaveCount(8);

  const measurements = (root: Locator, kind: "file" | "item") =>
    root.evaluate((element, kind) => {
      const items = [
        { name: "見出しの箇条書き", text: "見出しの項目", mark: "bullet", measure: "baseline" },
        { name: "本文の箇条書き", text: "通常の項目", mark: "bullet", measure: "baseline" },
        { name: "字下げコード", text: "code行の項目", mark: "bullet", measure: "baseline" },
        { name: "フェンスコード", text: "フェンスの項目", mark: "bullet", measure: "pad" },
        { name: "表", text: "表の項目", mark: "bullet", measure: "baseline" },
        { name: "見出しの番号", text: "番号の見出し", mark: "number", measure: "baseline" },
        { name: "本文の番号", text: "通常の番号", mark: "number", measure: "baseline" },
        { name: "タスク", text: "タスクの項目", mark: "checkbox", measure: "baseline" },
      ] as const;
      const findText = (text: string) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (node.textContent?.trim() === text) return node as Text;
        }
        throw new Error(`文字が見つかりません: ${text}`);
      };
      const center = (rect: DOMRect) => (rect.top + rect.bottom) / 2;
      const baselineOf = (container: Element) => {
        const probe = document.createElement("span");
        probe.style.cssText = "display:inline-block;width:0;height:0;vertical-align:baseline";
        container.appendChild(probe);
        const baseline = probe.getBoundingClientRect().bottom;
        probe.remove();
        return baseline;
      };
      return items.map(({ name, text, mark, measure }) => {
        const node = findText(text);
        const line = node.parentElement!.closest(kind === "file" ? ".cm-line" : "li")!;
        let firstLine = line;
        if (kind === "file") {
          let current: Element | null = line;
          while (current && !current.querySelector(".cm-file-marker")) {
            current = current.previousElementSibling;
            if (current?.classList.contains("cm-line")) firstLine = current;
          }
          if (current) firstLine = current;
        }
        const markElement =
          mark === "checkbox"
            ? line.querySelector("input[type='checkbox']")
            : mark === "bullet"
              ? kind === "file"
                ? firstLine.querySelector(".cm-file-bullet")
                : line.querySelector("[data-list-marker] > span")
              : kind === "file"
                ? firstLine.querySelector(".cm-file-marker")
                : line.querySelector("[data-list-marker]");
        if (!markElement) throw new Error(`印が見つかりません: ${name} ${kind}`);
        const markCenter = center(markElement.getBoundingClientRect());
        const metric =
          measure === "pad"
            ? markCenter - firstLine.getBoundingClientRect().top
            : mark === "number"
              ? baselineOf(markElement) - baselineOf(node.parentElement!)
              : markCenter - baselineOf(node.parentElement!);
        return { name, metric };
      });
    }, kind);

  const shown = await measurements(file, "file");
  const item = await measurements(stock, "item");
  expect(
    shown.map((entry, index) => ({
      name: entry.name,
      aligned: Math.abs(entry.metric - item[index]!.metric) <= 1.5,
    })),
  ).toEqual(shown.map((entry) => ({ name: entry.name, aligned: true })));
  await capture(
    page,
    "ファイルの表示とストックの 1 件の表示で、リストの印とチェックボックスが同じ位置に並ぶ",
  );
});

test("ファイルを ?line=N で開くと、指定した行が画面の内側に収まる", async ({
  page,
  fileConversation,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  writeFileSync(
    join(home, fileConversation, "long.md"),
    Array.from(
      { length: 1200 },
      (_, index) =>
        `これは ${index + 1} 行目の長い文章です。日本語の文章を入れて、折り返しで行の高さが変わるようにしています。`,
    ).join("\n"),
  );
  await page.goto(`/conversations/${fileConversation}/file?path=long.md&line=1000`);
  const file = page.getByRole("region", { name: /^long\.md\b/ });
  await expect(file.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
  await expect
    .poll(() =>
      file.evaluate((region) => {
        const scroller = region.querySelector<HTMLElement>(".cm-scroller");
        const active = region.querySelector<HTMLElement>(".cm-activeLine");
        if (!scroller || !active) return null;
        const rect = scroller.getBoundingClientRect();
        const activeRect = active.getBoundingClientRect();
        return {
          line: active.textContent?.slice(0, 8),
          inside: activeRect.top >= rect.top - 1 && activeRect.bottom <= rect.bottom + 8,
        };
      }),
    )
    .toEqual({ line: "これは 1000", inside: true });
});

test("?line=N で開いたファイルをスクロールしてから開き直すと、前回の先頭に見えていた行が戻る", async ({
  page,
  fileConversation,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  writeFileSync(
    join(home, fileConversation, "long.md"),
    Array.from(
      { length: 1200 },
      (_, index) =>
        `これは ${index + 1} 行目の長い文章です。日本語の文章を入れて、折り返しで行の高さが変わるようにしています。`,
    ).join("\n"),
  );
  const url = `/conversations/${fileConversation}/file?path=long.md&line=1000`;
  await page.goto(url);
  const file = page.getByRole("region", { name: /^long\.md\b/ });
  await expect(file.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
  await page.keyboard.press("Shift+KeyG");
  const activeTop = () =>
    file.evaluate((region) => {
      const scroller = region.querySelector<HTMLElement>(".cm-scroller");
      const active = region.querySelector<HTMLElement>(".cm-activeLine");
      if (!scroller || !active) return null;
      const rect = scroller.getBoundingClientRect();
      const activeRect = active.getBoundingClientRect();
      return {
        line: active.textContent?.slice(0, 8),
        top: Math.round(activeRect.top - rect.top),
      };
    });
  await expect.poll(async () => ((await activeTop())?.top ?? -1) > 0).toBe(true);
  const before = (await activeTop())!;
  await page.goto(`/conversations/${fileConversation}`);
  await page.goto(url);
  await expect(file.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
  await expect.poll(async () => (await activeTop())?.line).toBe(before.line);
  const after = (await activeTop())!;
  expect(Math.abs(after.top - before.top)).toBeLessThanOrEqual(40);
});
