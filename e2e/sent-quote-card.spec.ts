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
  await capture(page, "Ctrl+o で戻った囲みの行");
  expect(errors).toEqual([]);
});
