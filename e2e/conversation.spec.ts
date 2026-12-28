import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { databasePath } from "./database-path";
import { capture } from "./evidence";
import {
  conversationFrame,
  openConversationStarter,
  startInProjectDirectory,
} from "./start-conversation";

test("（US-065）一覧で Space n を押し、プロジェクトの欄に名前の一部を打って候補から選ぶと「worktree を作って始める」が選ばれ、Enter を押すと作成を待たずに会話が開き、作成中に送った指示が作成の終わりに届く", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  const cwd = realpathSync(mkdtempSync(join(home, "start-worktree-")));
  const id = basename(cwd);
  const db = new Database(databasePath(home), { fileMustExist: true });
  db.pragma("foreign_keys = ON");
  try {
    execFileSync("git", ["init", "-q", "-b", "main", cwd]);
    execFileSync("git", [
      "-C",
      cwd,
      "-c",
      "user.name=E2E",
      "-c",
      "user.email=e2e@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-qm",
      "initial",
      "--allow-empty",
    ]);
    const hook = join(cwd, ".git", "hooks", "post-checkout");
    writeFileSync(hook, "#!/bin/sh\nsleep 5\n");
    chmodSync(hook, 0o755);
    db.prepare(
      "INSERT INTO projects(id,name,path,default_branch,workspace_id) VALUES (?, ?, ?, 'main','01J0000000000000000000000W')",
    ).run(id, "warehouse-api", cwd);
    await page.goto("/");
    await expect(
      page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
    ).toBeFocused();

    const starter = await openConversationStarter(page);
    await expect(starter.field).toBeFocused();
    await page.keyboard.type("house");
    await expect(starter.candidate("warehouse-api")).toHaveAttribute("aria-selected", "true");
    await capture(page, "プロジェクトの名前の一部を打って候補が並んだ状態");
    await page.keyboard.press("Enter");
    await expect(starter.field).toHaveValue("warehouse-api");
    await expect(
      starter.dialog.getByRole("button", { name: "worktree を作って始める" }),
    ).toHaveAttribute("aria-describedby");
    await capture(page, "「worktree を作って始める」を選んだ状態");
    const created = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/conversations" &&
        response.request().method() === "POST",
    );
    await page.keyboard.press("Enter");

    const { conversation } = (await (await created).json()) as {
      conversation: { id: string; worktree: { name: string } };
    };
    await expect(page).toHaveURL(`/conversations/${conversation.id}`);
    await expect(starter.dialog).toHaveCount(0);
    const prompt = page.getByRole("textbox", { name: "指示", exact: true });
    await expect(prompt).toBeFocused();
    await expect(page.getByText(/worktree を作成しています…/)).toBeVisible();
    await expect(
      page.getByRole("status").filter({
        hasText:
          /worktree を用意しています|既定ブランチを取得しています|チェックアウトとリポジトリのフックを実行しています|作った worktree を確かめています/,
      }),
    ).toBeVisible();
    await capture(page, "worktree を作成中の会話の画面");
    await page.keyboard.insertText("予約の変更手順を確認して");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect(page.getByText("届く前の指示: 予約の変更手順を確認して")).toBeVisible();
    await capture(page, "作成中に指示を預けた状態");
    await expect(page.getByText("予約の変更手順を確認しました。", { exact: false })).toBeVisible({
      timeout: 15_000,
    });
    await capture(page, "作成が終わり預けた指示が AI に届いた状態");
  } finally {
    try {
      db.transaction(() => {
        db.prepare("DELETE FROM conversations WHERE project_id = ?").run(id);
        db.prepare("DELETE FROM worktrees WHERE project_id = ?").run(id);
        db.prepare("DELETE FROM projects WHERE id = ?").run(id);
      })();
    } finally {
      db.close();
      rmSync(cwd, { recursive: true, force: true });
    }
  }
});

