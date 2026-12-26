import { expect, test } from "@playwright/test";
import { capture } from "./evidence";
import { conversationFrame } from "./start-conversation";

test("スレッドの AI が質問ツールで渡した質問に選択肢で答えると、質問と回答がスレッドに残り AI が続きを進める", async ({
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
  const mainBuffer = main.getByRole("textbox", { name: "バッファ", exact: true });
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await enterPrompt("指示", "ストックの確認を始める");
  await expect(main.getByText("結果を返します。", { exact: true })).toBeVisible();
  const line = mainBuffer.locator(".cm-line").filter({ hasText: "在庫を記録します。" });
  await expect(line).toBeVisible();
  await press("Shift+KeyG", "k", "k", "0");

  const marks = main.locator(".cm-gutter");
  await press("Space", "q");
  await enterPrompt("質問", "スレッドで期限を決める");
  await expect(marks.getByText("?", { exact: true })).toBeVisible();
  await press("Space", "s", "a");

  const thread = page.getByRole("region", {
    name: "スレッド: スレッドで期限を決める",
    exact: true,
  });
  await expect(thread).toBeVisible();
  await expect(thread.getByText("期限を決めます。", { exact: true })).toBeVisible();
  await expect(thread.getByText("Q1. 期限はどれにしますか?", { exact: true })).toBeVisible();
  await expect(thread.getByText(/A\. 30 分/)).toBeVisible();
  await expect(thread.getByText(/B\. 1 時間/)).toBeVisible();
  await expect(thread.getByText("選択肢にない (自由に書く)", { exact: true })).toBeVisible();
  await capture(page, "スレッドの質問と選択肢");

  // 番号は 1 が「元の箇所へ」、2 からが質問の選択肢と「回答をまとめて送る」
  await press("2", "Enter");
  await expect(thread.getByText(/回答をまとめて送る \(1 \/ 1 件\)/)).toBeVisible();
  await press("5", "Enter");
  await expect(thread.getByText("期限を 30 分にしました。", { exact: true })).toBeVisible();
  await expect(thread.getByText("Q1: 30 分", { exact: true })).toBeVisible();
  await capture(page, "スレッドの質問に答えたあと質問と回答と続きが残る");
  expect(errors).toEqual([]);
});
