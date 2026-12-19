import { expect, test, type Locator } from "@playwright/test";
import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capture } from "./evidence";
import { expectTailShown, tailState } from "./tail-visibility";

const PAINT_COLORS = ["surface", "raised", "line", "sel", "accent", "search"] as const;
type PaintColor = (typeof PAINT_COLORS)[number];
type PaintColumn = number | "after-text" | "right";

type PaintLine = { buffer: Locator; text: string };

async function paintedBackgrounds(line: PaintLine, columns: PaintColumn[]) {
  const { xs, box } = await line.buffer.evaluate(
    (root, { text, columns }) => {
      const spans = Array.from(root.querySelectorAll<HTMLElement>("[data-source-line]"));
      const groups = new Map<string, HTMLElement[]>();
      for (const span of spans) {
        const key = span.dataset.sourceLine!;
        const group = groups.get(key) ?? [];
        group.push(span);
        groups.set(key, group);
      }
      const elements = [...groups.values()].find(
        (group) =>
          group
            .map((span) => span.textContent ?? "")
            .join("")
            .trimEnd() === text,
      );
      if (!elements) throw new Error(`行が見つかりません: ${text}`);
      const rects = elements.map((element) => element.getBoundingClientRect());
      const left = Math.min(...rects.map((rect) => rect.left));
      const right = Math.max(...rects.map((rect) => rect.right));
      const top = Math.min(...rects.map((rect) => rect.top));
      const bottom = Math.max(...rects.map((rect) => rect.bottom));
      const row = { left, right, top, bottom, width: right - left, height: bottom - top };
      const walker = document.createTreeWalker(elements[0]!.parentElement!, NodeFilter.SHOW_TEXT);
      const textNodes: Text[] = [];
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if (elements.some((element) => element.contains(node))) textNodes.push(node);
      }
      const range = document.createRange();
      const xs = columns.map((column) => {
        if (column === "right") return Math.floor(row.width - 6);
        if (column === "after-text") {
          for (const element of elements) range.selectNodeContents(element);
          return Math.floor(row.right - row.left + 2);
        }
        let offset = column;
        for (const node of textNodes) {
          const length = node.length;
          if (offset < length) {
            range.setStart(node, offset);
            range.setEnd(node, offset + 1);
            const { left, width } = range.getBoundingClientRect();
            return Math.floor(left - row.left + width / 2);
          }
          offset -= length;
        }
        throw new Error(`No character at column ${column}`);
      });
      const widest = Math.max(row.width, ...xs.filter((x) => Number.isFinite(x)).map((x) => x + 8));
      return {
        xs,
        box: { x: row.left, y: row.top, width: widest, height: row.height },
      };
    },
    { text: line.text, columns },
  );
  const png = (await line.buffer.page().screenshot({ clip: box, scale: "css" })).toString("base64");
  return line.buffer.page().evaluate(
    async ({ png, xs, colors }) => {
      const bytes = Uint8Array.from(atob(png), (character) => character.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      const theme = getComputedStyle(document.documentElement);
      const codes = colors.map((name) =>
        name === "search"
          ? 0xffffab
          : Number.parseInt(theme.getPropertyValue(`--color-${name}`).trim().slice(1), 16),
      );
      return xs.map((x) => {
        const pixels = ctx.getImageData(x, 0, 1, bitmap.height).data;
        const counts = codes.map(() => 0);
        for (let i = 0; i < pixels.length; i += 4) {
          const code = pixels[i] * 65_536 + pixels[i + 1] * 256 + pixels[i + 2];
          const match = codes.indexOf(code);
          if (match >= 0) counts[match]++;
        }
        const largest = Math.max(...counts);
        return largest > 0 ? colors[counts.indexOf(largest)] : "other";
      });
    },
    { png, xs, colors: PAINT_COLORS },
  );
}

async function expectPaint(line: PaintLine, columns: PaintColumn[], colors: PaintColor[]) {
  await expect.poll(() => paintedBackgrounds(line, columns)).toEqual(colors);
}