test("キーだけで会話を始め、指示を送り、2 問に答えると AI が続きを返す", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  await page.goto("/");
  const inbox = page.getByRole("region", { name: "一覧", exact: true });
  await expect(inbox.getByRole("listbox")).toBeFocused();

  await startInProjectDirectory(page, "shop-api");

  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const conversation = conversationFrame(page);
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await capture(page, "新しい会話を開いた状態");
  await page.keyboard.type("予約 API を作って");
  await capture(page, "指示を入力した状態");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");

  await expect(conversation.locator(".cm-kind-ask")).toHaveCount(2);
  await capture(page, "AI が質問を 2 問出した状態");
  await page.keyboard.press("1");
  await page.keyboard.press("Enter");
  await expect(conversation.locator(".cm-menu-done")).toHaveCount(1);
  await page.keyboard.press("4");
  await page.keyboard.press("Enter");
  await expect(conversation.locator(".cm-menu-done")).toHaveCount(2);
  await capture(page, "2 問に答え、まとめて送る前の状態");
  await page.keyboard.press("6");
  await page.keyboard.press("Enter");

  await expect(
    conversation.getByText("選んだ方針で設計を進めます。", { exact: true }),
  ).toBeVisible();
  await capture(page, "回答を送り、AI の続きが表示された状態");
  expect(errors).toEqual([]);
});

test("（US-016）PC で 1 問だけで複数選べない質問の選択肢を選ぶと、そのまま回答が送られて AI が続きを進める", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const conversation = conversationFrame(page);
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(prompt).toBeFocused();
  await page.keyboard.type("PC で 1 問の選択肢に答える");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");

  await expect(conversation.getByText("Q1. 戻す方法は?", { exact: true })).toBeVisible();
  await expect(conversation.getByText(/回答をまとめて送る/)).toHaveCount(0);
  await capture(page, "PC で 1 問の質問と選択肢が出る");

  const scroller = conversation.locator(".cm-scroller");
  const active = conversation.locator(".cm-activeLine");
  const option = conversation.locator(".cm-line").filter({ hasText: "1.  A. 定期処理" });
  const inView = async (locator: ReturnType<typeof conversation.locator>) => {
    const box = await locator.boundingBox();
    const clip = await scroller.boundingBox();
    if (!box || !clip) return false;
    return box.y + box.height > clip.y + 1 && box.y < clip.y + clip.height - 1;
  };
  await expect.poll(() => inView(option)).toBe(true);
  const before = {
    scrollTop: await scroller.evaluate((element) => element.scrollTop),
    optionTop: (await option.boundingBox())!.y,
  };
  let releaseAnswer = () => {};
  const answerGate = new Promise<void>((resolve) => {
    releaseAnswer = resolve;
  });
  const gated = (url: URL) => url.pathname.endsWith("/answers/send");
  await page.route(gated, async (route) => {
    await answerGate;
    await route.continue();
  });
  try {
    await page.keyboard.press("1");
    await page.keyboard.press("Enter");
    await expect(active).toContainText("定期処理");
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    const after = {
      scrollTop: await scroller.evaluate((element) => element.scrollTop),
      optionTop: (await option.boundingBox())!.y,
    };
    expect(after).toEqual(before);
    const sent = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/answers/send") &&
        response.request().method() === "POST",
    );
    releaseAnswer();
    await sent;
  } finally {
    releaseAnswer();
    await page.unroute(gated);
  }

  await expect(conversation.getByText("Q1: 定期処理", { exact: true })).toBeVisible();
  await expect(conversation.getByText("選んだ方法で進めます。", { exact: true })).toBeVisible();
  await capture(page, "選択肢を選ぶとそのまま回答が送られ AI が続きを書く");
  await expect
    .poll(async () => {
      const text = (await active.textContent()) ?? "";
      return /^続きの出力 \d+$/.test(text) && (await inView(active));
    })
    .toBe(true);
  await expect(conversation.getByText("続きの出力 12", { exact: true })).toBeVisible();
  await expect(active).toHaveText("続きの出力 12");
  await expect.poll(() => inView(active)).toBe(true);
  const gap = await scroller.evaluate((element) => {
    const line = element.querySelector(".cm-activeLine");
    return line
      ? element.getBoundingClientRect().bottom - line.getBoundingClientRect().bottom
      : Number.POSITIVE_INFINITY;
  });
  expect(gap).toBeLessThanOrEqual(40);
  await capture(page, "回答のあともカーソルが末尾にあり続く AI の出力について行く");
  expect(errors).toEqual([]);
});

