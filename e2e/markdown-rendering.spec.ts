import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { capture } from "./evidence";

const lines = Array.from({ length: 90 }, (_, index) =>
  index === 4 ? "遠くの目印がある行" : "行 " + String(index + 1).padStart(5, "0"),
);

async function createConversation(request: APIRequestContext): Promise<string> {
  const started = await request.post("/api/conversations", {
    data: { projectId: "e2e-shop-api", workspace: { kind: "project" } },
  });
  await expect(started).toBeOK();
  const { conversation } = (await started.json()) as { conversation: { id: string } };
  return conversation.id;
}

async function openPrompt(page: Page, text: string): Promise<void> {
  await page.keyboard.press("i");
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.insertText(text);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
}

async function clipboard(page: Page): Promise<string> {
  return page.evaluate(() => navigator.clipboard.readText());
}

test("（US-014）長い会話で画面外の文字を検索し、複数画面にまたがって選んだ原文を、同じ発言への追記後もコピーできる", async ({
  page,
  request,
  context,
  baseURL,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL });
  const id = await createConversation(request);
  try {
    await page.goto(`/conversations/${id}`);
    const main = page.getByRole("region", { name: /^会話: / });
    const buffer = main.getByRole("textbox", { name: "バッファ", exact: true });
    await expect(buffer).toBeFocused();
    await openPrompt(page, "長い文を返して");
    await page.waitForFunction(
      () => {
        const element = document.querySelector("[data-html-buffer]") as
          | (HTMLElement & { __htmlView?: { state: { doc: { toString(): string } } } })
          | null;
        return Boolean(element?.__htmlView?.state.doc.toString().includes("遠くの目印がある行"));
      },
      null,
      { timeout: 10000 },
    );
    await capture(page, "長い発言が書きかけで届いた会話");

    await page.keyboard.press("/");
    await page.keyboard.insertText("遠くの目印");
    await page.keyboard.press("Enter");
    await expect
      .poll(() =>
        page.evaluate(() => {
          const element = document.querySelector("[data-html-buffer]") as
            | (HTMLElement & {
                __htmlView?: {
                  state: {
                    doc: { lineAt(pos: number): { text: string } };
                    selection: { main: { head: number } };
                  };
                };
              })
            | null;
          const view = element?.__htmlView;
          return view ? view.state.doc.lineAt(view.state.selection.main.head).text : "";
        }),
      )
      .toContain("遠くの目印がある行");
    await expect(
      buffer.locator('[data-cursor-line="true"]').filter({ hasText: "遠くの目印" }).first(),
    ).toBeInViewport();
    await capture(page, "画面外の目印へ検索で移った長い会話");

    await page.keyboard.press("Shift+KeyV");
    await page.keyboard.press("6");
    await page.keyboard.press("0");
    await page.keyboard.press("j");
    await expect.poll(() => buffer.locator(".cm-md-raw").count()).toBe(0);
    await expect.poll(() => buffer.locator(".md-selected").count()).toBeGreaterThan(0);
    await expect(buffer.locator(".md-selected").filter({ hasText: "行 00065" })).toHaveCount(1);
    await expect(buffer.locator("strong, em, table, pre")).toHaveCount(0);
    await capture(page, "複数画面にまたがって選択しても整えた表示の行");

    const expected = lines.slice(4, 65).join("\n");
    await page.waitForFunction(
      () => {
        const element = document.querySelector("[data-html-buffer]") as
          | (HTMLElement & { __htmlView?: { state: { doc: { toString(): string } } } })
          | null;
        return Boolean(element?.__htmlView?.state.doc.toString().includes("追記された行"));
      },
      null,
      { timeout: 10000 },
    );
    await expect(buffer.locator(".md-selected").filter({ hasText: "行 00065" })).toHaveCount(1);
    await page.keyboard.press("y");
    await expect.poll(() => clipboard(page)).toBe(`${expected}\n`);
    await capture(page, "追記が届いたあとも選択を保ってコピーした長い会話");
  } finally {
    await request.post(`/api/conversations/${id}/stop`);
  }
});