test("選んだ箇所をストックして見直し、送ってスレッドを終える", async ({ page, request }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const response = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(response).toBeOK();
  const { conversation } = (await response.json()) as { conversation: { id: string } };
  const press = async (...keys: string[]) => {
    for (const key of keys) await page.keyboard.press(key);
  };
  const enterPrompt = async (label: string, text: string) => {
    await expect(page.getByRole("textbox", { name: label, exact: true })).toBeFocused();
    await page.keyboard.insertText(text);
    await press("Escape", "Enter");
  };

  await page.goto(`/conversations/${conversation.id}`);
  const main = page.getByRole("region", { name: /^会話: / });
  const mainBuffer = main.getByRole("textbox", { name: "バッファ", exact: true });
  const marks = main.locator(".cm-gutter");
  await expect(mainBuffer).toBeFocused();
  await press("i");
  await enterPrompt("指示", "ストックの確認を始める");
  await expect(main.getByText("結果を返します。", { exact: true })).toBeVisible();

  const cursorLayer = main.locator(".cm-vimCursorLayer");
  const cursor = cursorLayer.locator(".cm-cursor-primary");
  const firstReply = { buffer: mainBuffer, text: "在庫を記録します。" };
  const secondReply = { buffer: mainBuffer, text: "期限を検査します。" };
  const lastReply = { buffer: mainBuffer, text: "結果を返します。" };
  const instruction = { buffer: mainBuffer, text: "ストックの確認を始める" };
  const charFont = async (line: PaintLine, index: number) =>
    main.evaluate(
      (root, { text, index }) => {
        const spans = Array.from(root.querySelectorAll<HTMLElement>("[data-source-line]"));
        const groups = new Map<string, HTMLElement[]>();
        for (const span of spans) {
          const key = span.dataset.sourceLine!;
          const group = groups.get(key) ?? [];
          group.push(span);
          groups.set(key, group);
        }
        const elements = [...groups.values()].find(
          (group) =>
            group
              .map((span) => span.textContent ?? "")
              .join("")
              .trimEnd() === text,
        );
        if (!elements) throw new Error(`行が見つかりません: ${text}`);
        const nodes: Text[] = [];
        const walker = document.createTreeWalker(elements[0]!.parentElement!, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const node = walker.currentNode as Text;
          if (elements.some((element) => element.contains(node))) nodes.push(node);
        }
        let offset = index;
        for (const node of nodes) {
          if (offset < node.data.length) {
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + 1);
            const box = range.getBoundingClientRect();
            const style = getComputedStyle(node.parentElement!);
            return {
              box: {
                left: box.left,
                right: box.right,
                top: box.top,
                width: box.width,
                height: box.height,
              },
              font: {
                fontFamily: style.fontFamily,
                fontSize: style.fontSize,
                fontWeight: style.fontWeight,
                fontStyle: style.fontStyle,
              },
            };
          }
          offset -= node.data.length;
        }
        throw new Error(`列が見つかりません: ${index}`);
      },
      { text: line.text, index },
    );
  const box = (rect: { left: number; right: number; top: number; width: number; height: number }) =>
    rect;
  const expectCursorMatches = async (line: PaintLine, index: number) => {
    const character = await charFont(line, index);
    const actual = await cursor.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        box: {
          left: box.left,
          right: box.right,
          top: box.top,
          width: box.width,
          height: box.height,
        },
        font: {
          fontFamily: style.fontFamily,
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          fontStyle: style.fontStyle,
        },
        lineHeight: Number.parseFloat(style.lineHeight),
      };
    });
    expect(Math.abs(actual.box.left - character.box.left)).toBeLessThanOrEqual(1);
    expect(Math.abs(actual.box.top - character.box.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(actual.box.width - character.box.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(actual.box.height - character.box.height)).toBeLessThanOrEqual(1);
    expect(actual.font).toEqual(character.font);
    expect(Math.abs(actual.lineHeight - actual.box.height)).toBeLessThanOrEqual(1);
    return box(actual.box);
  };
  await press("Shift+KeyG", "k", "k", "0");
  await expectPaint(firstReply, [0, 1, "right"], ["accent", "raised", "raised"]);
  await press("l");
  await expectPaint(firstReply, [0, 1, "right"], ["raised", "accent", "raised"]);
  await expect(cursorLayer).toHaveCSS("animation-name", "none");
  await expectCursorMatches(firstReply, 1);
  await capture(page, "Normal モードで会話の本文にブロックカーソルを表示");

  await press("v");
  await expectPaint(firstReply, [0, 1, 2, "right"], ["surface", "accent", "surface", "surface"]);
  await press("l", "l");
  await expectPaint(
    firstReply,
    [0, 1, 2, 3, 4, "right"],
    ["surface", "sel", "sel", "accent", "surface", "surface"],
  );
  await expect(cursorLayer).toHaveCSS("animation-name", "none");
  await capture(page, "ビジュアルモードで同じ行の文字を選択");

  await press("h");
  await expectPaint(firstReply, [1, 2, 3], ["sel", "accent", "surface"]);
  await press("o");
  await expectPaint(firstReply, [1, 2, 3], ["accent", "sel", "surface"]);
  await press("o", "j");
  await expectPaint(
    firstReply,
    [0, 1, 8, "after-text", "right"],
    ["surface", "sel", "sel", "surface", "sel"],
  );
  await expectPaint(secondReply, [0, 2, 3, "right"], ["sel", "accent", "surface", "surface"]);
  await capture(page, "ビジュアルモードで会話の本文を複数行にまたがって選択");
  await press("k");
  await expectPaint(firstReply, [1, 2, 3], ["sel", "accent", "surface"]);
  await expectPaint(secondReply, [0], ["surface"]);
  await press("h", "h");
  await expectPaint(firstReply, [0, 1, 2], ["accent", "sel", "surface"]);
  await press("Escape", "l");
  await expectPaint(firstReply, [0, 1, 2, "right"], ["raised", "accent", "raised", "raised"]);
  await capture(page, "選択解除後に Normal モードでカーソルを移動");

  await press("Shift+Digit4");
  await expectPaint(firstReply, [7, 8, "after-text"], ["raised", "accent", "raised"]);
  await press("v");
  await expectPaint(firstReply, [7, 8, "after-text"], ["surface", "accent", "surface"]);
  await press("h", "o");
  await expectPaint(firstReply, [7, 8, "after-text"], ["sel", "accent", "surface"]);
  await capture(page, "行末の文字に選択端のカーソルを表示");
  await press("l");
  await expectPaint(firstReply, [7, 8, "after-text"], ["sel", "sel", "accent"]);
  const lastChar = await charFont(firstReply, 8);
  const lineEnd = await cursor.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { left: box.left, top: box.top, height: box.height, char: element.dataset.char };
  });
  expect(Math.abs(lineEnd.left - lastChar.box.right)).toBeLessThanOrEqual(1);
  expect(Math.abs(lineEnd.top - lastChar.box.top)).toBeLessThanOrEqual(1);
  expect(Math.abs(lineEnd.height - lastChar.box.height)).toBeLessThanOrEqual(1);
  expect(lineEnd.char).toBe(" ");
  await press("Escape");

  await press("Shift+KeyG", "Shift+Digit4");
  await expectPaint(lastReply, [6, 7, "after-text"], ["raised", "accent", "raised"]);
  await press("v");
  await expectPaint(lastReply, [6, 7, "after-text"], ["surface", "accent", "surface"]);
  await press("h", "o");
  await expectPaint(lastReply, [6, 7, "after-text"], ["sel", "accent", "surface"]);
  await capture(page, "会話の最終行の最後の文字にカーソルを表示");
  await press("Escape", "k", "k");

  await press("k", "0", "l");
  await press("v", "l", "l");
  await expectPaint(
    instruction,
    [0, 1, 2, 3, 4, "right"],
    ["raised", "sel", "sel", "accent", "raised", "raised"],
  );
  await capture(page, "背景色のある発言の文字を選択");
  await press("Control+BracketLeft");
  await expectPaint(instruction, [1, 3, "right"], ["line", "accent", "line"]);
  expect(errors).toEqual([]);

  await press("/");
  await page.keyboard.insertText("在庫を記録");
  await press("Enter", "l", "v", "l", "l");
  await expectPaint(firstReply, [0, 1, 2, 3, 4], ["search", "sel", "sel", "accent", "search"]);
  await capture(page, "検索した語の一部を選択");
  await press("Escape", "0");
  await press("Shift+KeyV", "j", "Space", "c");
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await expect(cursor).toBeHidden();
  await capture(page, "選択した箇所を引用した指示の入力欄");
  await enterPrompt("指示", "在庫は永続化してください");
  await expect(marks.getByText("!", { exact: true }).first()).toBeVisible();
  await expect(main.locator(".markdown-body .md-marked, .markdown-body [data-mark]")).toHaveCount(
    0,
  );
  const bandLines = await mainBuffer.evaluate((root) => {
    const groups = [...root.querySelectorAll<HTMLElement>(".cm-md-group")];
    const you = groups.filter((group) => group.classList.contains("cm-band-you"));
    return {
      lineBands: root.querySelectorAll(
        ".markdown-body .cm-line.cm-band-you, .markdown-body .cm-line.cm-band-ai",
      ).length,
      you: you.length,
      shadows: you.map((group) => getComputedStyle(group).boxShadow),
    };
  });
  expect(bandLines.lineBands).toBe(0);
  expect(bandLines.you).toBeGreaterThan(0);
  expect(bandLines.shadows.every((shadow) => shadow !== "none")).toBe(true);

  await press("j", "j", "Space", "q");
  await enterPrompt("質問", "期限の理由を教えて");
  await expect(marks.getByText("?", { exact: true })).toBeVisible();
  await press("Space", "l");
  const stock = page.getByRole("region", { name: /^ストック: / });
  await expect(stock.getByText(/在庫は永続化してください/).first()).toBeVisible();
  await expect(stock.getByText(/期限の理由を教えて/).first()).toBeVisible();
  await capture(page, "質問と指示を見直すストックの一覧");

  await press("Space", "s", "a");
  await expect(marks.getByText("»", { exact: true })).toBeVisible();
  const thread = page.getByRole("region", {
    name: "スレッド: 期限の理由を教えて",
    exact: true,
  });
  await expect(thread.getByText("30 分が予約の有効期限です。", { exact: true })).toBeVisible();
  await capture(page, "送った直後に右のウィンドウに開いた、引用と回答を表示した質問スレッド");

  await expect(thread.getByRole("button", { name: "確定事項をまとめて終える" })).toBeVisible();
  await press("2", "Enter");
  await expect(page.getByRole("textbox", { name: "確定事項", exact: true })).toBeFocused();
  await capture(page, "確定事項の案が入った入力欄");
  await press("Escape", "Enter");
  await expect(stock.getByText(/期限は 30 分に統一します/).first()).toBeVisible();
  await capture(page, "スレッドを終えて確定事項が入ったストックの一覧");

  await press("Space", "s", "a");
  await expect(main.getByText("期限は 30 分に統一します。", { exact: true })).toBeVisible();
  await expect(marks.getByText("✓", { exact: true })).toBeVisible();
  await capture(page, "確定事項を送った会話と終了したスレッドの印");
  expect(errors).toEqual([]);
});