test("（US-016）PC で質問ツールの質問の自由回答に画像を貼って答え、「決める」を押すと、質問と回答と画像が会話に残り、AI が続きを進める", async ({
  page,
  context,
  baseURL,
}) => {
  await context.grantPermissions(["clipboard-write"], { origin: baseURL });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  let markTurnEnd = () => {};
  const turnEnd = new Promise<void>((resolve) => {
    markTurnEnd = resolve;
  });
  await page.routeWebSocket("**/ws", (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => {
      const notice = JSON.parse(message.toString()) as {
        type?: string;
        payload?: { type?: string };
      };
      if (notice.type === "event" && notice.payload?.type === "turn_end") markTurnEnd();
      socket.send(message);
    });
  });
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const conversation = conversationFrame(page);
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(prompt).toBeFocused();
  await page.keyboard.type("PC で画像を添えて答える");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");

  await expect(conversation.getByText(/画面の期限はどうしますか\?/)).toBeVisible();
  await capture(page, "PC で質問と選択肢が出る");
  await page.keyboard.press("3");
  await page.keyboard.press("Enter");
  const answer = page.getByRole("textbox", { name: "Q1 への回答" });
  await expect(answer).toBeFocused();
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#2f6fdf";
    context.fillRect(0, 0, 1280, 720);
    context.fillStyle = "#f4b400";
    context.fillRect(320, 180, 640, 360);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("no png"))), "image/png"),
    );
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  });
  await page.keyboard.press("ControlOrMeta+v");
  const thumbnail = page
    .getByRole("listbox", { name: "貼った画像" })
    .getByRole("option", { name: "画像 1" })
    .getByRole("img", { name: "画像 1" });
  await expect(thumbnail).toBeVisible();
  await expect
    .poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  await capture(page, "PC の回答の入力欄に画像を貼った状態");
  await expect(conversation.getByText(/回答をまとめて送る/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(conversation.getByText("回答を受け取りました。", { exact: true })).toBeVisible();
  await expect(conversation.getByText(/画面の期限はどうしますか\?/)).toBeVisible();
  const sent = conversation.locator(".cm-kind-image").getByRole("img", { name: "画像 1 / 1" });
  await expect(sent).toBeVisible();
  await expect
    .poll(() => sent.evaluate((image: HTMLImageElement) => image.naturalWidth), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  await expect(conversation.locator(".cm-kind-image")).toHaveCount(1);
  await turnEnd;
  await page.keyboard.press("g");
  await page.keyboard.press("g");
  await sent.evaluate((img) => img.scrollIntoView({ block: "center" }));
  await expect
    .poll(async () => {
      await sent.evaluate((img) => img.scrollIntoView({ block: "center" }));
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
      );
      return sent.evaluate((img) => {
        const rect = img.getBoundingClientRect();
        return rect.top >= 0 && rect.bottom <= window.innerHeight;
      });
    })
    .toBe(true);
  await capture(page, "回答を送ると質問と回答の画像が残り AI が続きを書く");
  expect(errors).toEqual([]);
});