test("（US-014）長い会話で G のあと gg を押すと、仮想化で描かれていない先頭の行を描いて画面の先頭へスクロールする", async ({
  page,
  request,
}) => {
  const id = await createConversation(request);
  try {
    await page.goto(`/conversations/${id}`);
    const main = page.getByRole("region", { name: /^会話: / });
    const buffer = main.getByRole("textbox", { name: "バッファ", exact: true });
    await expect(buffer).toBeFocused();
    await openPrompt(page, "長い文を返して");
    await page.waitForFunction(
      () => {
        const element = document.querySelector("[data-html-buffer]") as
          | (HTMLElement & { __htmlView?: { state: { doc: { toString(): string } } } })
          | null;
        return Boolean(element?.__htmlView?.state.doc.toString().includes("追記された行"));
      },
      null,
      { timeout: 15000 },
    );
    const cursorLine = () =>
      page.evaluate(() => {
        const element = document.querySelector("[data-html-buffer]") as
          | (HTMLElement & {
              __htmlView?: {
                state: {
                  doc: { lineAt(pos: number): { number: number } };
                  selection: { main: { head: number } };
                };
              };
            })
          | null;
        const view = element?.__htmlView;
        return view ? view.state.doc.lineAt(view.state.selection.main.head).number - 1 : -1;
      });
    const scrollTop = () =>
      page.evaluate(
        () => document.querySelector<HTMLElement>("[data-html-buffer-scroll]")?.scrollTop ?? -1,
      );
    await page.keyboard.press("G");
    await expect.poll(async () => (await cursorLine()) > 80).toBe(true);
    await expect.poll(scrollTop).toBeGreaterThan(500);
    await page.keyboard.press("g");
    await page.keyboard.press("g");
    await expect.poll(cursorLine).toBe(1);
    await expect.poll(scrollTop).toBeLessThan(100);
    await expect(buffer.locator('[data-source-line="1"]')).toBeInViewport();
    await capture(page, "gg で先頭の会話へスクロールした状態");
  } finally {
    await request.post(`/api/conversations/${id}/stop`);
  }
});

