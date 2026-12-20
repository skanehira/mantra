import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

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

test("折り返した行の j / k は画面の段ごとに同じ横の位置の文字へ移り、見えていない空行には止まらない", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 900, height: 900 });
  const id = await createConversation(request);
  try {
    await page.goto(`/conversations/${id}`);
    const main = page.getByRole("region", { name: /^会話: / });
    const buffer = main.getByRole("textbox", { name: "バッファ", exact: true });
    await expect(buffer).toBeFocused();
    await openPrompt(page, "カーソルの再現を返して");
    await page.waitForFunction(
      () => {
        const element = document.querySelector("[data-html-buffer]") as
          | (HTMLElement & { __htmlView?: { state: { doc: { toString(): string } } } })
          | null;
        return Boolean(element?.__htmlView?.state.doc.toString().includes("GET /api/projects"));
      },
      null,
      { timeout: 10000 },
    );
    const docs = await page.evaluate(() => {
      type View = { state: { doc: { toString(): string } } };
      const element = document.querySelector("[data-html-buffer]") as
        | (HTMLElement & { __htmlView?: View })
        | null;
      const lines = (element?.__htmlView?.state.doc.toString() ?? "").split("\n");
      return {
        bullet: lines.findIndex((line) => line.includes("GET /api/projects")),
        heading: lines.findIndex((line) => line.startsWith("## ")),
        paragraph: lines.findIndex((line) => line.startsWith("原因は")),
        causes: lines.findIndex((line) => line.startsWith("**根本原因**")),
        headingText: lines.find((line) => line.startsWith("## ")) ?? "",
      };
    });
    expect(docs.bullet).toBeGreaterThanOrEqual(0);
    expect(docs.heading).toBeGreaterThanOrEqual(0);
    expect(docs.paragraph).toBe(docs.heading + 2);
    expect(docs.causes).toBe(docs.bullet + 2);
    const jump = (line: number, column = 0) =>
      page.evaluate(
        ([index, col]) => {
          type Handle = { jumpTo(line: number, options?: { column?: number }): void };
          const element = document.querySelector("[data-html-buffer]") as
            | (HTMLElement & { __bufferHandle?: Handle })
            | null;
          element?.__bufferHandle?.jumpTo(index, { column: col });
        },
        [line, column] as const,
      );
    const cursor = () =>
      page.evaluate(() => {
        type View = {
          state: {
            doc: { lineAt(pos: number): { number: number; from: number } };
            selection: { main: { head: number } };
          };
        };
        const element = document.querySelector("[data-html-buffer]") as
          | (HTMLElement & { __htmlView?: View })
          | null;
        const view = element?.__htmlView;
        const overlay = document.querySelector(".md-cursor-overlay") as HTMLElement | null;
        if (!view || !overlay) return null;
        const head = view.state.selection.main.head;
        const line = view.state.doc.lineAt(head);
        const box = overlay.getBoundingClientRect();
        return {
          line: line.number - 1,
          ch: head - line.from,
          char: overlay.dataset.char ?? null,
          left: box.left,
          top: box.top,
          width: box.width,
          height: box.height,
        };
      });
    const lineRows = (index: number) =>
      page.evaluate((lineIndex) => {
        const rects: { top: number; bottom: number; left: number; right: number; char: string }[] =
          [];
        const spans = Array.from(
          document.querySelectorAll<HTMLElement>(`[data-source-line="${lineIndex}"]`),
        );
        for (const span of spans) {
          const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const text = node.textContent ?? "";
            for (let offset = 0; offset < text.length; offset++) {
              const range = document.createRange();
              range.setStart(node, offset);
              range.setEnd(node, offset + 1);
              const box = range.getBoundingClientRect();
              if (box.width === 0 || box.height === 0) continue;
              rects.push({
                top: box.top,
                bottom: box.bottom,
                left: box.left,
                right: box.right,
                char: text[offset]!,
              });
            }
          }
        }
        rects.sort((a, b) => a.top - b.top || a.left - b.left);
        const rows: {
          top: number;
          bottom: number;
          chars: { left: number; right: number; char: string }[];
        }[] = [];
        for (const rect of rects) {
          let row = rows.find((item) => rect.top < item.bottom && rect.bottom > item.top);
          if (!row) {
            row = { top: rect.top, bottom: rect.bottom, chars: [] };
            rows.push(row);
          }
          row.top = Math.min(row.top, rect.top);
          row.bottom = Math.max(row.bottom, rect.bottom);
          row.chars.push(rect);
        }
        return rows
          .sort((a, b) => a.top - b.top)
          .map((row) => ({
            top: row.top,
            bottom: row.bottom,
            chars: row.chars
              .sort((a, b) => a.left - b.left)
              .map((item) => ({ left: item.left, right: item.right, char: item.char })),
          }));
      }, index);
    const charAt = (
      row: { chars: { left: number; right: number; char: string }[] },
      x: number,
    ): string => {
      const containing = row.chars.find((item) => item.left <= x && x < item.right);
      if (containing) return containing.char;
      return row.chars.reduce((best, item) =>
        Math.abs(item.left - x) < Math.abs(best.left - x) ? item : best,
      ).char;
    };

    const bulletRows = await lineRows(docs.bullet);
    expect(bulletRows.length).toBeGreaterThan(1);
    await jump(docs.bullet, 3);
    const start = await cursor();
    expect(start?.char).toBe("G");
    for (let index = 1; index < bulletRows.length; index++) {
      const expected = charAt(bulletRows[index]!, start!.left);
      await page.keyboard.press("j");
      await expect.poll(cursor).toMatchObject({
        line: docs.bullet,
        char: expected,
      });
      const moved = await cursor();
      const rowCenter = (bulletRows[index]!.top + bulletRows[index]!.bottom) / 2;
      expect(Math.abs(moved!.top + moved!.height / 2 - rowCenter)).toBeLessThan(8);
      expect(Math.abs(moved!.left - start!.left)).toBeLessThanOrEqual(start!.width * 2);
    }

    const causeRows = await lineRows(docs.causes);
    const expectedCause = charAt(causeRows[0]!, start!.left);
    await page.keyboard.press("j");
    await expect.poll(cursor).toMatchObject({
      line: docs.causes,
      char: expectedCause,
    });
    const cause = await cursor();
    expect(Math.abs(cause!.left - start!.left)).toBeLessThanOrEqual(start!.width * 2);

    for (let index = bulletRows.length - 1; index >= 0; index--) {
      const expected = charAt(bulletRows[index]!, start!.left);
      await page.keyboard.press("k");
      await expect.poll(cursor).toMatchObject({
        line: docs.bullet,
        char: expected,
      });
    }

    const headingColumn = docs.headingText.indexOf("調");
    expect(headingColumn).toBeGreaterThanOrEqual(0);
    await jump(docs.heading, headingColumn);
    const headingCursor = await cursor();
    expect(headingCursor?.char).toBe("調");
    const paragraphRows = await lineRows(docs.paragraph);
    const expectedParagraph = charAt(paragraphRows[0]!, headingCursor!.left);
    await page.keyboard.press("j");
    await expect.poll(cursor).toMatchObject({
      line: docs.paragraph,
      char: expectedParagraph,
    });
    await page.keyboard.press("k");
    await expect.poll(cursor).toMatchObject({
      line: docs.heading,
      char: "調",
    });

    await jump(docs.bullet);
    await page.keyboard.press("Shift+KeyV");
    await page.keyboard.press("j");
    const selected = await page.evaluate(() => {
      type View = {
        state: {
          doc: { lineAt(pos: number): { number: number } };
          selection: { main: { head: number } };
        };
      };
      const element = document.querySelector("[data-html-buffer]") as HTMLElement & {
        __htmlView?: View;
      };
      const view = element.__htmlView!;
      return view.state.doc.lineAt(view.state.selection.main.head).number - 1;
    });
    expect(selected).toBe(docs.bullet + 1);
    await page.keyboard.press("Escape");
  } finally {
    await request.post(`/api/conversations/${id}/stop`);
  }
});