test("（US-016）PC で「選択肢にない (自由に書く)」から入力欄を開いて答え、質問と回答が会話に残る", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const conversation = conversationFrame(page);
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(prompt).toBeFocused();
  await page.keyboard.type("選択肢にない答えを試す");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");

  await expect(conversation.getByText(/自由記述の期限はどうしますか\?/)).toBeVisible();
  await capture(page, "PC で質問と選択肢が出る");

  await page.keyboard.press("3");
  await page.keyboard.press("Enter");
  const answer = page.getByRole("textbox", { name: "Q1 への回答" });
  await expect(answer).toBeFocused();
  await page.keyboard.type("45 分にしたい");
  await capture(page, "選択肢にない自由記述の入力欄に書いた状態");
  await expect(conversation.getByText(/回答をまとめて送る/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(conversation.getByText("回答を受け取りました。", { exact: true })).toBeVisible();
  await expect(conversation.getByText(/45 分にしたい/).first()).toBeVisible();
  await expect(conversation.getByText(/自由記述の期限はどうしますか\?/)).toBeVisible();
  await capture(page, "回答を送ると質問と回答が残り AI が続きを書く");
});

test("（US-046）指示をまだ送っていない会話でも、入力欄の先頭で / を打つとスキルが候補のウィンドウに並び、Ctrl+n で選んで Enter を押すと /<スキルの名前> が入力欄に入る", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(prompt).toBeFocused();
  await capture(page, "指示を送っていない新しい会話");
  await page.keyboard.type("/dev");
  const candidates = page.getByLabel("補完の候補", { exact: true }).getByRole("option");
  await expect(candidates.locator("span:first-child")).toHaveText(["/dev-impl", "/dev-spec"]);
  await capture(page, "/dev を打ってスキルの候補のウィンドウが出た状態");
  await page.keyboard.press("Control+n");
  await expect(candidates.nth(1)).toHaveAttribute("aria-selected", "true");
  await capture(page, "Ctrl+n で 2 件目の候補を選んだ状態");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("補完の候補", { exact: true })).toBeHidden();
  await expect.poll(() => prompt.evaluate((element) => element.textContent)).toBe("/dev-spec ");
  await capture(page, "選んだスキルが入力欄に入った状態");
});

test("会話の入力欄に 3 行書き、3 行目で @ に続けてファイルの名前の一部を打つと、補完のウィンドウが 3 行目のすぐ上に出て、ウィンドウの下端が 3 行目の上端にそろい、1 行目と 2 行目に重なる", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータディレクトリがありません。");
  const file = join(home, "shop-api", "placement-notes.md");
  writeFileSync(file, "置き場所の確認");
  try {
    await page.goto("/");
    await expect(
      page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
    ).toBeFocused();
    await startInProjectDirectory(page, "shop-api");
    await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
    const prompt = page.getByRole("textbox", { name: "指示", exact: true });
    await expect(prompt).toBeFocused();
    await page.keyboard.type("一行目");
    await page.keyboard.press("Enter");
    await page.keyboard.type("二行目");
    await page.keyboard.press("Enter");
    await page.keyboard.type("@placement");
    const completion = page.getByLabel("補完の候補", { exact: true });
    await expect(completion.getByRole("option")).toHaveCount(1);
    await expect
      .poll(() =>
        completion.evaluate((element) => {
          const third = document.querySelectorAll('[aria-label="指示"] .cm-line')[2]!;
          const range = document.createRange();
          range.selectNodeContents(third);
          const bottom = element.getBoundingClientRect().bottom;
          return {
            gap: Math.abs(bottom - range.getBoundingClientRect().top) <= 1,
            belowFrameTop: bottom > element.parentElement!.getBoundingClientRect().top,
          };
        }),
      )
      .toEqual({ gap: true, belowFrameTop: true });
    await capture(page, "3 行目で @ を打ち、補完のウィンドウが 3 行目のすぐ上に出た状態");
  } finally {
    unlinkSync(file);
  }
});

