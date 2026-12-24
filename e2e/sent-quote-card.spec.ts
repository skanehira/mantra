import { expect, test } from "@playwright/test";
import { capture } from "./evidence";
import { conversationFrame } from "./start-conversation";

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
  const main = conversationFrame(page);
  const buffer = main.getByRole("textbox", { name: "バッファ", exact: true });
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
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
  await expect(card.filter({ hasText: "古い表を読み取り専用にする。" })).toBeVisible();
  await expect(
    card.filter({ hasText: "新しい表を作る。" }).getByRole("button", { name: "元の箇所へ" }),
  ).toBeVisible();
  await capture(page, "送った指示の引用が薄いグレーの囲みに出た会話");

  await press("Shift+KeyG", "?");
  await page.keyboard.insertText("新しい表を作る");
  await press("Enter", "Enter");
  const active = buffer.locator(".cm-line.cm-activeLine");
  await expect(buffer.locator(".cm-line.cm-quote-flash")).toHaveCount(2);
  await expect(active).not.toHaveClass(/cm-quote-line/);
  await expect(active).toContainText("古い表を読み取り専用にする。");
  await capture(page, "囲みの行で Enter を押して移った元の AI の発言と色の付いた範囲");

  await press("Control+o");
  await expect(active).toHaveClass(/cm-quote-line/);
  await expect(active).toContainText("新しい表を作る。");
  await capture(page, "Ctrl+o で戻った囲みの行");
  expect(errors).toEqual([]);
});

test("送った指示の引用の囲みの中でブロックが変わるときの余白と引用の線は、引用の行と同じ 13px と 11px を基準にする", async ({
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
  const main = conversationFrame(page);
  const buffer = main.getByRole("textbox", { name: "バッファ", exact: true });
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await enterPrompt("指示", "見出しと段落を書いて");
  await expect(main.getByText("本文の段落です。", { exact: true })).toBeVisible();

  await press("/");
  await page.keyboard.insertText("題名");
  await press("Enter", "0", "Shift+KeyV", "j", "Space", "c");
  await enterPrompt("指示", "この 2 つを引用して直して");
  await expect(main.locator(".cm-gutter").getByText("!", { exact: true }).first()).toBeVisible();
  await press("Space", "s", "c");
  await expect(
    buffer.locator(".cm-line.cm-quote-line").filter({ hasText: "本文の段落です。" }),
  ).toBeVisible();
  const measured = await buffer.evaluate((content) => {
    const lines = [...content.querySelectorAll<HTMLElement>(".cm-line")];
    const quote = lines.find(
      (line) => line.classList.contains("cm-quote-line") && line.textContent?.includes("題名"),
    )!;
    const px = (value: string) => Number.parseFloat(value);
    const margins = [...content.querySelectorAll<HTMLElement>(".cm-file-margin")]
      .filter((margin) => margin.previousElementSibling?.classList.contains("cm-quote-line"))
      .map((margin) => {
        const style = getComputedStyle(margin);
        return {
          height: px(style.height),
          bodySize: style.getPropertyValue("--md-body-size").trim(),
          linePad: style.getPropertyValue("--line-pad").trim(),
          barLeft: px(style.backgroundPosition.split(" ")[0]),
          barWidth: px(style.backgroundSize.split(" ")[0]),
        };
      });
    return {
      quoteBarLeft: px(getComputedStyle(quote).backgroundPosition.split(" ")[0]),
      quoteBarWidth: px(getComputedStyle(quote).backgroundSize.split(" ")[0]),
      margins,
    };
  });
  expect(measured).toEqual({
    quoteBarLeft: 11,
    quoteBarWidth: 3.25,
    margins: [
      {
        height: 13,
        bodySize: "13px",
        linePad: "calc(24px - 13px)",
        barLeft: 11,
        barWidth: 3.25,
      },
    ],
  });
});