test("（US-021）表で同名のリンクの 2 個目を選んで質問し、スレッドから元の箇所へ移ると、閉じた節が開いて同じセルに戻り、Ctrl+o でスレッドに戻れる", async ({
  page,
  request,
}) => {
  const id = await createConversation(request);
  try {
    await page.goto(`/conversations/${id}`);
    const main = page.getByRole("region", { name: /^会話: / });
    const buffer = main.getByRole("textbox", { name: "バッファ", exact: true });
    await expect(buffer).toBeFocused();
    await openPrompt(page, "表のリンクを見せて");
    const heading = buffer.getByRole("button", { name: "結果の一覧" });
    await expect(heading).toBeVisible();
    await expect(heading).toHaveAttribute("aria-expanded", "false");
    await expect(buffer.getByRole("cell", { name: "二行目" })).toBeHidden();
    await capture(page, "閉じた節の中に同名のリンクがある表");

    await heading.click();
    await expect(heading).toHaveAttribute("aria-expanded", "true");
    await expect(buffer.getByRole("cell", { name: "二行目" })).toBeVisible();
    await page.keyboard.press("/");
    await page.keyboard.insertText("詳細");
    await page.keyboard.press("Enter");
    await page.keyboard.press("n");
    await expect
      .poll(() =>
        page.evaluate(() => {
          const element = document.querySelector("[data-html-buffer]") as
            | (HTMLElement & {
                __htmlView?: {
                  state: {
                    doc: { lineAt(pos: number): { text: string } };
                    selection: { main: { head: number } };
                  };
                };
              })
            | null;
          const view = element?.__htmlView;
          return view ? view.state.doc.lineAt(view.state.selection.main.head).text : "";
        }),
      )
      .toContain("二行目");
    await page.keyboard.press("v");
    await page.keyboard.press("l");
    await page.keyboard.press("Space");
    await page.keyboard.press("q");
    const question = page.getByRole("textbox", { name: "質問", exact: true });
    await expect(question).toBeFocused();
    await page.keyboard.insertText("2つ目はどれ？");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect(main.locator(".cm-gutter").getByText("?", { exact: true }).first()).toBeVisible();

    await heading.click();
    await expect(heading).toHaveAttribute("aria-expanded", "false");
    await expect(buffer.getByRole("cell", { name: "二行目" })).toBeHidden();
    await page.keyboard.press("Space");
    await page.keyboard.press("s");
    await page.keyboard.press("a");
    const thread = page.getByRole("region", { name: /^スレッド:/ });
    await expect(thread).toBeVisible();
    await capture(page, "質問から開いたスレッドと閉じた節");

    await thread.getByRole("button", { name: "元の箇所へ" }).click();
    await expect(heading).toHaveAttribute("aria-expanded", "true");
    const cursor = await page.evaluate(() => {
      const element = document.querySelector("[data-html-buffer]") as
        | (HTMLElement & {
            __htmlView?: {
              state: {
                doc: { lineAt(pos: number): { from: number; text: string } };
                selection: { main: { head: number } };
              };
            };
          })
        | null;
      const view = element!.__htmlView!;
      const head = view.state.selection.main.head;
      const line = view.state.doc.lineAt(head);
      return { text: line.text, column: head - line.from };
    });
    expect(cursor.text).toContain("[詳細](https://example.com/two)");
    expect(cursor.column).toBeGreaterThanOrEqual(cursor.text.indexOf("詳細"));
    expect(cursor.column).toBeLessThan(cursor.text.indexOf("詳細") + 2);
    await expect(buffer.locator(".cm-quote-flash")).not.toHaveCount(0);
    await capture(page, "スレッドから移って閉じた節が開き同じセルに戻った会話");

    await page.keyboard.press("Control+o");
    await expect
      .poll(() =>
        page.evaluate(() => Boolean(document.activeElement?.closest('[aria-label^="スレッド:"]'))),
      )
      .toBe(true);
    await capture(page, "Ctrl+o で戻ったスレッド");
  } finally {
    await request.post(`/api/conversations/${id}/stop`);
  }
});

test("（US-014）PC の会話の箇条書きは GitHub のコメントと同じ字下げで、入れ子でも折り返した行が文頭に揃う", async ({
  page,
  request,
}) => {
  const id = await createConversation(request);
  try {
    await page.goto(`/conversations/${id}`);
    const main = page.getByRole("region", { name: /^会話: / });
    const buffer = main.getByRole("textbox", { name: "バッファ", exact: true });
    await expect(buffer).toBeFocused();
    await openPrompt(page, "Markdown の見本を返して");
    await expect(main.getByText("これは**「重要」**です。", { exact: true })).toBeVisible();
    const layout = () =>
      page.evaluate(() => {
        const root = document.querySelector('[aria-label^="会話:"]')!;
        const list = root.querySelector(".markdown-body ul")!;
        const nested = root.querySelector(".markdown-body ul ul")!;
        const parent = Array.from(list.querySelectorAll(":scope > li")).find((item) =>
          item.textContent?.includes("長い項目の文"),
        )!;
        const child = nested.querySelector(":scope > li")!;
        const lines = (element: Element, text: string) => {
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          let found: Text | null = null;
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (node.textContent?.includes(text)) {
              found = node as Text;
              break;
            }
          }
          if (!found) throw new Error("対象の文字がありません");
          const range = document.createRange();
          range.selectNodeContents(found);
          const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0);
          return {
            lefts: [...new Set(rects.map((rect) => Math.round(rect.left)))],
            lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
          };
        };
        return {
          padding: getComputedStyle(list).paddingLeft,
          marker: getComputedStyle(list).listStyleType,
          nestedPadding: getComputedStyle(nested).paddingLeft,
          parentLeft: Math.round(parent.getBoundingClientRect().left),
          childLeft: Math.round(child.getBoundingClientRect().left),
          parent: lines(parent, "長い項目の文"),
          child: lines(child, "子の項目"),
        };
      });
    const wide = await layout();
    expect(wide.padding).toBe("28px");
    expect(wide.marker).toBe("disc");
    expect(wide.nestedPadding).toBe("28px");
    expect(wide.childLeft - wide.parentLeft).toBe(28);
    expect(wide.parent.lefts).toHaveLength(1);
    expect(wide.child.lefts).toHaveLength(1);
    await page.setViewportSize({ width: 600, height: 900 });
    await expect.poll(async () => (await layout()).parent.lines).toBeGreaterThan(1);
    await expect.poll(async () => (await layout()).child.lines).toBeGreaterThan(1);
    const narrow = await layout();
    expect(narrow.parent.lefts).toHaveLength(1);
    expect(narrow.child.lefts).toHaveLength(1);
    await page.setViewportSize({ width: 1440, height: 900 });
    await capture(page, "PC の会話でも折り返した箇条書きの続きが項目の文頭に揃う");
  } finally {
    await request.post(`/api/conversations/${id}/stop`);
  }
});

