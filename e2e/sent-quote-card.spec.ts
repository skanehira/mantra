import { expect, test } from "@playwright/test";
import { capture } from "./evidence";

test("送った指示の引用の囲みの行で Enter を押すと元の AI の発言へ移り、Ctrl+o で囲みの行へ戻る", async ({
  page,
  request,
}) => {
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
  const buffer = main.getByRole("textbox", { name: "バッファ", exact: true });
  await expect(buffer).toBeFocused();
  await press("i");
  await enterPrompt("指示", "移行の手順を書いて");
  await expect(main.getByText("行を写す。", { exact: true })).toBeVisible();

  await press("/");
  await page.keyboard.insertText("古い表を");
  await press("Enter", "0", "Shift+KeyV", "j", "Space", "c");
  await enterPrompt("指示", "この 2 つは順序を逆にして");
  await expect(main.locator(".cm-gutter").getByText("!", { exact: true }).first()).toBeVisible();
  await press("Space", "s", "c");
  await expect(main.getByText("順序を入れ替えました。", { exact: true })).toBeVisible();
  const card = buffer.locator(".cm-line.cm-quote-line");
  await expect(card.filter({ hasText: "AI の発言から" })).toBeVisible();
  await expect(card.getByRole("button", { name: "元の箇所へ" })).toBeVisible();
  const cardLayout = await page.evaluate(() => {
    const root = document.querySelector("[data-html-buffer]")!;
    const head = root.querySelector<HTMLElement>(".cm-line.cm-quote-head")!;
    const group = root.querySelector<HTMLElement>(".cm-md-group.md-quote-card")!;
    const color = (name: string) => {
      const probe = document.createElement("span");
      probe.style.color = `var(--color-${name})`;
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const box = (element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      const before = getComputedStyle(element, "::before");
      return {
        left: Math.round(rect.left + parseFloat(before.left)),
        right: Math.round(rect.right - parseFloat(before.right)),
        top: Math.round(rect.top + parseFloat(before.top)),
        bottom: Math.round(rect.bottom - parseFloat(before.bottom)),
      };
    };
    const textLeft = (scope: HTMLElement, needle: string) => {
      const walker = scope.ownerDocument.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      while (true) {
        const node = walker.nextNode() as Text | null;
        if (!node) return null;
        const at = node.data.indexOf(needle);
        if (at < 0) continue;
        const range = scope.ownerDocument.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        return Math.round(range.getBoundingClientRect().left);
      }
    };
    const blockquote = group.querySelector("blockquote");
    const quoteStyle = blockquote ? getComputedStyle(blockquote) : null;
    const headBefore = getComputedStyle(head, "::before");
    const bodyBefore = getComputedStyle(group, "::before");
    return {
      head: box(head),
      body: box(group),
      headTextLeft: textLeft(head, "AI の発言から"),
      bodyTextLeft: textLeft(group, "古い表を"),
      blockquoteOffset: quoteStyle
        ? {
            marginLeft: quoteStyle.marginLeft,
            paddingLeft: quoteStyle.paddingLeft,
            borderLeftWidth: quoteStyle.borderLeftWidth,
          }
        : null,
      blockquoteColor: quoteStyle?.color === color("ink"),
      cardBottom: {
        width: bodyBefore.borderBottomWidth,
        radius: bodyBefore.borderBottomLeftRadius,
      },
      cardColors: {
        surface: bodyBefore.backgroundColor === color("surface"),
        left: bodyBefore.borderLeftWidth === "1px",
        right: bodyBefore.borderRightWidth === "1px",
      },
      headTop: {
        width: headBefore.borderTopWidth === "1px",
        radius: headBefore.borderTopLeftRadius === "6px",
      },
      stacking: {
        isolation: getComputedStyle(group).isolation,
        position: getComputedStyle(group).position,
        beforeZ: getComputedStyle(group, "::before").zIndex,
      },
    };
  });
  expect({
    bodyLeftMatchesHead: cardLayout.body.left === cardLayout.head.left,
    bodyRightMatchesHead: cardLayout.body.right === cardLayout.head.right,
    bodyStartsAtHeadBottom: cardLayout.body.top === cardLayout.head.bottom,
    bodyTextAligned: cardLayout.bodyTextLeft === cardLayout.headTextLeft,
    blockquoteOffset: cardLayout.blockquoteOffset,
    blockquoteColor: cardLayout.blockquoteColor,
    cardBottom: cardLayout.cardBottom,
    cardColors: cardLayout.cardColors,
    headTop: cardLayout.headTop,
    stacking: cardLayout.stacking,
  }).toEqual({
    bodyLeftMatchesHead: true,
    bodyRightMatchesHead: true,
    bodyStartsAtHeadBottom: true,
    bodyTextAligned: true,
    blockquoteOffset: { marginLeft: "0px", paddingLeft: "0px", borderLeftWidth: "0px" },
    blockquoteColor: true,
    cardBottom: { width: "1px", radius: "6px" },
    cardColors: { surface: true, left: true, right: true },
    headTop: { width: true, radius: true },
    stacking: { isolation: "isolate", position: "relative", beforeZ: "-2" },
  });
  await capture(page, "送った指示の引用が出どころの見出しを付けた囲みに出た会話");

  await press("Shift+KeyG", "?");
  await page.keyboard.insertText("新しい表を作る");
  await press("Enter", "Enter");
  const active = buffer.locator(".cm-line.cm-activeLine");
  const activeLineText = async () =>
    (await buffer.locator('[data-cursor-line="true"]').allTextContents()).join("");
  const flashLines = () =>
    buffer
      .locator(".cm-quote-flash")
      .evaluateAll(
        (nodes) =>
          new Set(
            nodes.map(
              (node) =>
                node.closest<HTMLElement>("[data-source-line]")?.dataset.sourceLine ??
                (node as HTMLElement).dataset.sourceLine,
            ),
          ).size,
      );
  await expect.poll(flashLines).toBe(2);
  await expect(active).not.toHaveClass(/cm-quote-line/);
  await expect.poll(activeLineText).toContain("古い表を読み取り専用にする。");
  await capture(page, "囲みの行で Enter を押して移った元の AI の発言と色の付いた範囲");

  await press("Control+o");
  await expect(active).toHaveClass(/cm-quote-line/);
  await expect.poll(activeLineText).toContain("新しい表を作る。");
  const activeFill = await page.evaluate(() => {
    const root = document.querySelector("[data-html-buffer]")!;
    const group = root.querySelector<HTMLElement>(".cm-md-group.md-quote-card");
    const filled = root.querySelector<HTMLElement>(".md-quote-card .md-quote-active");
    const lines = Array.from(
      root.querySelectorAll<HTMLElement>(".md-quote-card .markdown-body .cm-line.cm-activeLine"),
    );
    if (!group || !filled || !lines.length) return null;
    const probe = document.createElement("span");
    probe.style.color = "var(--color-sel)";
    document.body.append(probe);
    const sel = getComputedStyle(probe).color;
    probe.remove();
    const transparentProbe = document.createElement("span");
    transparentProbe.style.backgroundColor = "transparent";
    document.body.append(transparentProbe);
    const transparent = getComputedStyle(transparentProbe).backgroundColor;
    transparentProbe.remove();
    const before = getComputedStyle(group, "::before");
    const groupRect = group.getBoundingClientRect();
    const rect = filled.getBoundingClientRect();
    const rects = lines.flatMap((line) => Array.from(line.getClientRects()));
    const lineTop = Math.min(...rects.map((item) => item.top));
    const lineBottom = Math.max(...rects.map((item) => item.bottom));
    const beforeZ = parseFloat(before.zIndex);
    const activeZ = parseFloat(getComputedStyle(filled).zIndex);
    return {
      backgroundMatches: getComputedStyle(filled).backgroundColor === sel,
      leftMatches: Math.round(rect.left) === Math.round(groupRect.left + parseFloat(before.left)),
      rightMatches:
        Math.round(rect.right) === Math.round(groupRect.right - parseFloat(before.right)),
      topMatches: Math.abs(rect.top - lineTop) <= 1,
      heightMatches: Math.abs(rect.height - (lineBottom - lineTop)) <= 1,
      spanTransparent: lines.every(
        (line) => getComputedStyle(line).backgroundColor === transparent,
      ),
      stacking: {
        isolation: getComputedStyle(group).isolation,
        beforeZ,
        activeZ,
        order: beforeZ < activeZ && activeZ < 0,
      },
    };
  });
  expect(activeFill).toEqual({
    backgroundMatches: true,
    leftMatches: true,
    rightMatches: true,
    topMatches: true,
    heightMatches: true,
    spanTransparent: true,
    stacking: { isolation: "isolate", beforeZ: -2, activeZ: -1, order: true },
  });
  await capture(page, "Ctrl+o で戻った囲みの行");

  await press("k", "k");
  await expect.poll(activeLineText).toContain("AI の発言から");
  await expect(buffer.locator(".md-quote-active")).toHaveCount(0);
  const headActiveFill = await page.evaluate(() => {
    const root = document.querySelector("[data-html-buffer]")!;
    const head = root.querySelector<HTMLElement>(".cm-line.cm-quote-head");
    if (!head) return false;
    const probe = document.createElement("span");
    probe.style.color = "var(--color-sel)";
    document.body.append(probe);
    const sel = getComputedStyle(probe).color;
    probe.remove();
    return getComputedStyle(head, "::before").backgroundColor === sel;
  });
  expect(headActiveFill).toBe(true);
  expect(errors).toEqual([]);
});

test("引用の囲みの中の入れ子の引用・コード・表が Markdown として整い、カーソルの行の地を sel にする", async ({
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
  const enterPrompt = async (label: string, text: string) => {
    await expect(page.getByRole("textbox", { name: label, exact: true })).toBeFocused();
    await page.keyboard.insertText(text);
    await press("Escape", "Enter");
  };
  await page.goto(`/conversations/${conversation.id}`);
  const main = page.getByRole("region", { name: /^会話: / });
  const buffer = main.getByRole("textbox", { name: "バッファ", exact: true });
  await expect(buffer).toBeFocused();
  await press("i");
  await enterPrompt("指示", "Markdown の見本を返して");
  await expect(main.getByText("引用の文", { exact: true })).toBeVisible();
  const bounds = await page.evaluate(() => {
    const root = document.querySelector("[data-html-buffer]") as HTMLElement & {
      __htmlView?: { state: { doc: { toString(): string } } };
    };
    const lines = root.__htmlView!.state.doc.toString().split("\n");
    return {
      start: lines.indexOf("> 引用の文"),
      end: lines.findIndex((line) => line.startsWith("| 在庫 |")),
    };
  });
  expect(bounds.start).toBeGreaterThanOrEqual(0);
  expect(bounds.end).toBeGreaterThan(bounds.start);
  const jump = (line: number, column = 0) =>
    page.evaluate(
      ([index, col]) => {
        const root = document.querySelector("[data-html-buffer]") as HTMLElement & {
          __bufferHandle?: { jumpTo(line: number, options?: { column?: number }): void };
        };
        root.__bufferHandle!.jumpTo(index, { column: col });
      },
      [line, column] as const,
    );
  await jump(bounds.start);
  await press("Shift+KeyV");
  for (let index = 0; index < bounds.end - bounds.start; index++) await press("j");
  await press("Space", "c");
  await enterPrompt("指示", "この 2 つは順序を逆にして");
  await expect(main.locator(".cm-gutter").getByText("!", { exact: true }).first()).toBeVisible();
  await press("Space", "s", "c");
  await expect(main.getByText("順序を入れ替えました。", { exact: true })).toBeVisible();
  await expect(buffer.locator(".cm-md-group.md-quote-card")).toBeVisible();
  const structure = await page.evaluate(() => {
    const root = document.querySelector("[data-html-buffer]")!;
    const group = root.querySelector<HTMLElement>(".cm-md-group.md-quote-card")!;
    const outer = group.querySelector<HTMLElement>(".markdown-body > blockquote")!;
    const inner = outer.querySelector<HTMLElement>("blockquote blockquote");
    const outerStyle = getComputedStyle(outer);
    const innerStyle = inner ? getComputedStyle(inner) : null;
    return {
      outer: {
        paddingLeft: outerStyle.paddingLeft,
        borderLeftWidth: outerStyle.borderLeftWidth,
        marginLeft: outerStyle.marginLeft,
      },
      inner: innerStyle
        ? { paddingLeft: innerStyle.paddingLeft, borderLeftWidth: innerStyle.borderLeftWidth }
        : null,
      hasCode: Boolean(group.querySelector(".markdown-body pre")),
      hasTable: Boolean(group.querySelector(".markdown-body table")),
    };
  });
  expect(structure.outer).toEqual({
    paddingLeft: "0px",
    borderLeftWidth: "0px",
    marginLeft: "0px",
  });
  expect(structure.inner).not.toBeNull();
  expect(structure.inner!.paddingLeft).not.toBe("0px");
  expect(structure.inner!.borderLeftWidth).not.toBe("0px");
  expect({ hasCode: structure.hasCode, hasTable: structure.hasTable }).toEqual({
    hasCode: true,
    hasTable: true,
  });
  const quotedLine = (needle: string) =>
    page.evaluate((text) => {
      const root = document.querySelector("[data-html-buffer]") as HTMLElement & {
        __htmlView?: { state: { doc: { toString(): string } } };
      };
      return root
        .__htmlView!.state.doc.toString()
        .split("\n")
        .findIndex((line) => line.startsWith(">") && line.includes(text));
    }, needle);
  const flash = (line: number | null) =>
    page.evaluate((index) => {
      const root = document.querySelector("[data-html-buffer]") as HTMLElement & {
        __bufferHandle?: { flash(range: { from: number; to: number } | null): void };
      };
      root.__bufferHandle!.flash(index === null ? null : { from: index, to: index });
    }, line);
  const codeLine = await quotedLine("const a = 1;");
  expect(codeLine).toBeGreaterThanOrEqual(0);
  await jump(codeLine);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.querySelector("[data-html-buffer]")!;
        const pre = root.querySelector<HTMLElement>(
          ".md-quote-card .markdown-body pre[data-active-pre='true']",
        );
        if (!pre) return null;
        const span = pre.querySelector<HTMLElement>(
          ".cm-line.cm-activeLine, [data-cursor-line='true']",
        );
        if (!span) return null;
        const probe = document.createElement("span");
        probe.style.color = "var(--color-sel)";
        document.body.append(probe);
        const sel = getComputedStyle(probe).color;
        probe.remove();
        const transparentProbe = document.createElement("span");
        transparentProbe.style.backgroundColor = "transparent";
        document.body.append(transparentProbe);
        const transparent = getComputedStyle(transparentProbe).backgroundColor;
        transparentProbe.remove();
        const preRect = pre.getBoundingClientRect();
        const origin = preRect.top + pre.clientTop;
        const rects = Array.from(span.getClientRects()).filter(
          (rect) => rect.width > 0 || rect.height > 0,
        );
        if (!rects.length) return null;
        const top = Math.min(...rects.map((rect) => rect.top)) - origin;
        const bottom = Math.max(...rects.map((rect) => rect.bottom)) - origin;
        const style = getComputedStyle(pre);
        const position = style.backgroundPosition.trim().split(/\s+/);
        const size = style.backgroundSize.trim().split(/\s+/);
        const positionY = parseFloat(position[position.length - 1]);
        const sizeHeight = parseFloat(size[size.length - 1]);
        const inlineTop = parseFloat(pre.style.getPropertyValue("--md-pre-active-top"));
        const inlineHeight = parseFloat(pre.style.getPropertyValue("--md-pre-active-height"));
        return {
          sel: style.backgroundImage.includes(sel),
          positionMatches: Math.abs(positionY - top) <= 1,
          sizeMatches: Math.abs(sizeHeight - (bottom - top)) <= 1,
          heightPositive: bottom - top > 0,
          inlineMatches:
            Math.abs(inlineTop - top) <= 1 && Math.abs(inlineHeight - (bottom - top)) <= 1,
          spanTransparent: getComputedStyle(span).backgroundColor === transparent,
        };
      }),
    )
    .toEqual({
      sel: true,
      positionMatches: true,
      sizeMatches: true,
      heightPositive: true,
      inlineMatches: true,
      spanTransparent: true,
    });
  const tableLine = await quotedLine("| 在庫 |");
  expect(tableLine).toBeGreaterThanOrEqual(0);
  await jump(tableLine);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.querySelector("[data-html-buffer]")!;
        const row = root.querySelector<HTMLElement>(
          ".md-quote-card .markdown-body tr:has(.cm-line.cm-activeLine)",
        );
        const cell = row?.querySelector<HTMLElement>("td, th");
        if (!row || !cell) return null;
        const spans = Array.from(row.querySelectorAll<HTMLElement>(".cm-line.cm-activeLine"));
        if (!spans.length) return null;
        const probe = document.createElement("span");
        probe.style.color = "var(--color-sel)";
        document.body.append(probe);
        const sel = getComputedStyle(probe).color;
        probe.remove();
        const transparentProbe = document.createElement("span");
        transparentProbe.style.backgroundColor = "transparent";
        document.body.append(transparentProbe);
        const transparent = getComputedStyle(transparentProbe).backgroundColor;
        transparentProbe.remove();
        return {
          cellSel: getComputedStyle(cell).backgroundColor === sel,
          spanTransparent: spans.every(
            (span) => getComputedStyle(span).backgroundColor === transparent,
          ),
        };
      }),
    )
    .toEqual({ cellSel: true, spanTransparent: true });
  const plainLine = await quotedLine("1. 最初");
  expect(plainLine).toBeGreaterThanOrEqual(0);
  expect(plainLine).not.toBe(tableLine);
  await flash(plainLine);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.querySelector("[data-html-buffer]")!;
        const group = root.querySelector<HTMLElement>(".cm-md-group.md-quote-card");
        const row = root.querySelector<HTMLElement>(".md-quote-card .md-quote-flash-row");
        const span = root.querySelector<HTMLElement>(
          ".md-quote-card .markdown-body .cm-line.cm-quote-line.cm-quote-flash",
        );
        if (!group || !row || !span) return null;
        const probe = document.createElement("span");
        probe.style.color = "var(--color-sel)";
        document.body.append(probe);
        const sel = getComputedStyle(probe).color;
        probe.remove();
        const before = getComputedStyle(group, "::before");
        const groupRect = group.getBoundingClientRect();
        const rect = row.getBoundingClientRect();
        const rects = Array.from(span.getClientRects());
        const lineTop = Math.min(...rects.map((item) => item.top));
        const lineBottom = Math.max(...rects.map((item) => item.bottom));
        const rowStyle = getComputedStyle(row);
        const beforeZ = parseFloat(before.zIndex);
        const flashZ = parseFloat(rowStyle.zIndex);
        return {
          rowBackground: rowStyle.backgroundColor === sel,
          spanBackground: getComputedStyle(span).backgroundColor === sel,
          spanActive: span.classList.contains("cm-activeLine"),
          leftMatches:
            Math.round(rect.left) === Math.round(groupRect.left + parseFloat(before.left)),
          rightMatches:
            Math.round(rect.right) === Math.round(groupRect.right - parseFloat(before.right)),
          topMatches: Math.abs(rect.top - lineTop) <= 1,
          heightMatches: Math.abs(rect.height - (lineBottom - lineTop)) <= 1,
          stacking: {
            isolation: getComputedStyle(group).isolation,
            beforeZ,
            flashZ,
            order: beforeZ < flashZ && flashZ < 0,
          },
        };
      }),
    )
    .toEqual({
      rowBackground: true,
      spanBackground: true,
      spanActive: false,
      leftMatches: true,
      rightMatches: true,
      topMatches: true,
      heightMatches: true,
      stacking: { isolation: "isolate", beforeZ: -2, flashZ: -1, order: true },
    });
  await flash(null);
  await expect.poll(() => buffer.locator(".md-quote-flash-row").count()).toBe(0);
  await expect.poll(() => buffer.locator(".md-quote-card .cm-quote-flash").count()).toBe(0);
  await flash(codeLine);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.querySelector("[data-html-buffer]")!;
        const span = root.querySelector<HTMLElement>(
          ".md-quote-card .markdown-body .cm-line.cm-quote-line.cm-quote-flash",
        );
        if (!span) return null;
        const probe = document.createElement("span");
        probe.style.color = "var(--color-sel)";
        document.body.append(probe);
        const sel = getComputedStyle(probe).color;
        probe.remove();
        return {
          sel: getComputedStyle(span).backgroundColor === sel,
          inPre: span.closest("pre") !== null,
          active: span.classList.contains("cm-activeLine"),
        };
      }),
    )
    .toEqual({ sel: true, inPre: true, active: false });
  await flash(null);
  await expect.poll(() => buffer.locator(".md-quote-card .cm-quote-flash").count()).toBe(0);
  const headerLine = await quotedLine("| 名前 |");
  expect(headerLine).toBeGreaterThanOrEqual(0);
  expect(headerLine).not.toBe(tableLine);
  await flash(headerLine);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const root = document.querySelector("[data-html-buffer]")!;
        const row = root.querySelector<HTMLElement>(
          ".md-quote-card .markdown-body tr:has(.cm-line.cm-quote-flash)",
        );
        const cell = row?.querySelector<HTMLElement>("td, th");
        if (!row || !cell) return null;
        const probe = document.createElement("span");
        probe.style.color = "var(--color-sel)";
        document.body.append(probe);
        const sel = getComputedStyle(probe).color;
        probe.remove();
        return {
          cellSel: getComputedStyle(cell).backgroundColor === sel,
          active: row.querySelector(".cm-line.cm-activeLine") !== null,
        };
      }),
    )
    .toEqual({ cellSel: true, active: false });
  await flash(null);
  await expect.poll(() => buffer.locator(".md-quote-card .cm-quote-flash").count()).toBe(0);
});