test("主のウィンドウに Vim の検索のメッセージが出ているときも、入力欄の補完のウィンドウはそのメッセージより手前に出る", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(prompt).toBeFocused();
  const conversation = conversationFrame(page);
  await conversation.getByRole("textbox", { name: "バッファ" }).click();
  await page.keyboard.press("/");
  await page.keyboard.type("LOCAL/m");
  await page.keyboard.press("Enter");
  await expect(conversation.locator(".cm-vim-message")).toBeVisible();
  await prompt.click();
  await page.keyboard.type("/dev");
  const completion = page.getByLabel("補完の候補", { exact: true });
  await expect(completion.getByRole("option")).toHaveCount(2);
  await expect
    .poll(() =>
      completion.evaluate((element) => {
        const message = document.querySelector(".cm-vim-message");
        if (!message) return null;
        const a = element.getBoundingClientRect();
        const b = message.getBoundingClientRect();
        const left = Math.max(a.left, b.left);
        const top = Math.max(a.top, b.top);
        const right = Math.min(a.right, b.right);
        const bottom = Math.min(a.bottom, b.bottom);
        if (right <= left || bottom <= top) return { overlap: false };
        const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        return { overlap: true, inWindow: hit !== null && element.contains(hit) };
      }),
    )
    .toEqual({ overlap: true, inWindow: true });
  await capture(
    page,
    "主のウィンドウの Vim のメッセージの上に、入力欄の補完のウィンドウが重なった状態",
  );
});

test("（US-014）開発者の発言の直後に AI がツールを続けて実行すると、「AI」の札の下に「▸ ツールの実行を表示 (n 件)」の 1 行だけが並び、その行の Enter でツールの実行が並び、結果の行の Enter で開閉できる", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const conversation = conversationFrame(page);
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.type("テストを実行して、Issue #4201 の内容も確認して");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");

  const lines = conversation.locator(".cm-line");
  const group = lines.filter({ hasText: "ツールの実行を表示 (2 件)" });
  const bash = lines.filter({ hasText: "● Bash(vp test --run)" });
  const bashSummary = bash.locator("xpath=following-sibling::div[1]");
  const read = lines.filter({ hasText: "● Read(src/payment.ts)" });
  const readSummary = read.locator("xpath=following-sibling::div[1]");
  await expect(group).toBeVisible();
  await expect(group).toHaveClass(/cm-band-ai/);
  await expect(group).not.toHaveClass(/cm-ai-bullet/);
  await expect(bash).toHaveCount(0);
  await expect(read).toHaveCount(0);
  await expect(lines.filter({ hasText: "会話を開く" })).toHaveCount(0);
  await capture(page, "ツールの実行が 1 行に畳まれた会話");

  await page.keyboard.press("/");
  await page.keyboard.type("ツールの実行を表示");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  const openedGroup = lines.filter({ hasText: "ツールの実行を隠す (2 件)" });
  await expect(openedGroup).toBeVisible();
  await expect(openedGroup.locator("xpath=following-sibling::div[1]")).toHaveText(
    /● Bash\(vp test --run\)/,
  );
  await expect(bashSummary).toContainText("▸ 結果を表示");
  await expect(readSummary).toContainText("▸ 結果を表示");
  await expect(bash.locator("xpath=following-sibling::div[2]")).toHaveText(
    /● Read\(src\/payment\.ts\)/,
  );
  await expect(lines.filter({ hasText: "会話を開く" })).toHaveCount(0);
  await capture(page, "ツールの実行のまとまりを開いた会話");

  await page.keyboard.press("/");
  await page.keyboard.type("結果を表示");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(bashSummary).toContainText("▾ 結果を隠す");
  const run = lines.filter({ hasText: "RUN  会話のテスト" });
  await expect(run).toBeVisible();
  await expect(run.locator("xpath=following-sibling::div[1]")).toContainText("✓ 会話を開く");
  await expect(run.locator("xpath=following-sibling::div[2]")).toContainText("1 passed");
  await expect(readSummary).toContainText("▸ 結果を表示");
  await capture(page, "Bash の結果を開いた会話");

  await page.keyboard.press("Enter");
  await expect(bashSummary).toContainText("▸ 結果を表示");
  await expect(lines.filter({ hasText: "会話を開く" })).toHaveCount(0);
  await capture(page, "Bash の結果を畳み直した会話");

  await page.keyboard.press("/");
  await page.keyboard.type("ツールの実行を隠す");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(group).toBeVisible();
  await expect(bash).toHaveCount(0);
  await capture(page, "ツールの実行のまとまりを畳み直した会話");
});