test("（US-014）PC で Markdown の表を表示すると、表は置き場所の幅いっぱいに広がり、置き場所の幅に収まらない表は短い列の幅を保って長い列のセルを折り返す", async ({
  page,
  request,
}) => {
  const id = await createConversation(request);
  try {
    await page.goto(`/conversations/${id}`);
    const main = page.getByRole("region", { name: /^会話: / });
    const buffer = main.getByRole("textbox", { name: "バッファ", exact: true });
    await expect(buffer).toBeFocused();
    await openPrompt(page, "PC で表の幅を見せて");
    await expect(main.getByRole("cell", { name: "受け入れ条件と動作確認" })).toBeVisible();
    await capture(page, "PC の会話の表が置き場所の幅いっぱいに広がる");

    const measured = await page.evaluate(() => {
      const root = document.querySelector('[aria-label^="会話:"]')!;
      const tables = [...root.querySelectorAll<HTMLTableElement>(".markdown-body table")];
      const lineCount = (cell: Element) => {
        const range = document.createRange();
        range.selectNodeContents(cell);
        return new Set(
          [...range.getClientRects()]
            .filter((rect) => rect.width > 0)
            .map((rect) => Math.round(rect.top)),
        ).size;
      };
      const measure = (table: HTMLTableElement) => {
        const scroller = table.parentElement!;
        return {
          width: Math.round(table.getBoundingClientRect().width),
          available: scroller.clientWidth,
          scrolled: scroller.scrollWidth > scroller.clientWidth,
        };
      };
      const cell = (table: HTMLTableElement, text: string) =>
        [...table.querySelectorAll("td, th")].find((element) =>
          element.textContent?.includes(text),
        )!;
      const fit = tables[0]!;
      const wide = tables[1]!;
      const shortHeader = cell(wide, "項目");
      const longCell = cell(wide, "とても長い説明");
      return {
        count: tables.length,
        fit: { ...measure(fit), lines: lineCount(cell(fit, "受け入れ条件と動作確認")) },
        wide: {
          ...measure(wide),
          shortLines: lineCount(shortHeader),
          longLines: lineCount(longCell),
          shortWidth: Math.round(shortHeader.getBoundingClientRect().width),
          longWidth: Math.round(longCell.getBoundingClientRect().width),
        },
      };
    });

    expect(measured.count).toBe(2);
    expect(Math.abs(measured.fit.width - measured.fit.available)).toBeLessThanOrEqual(2);
    expect(measured.fit.scrolled).toBe(false);
    expect(measured.fit.lines).toBe(1);
    expect(Math.abs(measured.wide.width - measured.wide.available)).toBeLessThanOrEqual(2);
    expect(measured.wide.scrolled).toBe(false);
    expect(measured.wide.shortLines).toBe(1);
    expect(measured.wide.longLines).toBeGreaterThan(1);
    expect(measured.wide.shortWidth).toBeLessThan(80);
    expect(measured.wide.longWidth).toBeGreaterThan(measured.wide.shortWidth * 4);
    await capture(page, "置き場所に収まらない表の長い列だけを折り返す");
  } finally {
    await request.post(`/api/conversations/${id}/stop`);
  }
});