test("（US-024）PC のバッファでコードブロックにカーソルを置いてもコードの地は消えず、ブロックカーソルはコードの書体と大きさに合う", async ({
  page,
  request,
}) => {
  const response = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(response).toBeOK();
  const { conversation } = (await response.json()) as { conversation: { id: string } };
  const press = async (...keys: string[]) => {
    for (const key of keys) await page.keyboard.press(key);
  };
  await page.goto(`/conversations/${conversation.id}`);
  const main = page.getByRole("region", { name: /^会話: / });
  const buffer = main.getByRole("textbox", { name: "バッファ", exact: true });
  await expect(buffer).toBeFocused();
  await press("i");
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.insertText("Markdown の見本を返して");
  await press("Escape", "Enter");
  const pre = buffer.locator("pre").filter({ hasText: "const a = 1;" });
  await expect(pre).toBeVisible();
  const inspect = () =>
    main.evaluate((root) => {
      const pre = root.querySelector<HTMLElement>(".markdown-body pre")!;
      const probe = document.createElement("div");
      probe.style.backgroundColor = "var(--color-ground)";
      document.body.append(probe);
      const ground = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const cursor = root.querySelector<HTMLElement>(".cm-vimCursorLayer .cm-cursor-primary");
      const activeElements = Array.from(
        pre.querySelectorAll<HTMLElement>("[data-cursor-line='true'], .cm-line.cm-activeLine"),
      );
      const active = activeElements[0] ?? null;
      const style = (element: HTMLElement) => {
        const computed = getComputedStyle(element);
        return {
          fontFamily: computed.fontFamily,
          fontSize: computed.fontSize,
          fontWeight: computed.fontWeight,
          fontStyle: computed.fontStyle,
        };
      };
      const cursorStyle = cursor ? getComputedStyle(cursor) : null;
      return {
        background: getComputedStyle(pre).backgroundColor,
        ground,
        activePre: pre.getAttribute("data-active-pre"),
        backgroundImage: getComputedStyle(pre).backgroundImage,
        activeText: activeElements.map((element) => element.textContent ?? "").join(""),
        cursorFont: cursor ? style(cursor) : null,
        codeFont: active ? style(active) : null,
        cursorHeight: cursor?.getBoundingClientRect().height ?? 0,
        cursorLineHeight: cursorStyle ? Number.parseFloat(cursorStyle.lineHeight) : 0,
      };
    });
  const before = await inspect();
  expect(before.background).toBe(before.ground);
  expect(before.activePre).toBeNull();
  await press("/");
  await page.keyboard.insertText("const a = 1");
  await press("Enter");
  await expect
    .poll(async () => (await main.locator('[data-cursor-line="true"]').allTextContents()).join(""))
    .toContain("const a = 1;");
  const after = await inspect();
  expect(after.background).toBe(after.ground);
  expect(after.activePre).toBe("true");
  expect(after.backgroundImage).toContain("linear-gradient");
  expect(after.activeText).toContain("const a = 1;");
  expect(after.cursorFont).toEqual(after.codeFont);
  expect(Math.abs(after.cursorHeight - after.cursorLineHeight)).toBeLessThanOrEqual(1);
  await capture(page, "コードブロックの行にカーソルを置いてもコードの地を保った会話");
});