test("（US-024）入力欄を開いても左のツリーとほかのウィンドウの高さは変わらず、置いた先のウィンドウだけが縮む", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(prompt).toBeFocused();
  await page.keyboard.type("更新の結果を表にまとめて");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  const conversation = conversationFrame(page);
  await expect(
    conversation.getByText("次の文では、失敗した場合の動作を説明します。", { exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("作業中の状況")).toHaveCount(0);
  await expect(prompt).toHaveCount(0);
  const height = async (locator: ReturnType<typeof page.locator>) =>
    (await locator.boundingBox())!.height;
  const promptOuter = () =>
    prompt.evaluate((element) => {
      const frame = element.closest(".cm-editor")!.parentElement!.parentElement as HTMLElement;
      const style = getComputedStyle(frame);
      return (
        frame.getBoundingClientRect().height +
        parseFloat(style.marginTop) +
        parseFloat(style.marginBottom)
      );
    });
  const tree = page.locator("[data-tree-panel]");
  const before = { main: await height(conversation), tree: await height(tree) };
  await page.keyboard.press("i");
  await expect(prompt).toBeFocused();
  const promptHeight = await promptOuter();
  const after = { main: await height(conversation), tree: await height(tree) };
  expect(Math.abs(before.main - after.main - promptHeight)).toBeLessThanOrEqual(1);
  expect(Math.abs(before.tree - after.tree)).toBeLessThanOrEqual(1);
  await capture(page, "入力欄を開いた画面");
});

test("（US-077）AI の発言のリストの中のコードの囲みは、コードの行の地の左端と字下げを、囲みの記号の行の箱の左端とリストの字下げに揃える", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(prompt).toBeFocused();
  await page.keyboard.type("囲みの地の位置を確かめて");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  const conversation = conversationFrame(page);
  const buffer = conversation.getByRole("textbox", { name: "バッファ" });
  await expect(
    buffer.locator(".cm-file-code-line").filter({ hasText: "contentBlockDelta" }),
  ).toBeVisible();
  const measured = await buffer.evaluate((content) => {
    const lines = [...content.querySelectorAll<HTMLElement>(".cm-line")];
    const px = (value: string) => Number.parseFloat(value);
    const boxLeft = (line: HTMLElement) => px(getComputedStyle(line, "::before").left);
    const paddingLeft = (line: HTMLElement) => px(getComputedStyle(line).paddingLeft);
    const pad = lines.find((line) => line.classList.contains("cm-file-code-pad-top"))!;
    const code = lines.find((line) => line.textContent?.includes("contentBlockDelta"))!;
    const indented = lines.find((line) => line.textContent === "indented")!;
    const heading = lines.find((line) => line.classList.contains("cm-file-heading-1"))!;
    return {
      pad: { boxLeft: boxLeft(pad), paddingLeft: paddingLeft(pad) },
      code: { boxLeft: boxLeft(code), paddingLeft: paddingLeft(code) },
      indented: { boxLeft: boxLeft(indented), paddingLeft: paddingLeft(indented) },
      heading: {
        paddingLeft: paddingLeft(heading),
        underlineLeft: px(getComputedStyle(heading, "::after").left),
        markerWidth: px(getComputedStyle(heading.querySelector(".cm-file-marker")!).width),
      },
    };
  });
  expect(measured).toEqual({
    pad: { boxLeft: 40, paddingLeft: 40 },
    code: { boxLeft: 40, paddingLeft: 56 },
    indented: { boxLeft: 40, paddingLeft: 56 },
    heading: { paddingLeft: 40, underlineLeft: 40, markerWidth: 30 },
  });
  await capture(page, "AI の発言のリストの中のコードの囲みの地が箱の左端と揃った状態");
});
