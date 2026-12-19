import { expect, test } from "@playwright/test";
import { writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { capture } from "./evidence";
import { startInProjectDirectory } from "./start-conversation";

test("（US-098）PC の指示でコマンドの結果を確認し、挿入後に追記して送る", async ({ page }) => {
  const home = process.env.SUKUNA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  const zsh = process.env.SUKUNA_E2E_PROMPT_SHELL === "zsh";
  const file = join(home, "shop-api", "booking.ts");
  const other = join(home, "shop-api", "booking.test.ts");
  const line = "export const HOLD_MINUTES = 30;";
  const requests: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (message) => {
    if (["warning", "error"].includes(message.type())) errors.push(message.text());
  });
  page.on("request", (request) => {
    if (/\/(draft|messages)$/.test(request.url()) && request.method() !== "GET")
      requests.push(request.postData() ?? "");
  });
  writeFileSync(file, zsh ? line : line + "\n");
  writeFileSync(other, "");
  try {
    await page.goto("/");
    await expect(
      page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
    ).toBeFocused();
    await startInProjectDirectory(page, "shop-api");
    const conversation = page.getByRole("region", { name: /^会話: / });
    await expect(conversation.getByRole("textbox", { name: "バッファ" })).toBeFocused();
    await page.keyboard.press("i");
    const prompt = page.getByRole("textbox", { name: "指示", exact: true });
    await expect(prompt).toBeFocused();
    await page.keyboard.type("この設定が使われる場所を調べて");
    await page.keyboard.press("Enter");
    await capture(page, "指示の空行でコマンドを開ける状態");
    await page.keyboard.press("!");
    const terminal = page.getByRole("region", { name: "! コマンド" });
    await expect(terminal.locator(".xterm-helper-textarea")).toBeFocused();
    const rows = terminal.locator(".xterm-rows");
    await expect(rows.locator("div").first()).not.toHaveText("");
    await capture(page, "シェルと作業ディレクトリが見える一時端末");
    if (zsh) {
      await page.keyboard.type("show book");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Tab");
      await expect(rows).toContainText("booking.test.ts");
      await capture(page, "Tab でファイル名の候補を表示");
      await page.keyboard.type("s");
      await page.keyboard.press("Tab");
      await expect(rows).toContainText("booking.ts");
    } else await page.keyboard.type("cat booking.ts");
    await page.keyboard.press("Enter");
    if (!zsh) {
      await expect(rows).toContainText(line);
      await page.keyboard.press("Control+]");
      const selection = page.getByRole("region", { name: "出力を選ぶ" });
      await expect(selection).toBeFocused();
      await page.keyboard.press("k");
      await page.keyboard.press("V");
      await capture(page, "シェルの出力から使う行を選択");
      await page.keyboard.press("Enter");
    }
    const result = page.getByRole("region", { name: "実行結果" });
    await expect(result).toBeFocused();
    await expect(result).toContainText(line);
    expect(requests.filter((body) => body.includes(line))).toEqual([]);
    await capture(page, "本文に挿入する前に実行結果を確認");
    await page.keyboard.press("Enter");
    await expect(prompt).toBeFocused();
    await expect(prompt).toContainText(line);
    await capture(page, "確認した結果を指示に挿入");
    await page.keyboard.press("Enter");
    await page.keyboard.type("予約の変更手順を確認して");
    await page.keyboard.press("Control+Enter");
    await expect(conversation.getByText(line, { exact: true })).toBeVisible();
    await expect(conversation.getByText("予約の変更手順を確認して", { exact: true })).toBeVisible();
    await capture(page, "挿入して追記した指示が会話に表示された状態");
    expect(errors).toEqual([]);
  } finally {
    unlinkSync(file);
    unlinkSync(other);
  }
});