test("（US-021）PC のスレッドの表示で、カーソルが最後に置ける行にあるあいだは、AI の書きかけや新しい発言が届くたびに末尾について行き、作業中の表示もボタンの段に隠れず見える", async ({
  page,
  request,
}) => {
  const created = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(created).toBeOK();
  const { conversation } = (await created.json()) as { conversation: { id: string } };
  const project = join(process.env.SUKUNA_E2E_HOME!, "shop-api");
  const answerGate = join(project, ".thread-answer");
  const growGate = join(project, ".thread-grow");
  const cleanup = () => {
    for (const path of [answerGate, growGate]) {
      try {
        unlinkSync(path);
      } catch {}
    }
  };
  cleanup();
  let threadId: string | undefined;
  const press = async (...keys: string[]) => {
    for (const key of keys) await page.keyboard.press(key);
  };
  const enterPrompt = async (label: string, text: string) => {
    await expect(page.getByRole("textbox", { name: label, exact: true })).toBeFocused();
    await page.keyboard.insertText(text);
    await press("Escape", "Enter");
  };
  try {
    await page.goto(`/conversations/${conversation.id}`);
    const main = page.getByRole("region", { name: /^会話: / });
    const mainBuffer = main.getByRole("textbox", { name: "バッファ", exact: true });
    await expect(mainBuffer).toBeFocused();
    await press("i");
    await enterPrompt("指示", "ストックの確認を始める");
    await expect(main.getByText("結果を返します。", { exact: true })).toBeVisible();

    await press("Shift+KeyG", "Space", "q");
    await enterPrompt("質問", "スレッドの長い答えを返して");
    await expect(main.locator(".cm-gutter").getByText("?", { exact: true })).toBeVisible();
    await press("Space", "s", "a");

    const thread = page.getByRole("region", {
      name: "スレッド: スレッドの長い答えを返して",
      exact: true,
    });
    const working = thread.getByLabel("作業中の状況");
    await expect(working).toBeVisible();
    writeFileSync(answerGate, "");
    await expect(thread.getByText("返事待ち", { exact: true })).toBeVisible();
    await thread.getByRole("textbox", { name: "バッファ", exact: true }).focus();
    await expect.poll(async () => (await tailState(thread))?.text ?? null).toBe("長い回答 60");
    await expect.poll(async () => (await tailState(thread))?.last ?? false).toBe(true);

    await press("i");
    await enterPrompt("返信", "末尾への追従を確かめて");
    await expect(working).toBeVisible();
    await expect(thread.getByText("書きかけの行", { exact: true }).first()).toBeVisible();
    await expect(working).toContainText("ツールを実行中");
    await expectTailShown(thread, working, "8");
    await capture(page, "長いスレッドの末尾で返信が書きかけられている状態");

    await page.setViewportSize({ width: 1280, height: 600 });
    await expectTailShown(thread, working, "8");
    await capture(page, "ウィンドウを小さくしてもスレッドの作業中の表示がボタンの段に隠れない状態");

    writeFileSync(growGate, "");
    await expectTailShown(thread, working, "最後の行");
    await capture(page, "新しい発言が届いてもスレッドの末尾について行く状態");

    const stock = await request.get(`/api/conversations/${conversation.id}/stock`);
    const { items } = (await stock.json()) as { items: { thread?: { id: string } | null }[] };
    threadId = items.find((item) => item.thread)?.thread?.id;
  } finally {
    cleanup();
    if (threadId) await request.post(`/api/conversations/${threadId}/stop`).catch(() => {});
  }
});
