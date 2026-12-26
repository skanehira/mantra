import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { capture } from "./evidence";
import { startInProjectDirectory } from "./start-conversation";

test("（US-101）コマンド行で :! のコマンドを補完して実行し、結果を確かめて Enter で元の画面に戻る", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  const file = join(home, "shop-api", "hello.txt");
  const text = "hello from command";
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["warning", "error"].includes(message.type())) errors.push(message.text());
  });
  page.on("response", async (response) => {
    if (response.url().endsWith("/shell/complete"))
      console.log("SHELL_COMPLETE", response.status(), await response.text().catch(() => ""));
  });
  console.log("E2E_HOME", home);
  writeFileSync(file, `${text}\n`);
  try {
    await page.goto("/");
    await expect(
      page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
    ).toBeFocused();
    await startInProjectDirectory(page, "shop-api");
    await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press(":");
    const input = page.getByRole("textbox", { name: "コマンド", exact: true });
    await expect(input).toBeFocused();

    await page.keyboard.type("!ca");
    const list = page.getByRole("listbox", { name: "補完の候補の一覧" });
    await expect(list).toBeVisible();
    await capture(page, "コマンド行でコマンド名の候補を出した状態");
    await page.keyboard.type("t");
    await expect(list.getByRole("option", { name: "cat", exact: true })).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(input).toHaveValue("!cat ");

    await page.keyboard.type("hel");
    await expect(list.getByRole("option", { name: "hello.txt", exact: true })).toBeVisible();
    await capture(page, "コマンド行でファイル名の候補を出した状態");
    await page.keyboard.press("Enter");
    await expect(input).toHaveValue("!cat hello.txt ");
    await page.keyboard.type("; exit 3");
    await page.keyboard.press("Enter");

    const dialog = page.getByRole("dialog", { name: "コマンドの実行結果" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("region", { name: "出力" })).toContainText(text);
    await expect(dialog.locator("header .ml-auto")).toHaveText(/\S/);
    await capture(page, "コマンドの実行結果を重ねて表示した状態");

    await page.keyboard.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
    await capture(page, "結果を閉じて元の会話の画面に戻った状態");
    expect(errors).toEqual([]);
  } finally {
    unlinkSync(file);
  }
});

test("（US-101）:! の 2 つ目以降の語で zsh の補完を使い、git のサブコマンド・ブランチ・オプションとディレクトリの中を補完して実行する", async ({
  page,
}) => {
  test.skip(process.env.MANTRA_E2E_SHELL !== "zsh", "zsh で起動したときだけ確かめる");
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  const project = join(home, "shop-api");
  mkdirSync(join(project, "src", "order"), { recursive: true });
  writeFileSync(join(project, "src", "index.ts"), "export {};\n");
  writeFileSync(join(project, "src", "order", "confirm.ts"), "export {};\n");
  const git = (args: string[]) =>
    execFileSync("git", args, {
      cwd: project,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: home },
    });
  git(["init", "-q", "-b", "main"]);
  git([
    "-c",
    "user.name=E2E",
    "-c",
    "user.email=e2e@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "add",
    ".",
  ]);
  git([
    "-c",
    "user.name=E2E",
    "-c",
    "user.email=e2e@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "base",
  ]);
  git(["branch", "feature-alpha"]);
  git(["branch", "feature-beta"]);

  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(prompt).toBeFocused();
  const input = page.getByRole("textbox", { name: "コマンド", exact: true });
  const list = page.getByRole("listbox", { name: "補完の候補の一覧" });
  const openCommand = async () => {
    await page.keyboard.press("Escape");
    await page.keyboard.press(":");
    await expect(input).toBeFocused();
  };
  const closeCommand = async () => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(input).toBeHidden();
  };

  await openCommand();
  await page.keyboard.type("!git sta");
  await expect(list.getByRole("option", { name: "status", exact: true })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(input).toHaveValue("!git status ");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "コマンドの実行結果" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("region", { name: "出力" })).toContainText("main");
  await capture(page, "zsh の補完で git status を実行した結果の画面");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(prompt).toBeFocused();

  await openCommand();
  await page.keyboard.type("!git checkout ");
  await expect(list.getByRole("option", { name: "feature-alpha", exact: true })).toBeVisible();
  await capture(page, "zsh の補完で git checkout のブランチ名の候補を出した状態");
  await closeCommand();

  await openCommand();
  await page.keyboard.type("!git push --");
  await expect(list.getByRole("option", { name: "--force", exact: true })).toBeVisible();
  await capture(page, "zsh の補完で git push のオプションの候補を出した状態");
  await closeCommand();

  await openCommand();
  await page.keyboard.type("!env shop-zshenv");
  await expect(list.getByRole("option", { name: "shop-zshenv-cmd", exact: true })).toBeVisible();
  await capture(page, ".zshenv で足した PATH のコマンドの候補を出した状態");
  await closeCommand();

  await openCommand();
  await page.keyboard.type("!git shop");
  const completion = page.getByLabel("補完の候補", { exact: true });
  await expect(completion).toBeVisible();
  await expect(completion).toBeHidden();
  await expect(list).toBeHidden();
  await expect(page.getByRole("option", { name: "shopcmd", exact: true })).toHaveCount(0);
  await closeCommand();

  await openCommand();
  await page.keyboard.type("!cat sr");
  await expect(list.getByRole("option", { name: "src/", exact: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(input).toHaveValue("!cat src/");
  await expect(list.getByRole("option", { name: "src/index.ts", exact: true })).toBeVisible();
  await capture(page, "zsh の補完でディレクトリを入れて中身の候補を並べた状態");
  await closeCommand();
});

test("（US-098）:r! で出力を入力欄のカーソルの行の下に入れ、u で取り消し、終了コードが 0 以外なら結果の画面を出す", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (["warning", "error"].includes(message.type())) errors.push(message.text());
  });
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(prompt).toBeFocused();
  const lines = page.locator('[aria-label="指示"] .cm-line');
  const input = page.getByRole("textbox", { name: "コマンド", exact: true });

  await page.keyboard.press("Escape");
  await page.keyboard.press(":");
  await expect(input).toBeFocused();
  await page.keyboard.type("r!printf 'x\\ny\\n'");
  await page.keyboard.press("Enter");
  await expect.poll(() => lines.allTextContents()).toEqual(["", "x", "y"]);
  await capture(page, ":r! で出力を入力欄のカーソルの行の下に入れた状態");
  await page.keyboard.press("i");
  await page.keyboard.type("Z");
  await expect.poll(() => lines.allTextContents()).toEqual(["", "x", "Zy"]);
  await page.keyboard.press("Escape");
  await page.keyboard.press("u");
  await expect.poll(() => lines.allTextContents()).toEqual(["", "x", "y"]);
  await page.keyboard.press("u");
  await expect.poll(() => lines.allTextContents()).toEqual([""]);
  await page.keyboard.press(":");
  await page.keyboard.type("r!printf 'z\\n'; exit 3");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "コマンドの実行結果" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("header")).toContainText("r!printf 'z\\n'; exit 3");
  await expect(dialog).toHaveAttribute("data-state", "result");
  await expect(dialog.locator("header .ml-auto")).toHaveText(/\S/);
  await expect.poll(() => lines.allTextContents()).toEqual([""]);
  await capture(page, ":r! の終了コードが 0 以外の結果の画面");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(prompt).toBeFocused();
  expect(errors).toEqual([]);
});
