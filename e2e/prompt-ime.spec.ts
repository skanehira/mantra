import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { capture } from "./evidence";
import { conversationFrame, startInProjectDirectory } from "./start-conversation";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1440), height: 900 } });

test.beforeAll(() => {
  const configured = process.env.MANTRA_ANTHY_DIC;
  const candidates = configured
    ? [configured]
    : [
        join(homedir(), ".local/share/anthy-unicode/anthy.dic"),
        join(homedir(), ".nix-profile/share/anthy-unicode/anthy.dic"),
        "/opt/homebrew/share/anthy-unicode/anthy.dic",
        "/usr/local/share/anthy-unicode/anthy.dic",
        "/usr/share/anthy-unicode/anthy.dic",
      ];
  if (!candidates.some((path) => existsSync(path)))
    throw new Error(
      "anthy-unicode の辞書が見つかりません。MANTRA_ANTHY_DIC に anthy.dic のパスを指定してから流してください",
    );
});

async function openConversationPrompt(page: Page) {
  await page.goto("/");
  await expect(
    page.getByRole("region", { name: "一覧", exact: true }).getByRole("listbox"),
  ).toBeFocused();
  await startInProjectDirectory(page, "shop-api");
  await expect(page).toHaveURL(/\/conversations\/[^/?]+$/);
  const conversation = conversationFrame(page);
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  return conversation;
}

const candidates = (page: Page) => page.getByRole("listbox", { name: "日本語入力の候補" });
const preedit = (page: Page) => page.locator(".cm-ime-preedit");

test("（US-085）入力欄の Insert で Ctrl+j を押し、nihongo と打って Space で変換し Enter で確定すると、入力欄の本文に「日本語」が入り、送るとその文が会話の開発者の発言に出る", async ({
  page,
}) => {
  const conversation = await openConversationPrompt(page);
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await page.keyboard.press("Control+j");
  await expect(page.getByText("INSERT", { exact: true })).toBeVisible();
  await page.keyboard.type("nihongo");
  await expect(candidates(page)).toBeVisible();
  await capture(page, "nihongo と打ち、未確定の文字と自動の候補が出た状態");
  await page.keyboard.press("Space");
  await expect(candidates(page)).toBeHidden();
  await expect(preedit(page)).toHaveText("日本語");
  await capture(page, "Space で変換した状態");
  await page.keyboard.press("Enter");
  await expect(prompt).toHaveText("日本語");
  await expect(preedit(page)).toHaveCount(0);
  await capture(page, "Enter で確定し、本文に入った状態");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  await expect(conversation.locator(".cm-kind-speaker")).toHaveCount(1);
  await expect(
    conversation.getByRole("textbox", { name: "バッファ" }).getByText("日本語", { exact: true }),
  ).toBeVisible();
  await capture(page, "送った文が会話の開発者の発言に出た状態");
});

test("（US-085）変換で文節を伸ばして 1 文節にし、候補を選び直して確定してから、画面を読み込み直して同じ読みを変換すると、確定したときと同じ文が 1 つの文節で出る", async ({
  page,
}) => {
  const saved: string[] = [];
  page.on("requestfinished", (request) => {
    if (request.method() === "PUT" && request.url().endsWith("/api/ime/learning"))
      saved.push(request.postData() ?? "");
  });
  const reading = "すまほ";
  const segments = preedit(page).locator(":scope > span");
  const conversation = await openConversationPrompt(page);
  await page.keyboard.press("Control+j");
  await page.keyboard.type("sumaho");
  await expect(candidates(page)).toBeVisible();
  await page.keyboard.press("Space");
  await expect(candidates(page)).toBeHidden();
  await expect.poll(() => segments.count()).toBeGreaterThan(1);
  const ordinary = (await preedit(page).textContent()) ?? "";
  await capture(page, "sumaho を変換し、2 つ以上の文節に分かれた状態");
  for (let press = 0; press < reading.length && (await segments.count()) > 1; press++)
    await page.keyboard.press("Control+o");
  await expect(segments).toHaveCount(1);

  await page.keyboard.press("Space");
  const options = candidates(page).getByRole("option");
  let chosen = reading;
  for (let index = 1; chosen === reading || chosen === ordinary; index++) {
    if (index > 1) await page.keyboard.press("Control+n");
    await expect(options.nth(index)).toHaveAttribute("aria-selected", "true");
    chosen = (await preedit(page).textContent()) ?? "";
  }
  await capture(page, "1 文節にして候補を選び直した状態");
  await page.keyboard.press("Enter");
  await expect(preedit(page)).toHaveCount(0);
  await expect
    .poll(() =>
      saved.some((body) =>
        (JSON.parse(body) as { files: { name: string; content: string }[] }).files.some(
          ({ name, content }) =>
            name === "private_words_default" &&
            Buffer.from(content, "base64").toString("utf8").includes(chosen),
        ),
      ),
    )
    .toBe(true);

  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(conversation.getByRole("textbox", { name: "バッファ" })).toBeFocused();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
  await page.keyboard.press("Control+j");
  await page.keyboard.type("sumaho");
  await expect(candidates(page)).toBeVisible();
  await page.keyboard.press("Space");
  await expect(preedit(page)).toHaveText(chosen);
  await expect(segments).toHaveCount(1);
  await capture(page, "読み込み直した後、確定した文が 1 つの文節で出た状態");
});

test("（US-085）入力欄に 3 行書き、3 行目の末尾で日本語入力をオンにして hontou と打つと、候補のウィンドウが 3 行目のすぐ上に出て、ウィンドウの下端が 3 行目の上端にそろい、1 行目と 2 行目に重なる", async ({
  page,
}) => {
  await openConversationPrompt(page);
  await page.keyboard.type("first line");
  await page.keyboard.press("Enter");
  await page.keyboard.type("second line");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Control+j");
  await page.keyboard.type("hontou");
  await expect(candidates(page)).toBeVisible();
  const window = page.getByLabel("日本語入力の候補のウィンドウ", { exact: true });
  await expect
    .poll(() =>
      window.evaluate((element) => {
        const bottom = element.getBoundingClientRect().bottom;
        const preedit = document.querySelector(".cm-ime-preedit")!.getBoundingClientRect();
        return {
          gap: Math.abs(bottom - preedit.top) <= 1,
          belowFrameTop: bottom > element.parentElement!.getBoundingClientRect().top,
        };
      }),
    )
    .toEqual({ gap: true, belowFrameTop: true });
  await capture(page, "3 行目で hontou と打ち、候補のウィンドウが 3 行目のすぐ上に出た状態");
});

test("（US-085）主のウィンドウに Vim の検索のメッセージが出ているときも、日本語入力の候補のウィンドウはそのメッセージより手前に出る", async ({
  page,
}) => {
  const conversation = await openConversationPrompt(page);
  await conversation.getByRole("textbox", { name: "バッファ" }).click();
  await page.keyboard.press("/");
  await page.keyboard.type("LOCAL/m");
  await page.keyboard.press("Enter");
  await expect(conversation.locator(".cm-vim-message")).toBeVisible();
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await prompt.click();
  await page.keyboard.press("Control+j");
  await page.keyboard.type("ha");
  await expect(candidates(page)).toBeVisible();
  const window = page.getByLabel("日本語入力の候補のウィンドウ", { exact: true });
  await expect
    .poll(() =>
      window.evaluate((element) => {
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
    "主のウィンドウの Vim のメッセージの上に、日本語入力の候補のウィンドウが重なった状態",
  );
});

test("（US-085）入力欄に画像を貼って画像の段が増えたときも、入力欄の Vim の検索のメッセージは補完・日本語入力の候補のウィンドウより後ろに隠れる", async ({
  page,
  context,
  baseURL,
}) => {
  await context.grantPermissions(["clipboard-write"], { origin: baseURL });
  await page.setViewportSize({ width: 900, height: 800 });
  await openConversationPrompt(page);
  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 1280;
    canvas.height = 720;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#2f6fdf";
    context.fillRect(0, 0, 1280, 720);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("no png"))), "image/png"),
    );
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  });
  for (let index = 0; index < 16; index += 1) await page.keyboard.press("ControlOrMeta+v");
  await expect(page.getByRole("listbox", { name: "貼った画像" }).getByRole("option")).toHaveCount(
    16,
  );
  await page.locator("[data-main-window] .cm-content").first().click();
  await page.keyboard.press("/");
  await page.keyboard.type("zzz");
  await page.keyboard.press("Enter");
  await page.locator('[aria-label="指示"] .cm-content').click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("n");
  const message = page.locator('[aria-label="指示"] .cm-vim-message');
  await expect(message).toBeVisible();
  await page.keyboard.press("i");
  await page.keyboard.type("/dev");
  const completion = page.getByLabel("補完の候補", { exact: true });
  await expect(completion.getByRole("option")).toHaveCount(2);
  await expect
    .poll(() =>
      completion.evaluate((element) => {
        const target = document.querySelector('[aria-label="指示"] .cm-vim-message');
        if (!target) return null;
        const a = element.getBoundingClientRect();
        const b = target.getBoundingClientRect();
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
    "画像を貼った入力欄の Vim のメッセージの上に、入力欄の補完のウィンドウが重なった状態",
  );
  await page.keyboard.press("Control+e");
  for (let index = 0; index < 4; index += 1) await page.keyboard.press("Backspace");
  await page.keyboard.press("Control+j");
  await page.keyboard.type("ha");
  await expect(candidates(page)).toBeVisible();
  const window = page.getByLabel("日本語入力の候補のウィンドウ", { exact: true });
  await expect
    .poll(() =>
      window.evaluate((element) => {
        const target = document.querySelector('[aria-label="指示"] .cm-vim-message');
        if (!target) return null;
        const a = element.getBoundingClientRect();
        const b = target.getBoundingClientRect();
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
    "画像を貼った入力欄の Vim のメッセージの上に、日本語入力の候補のウィンドウが重なった状態",
  );
});

test("（US-085）入力欄の Insert で Ctrl+j を押すと、カーソルの右上に「あ」が出て 1 秒たつと消え、ステータス行のモードの札は「INSERT」のままである", async ({
  page,
}) => {
  await openConversationPrompt(page);
  await capture(page, "入力欄を開き、挿入モードでまだ入力していない状態");
  await page.keyboard.press("Control+j");
  const label = page.getByRole("status", { name: "入力モード" });
  await expect(label).toBeVisible();
  await expect(label).toHaveText("あ");
  await expect(page.getByText("INSERT", { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      label.evaluate((element) => {
        const frame = element.parentElement!;
        const cursor = frame.querySelector(".cm-cursor-primary");
        if (!cursor) return null;
        const cursorRect = cursor.getBoundingClientRect();
        const labelRect = element.getBoundingClientRect();
        const frameRect = frame.getBoundingClientRect();
        const inner = {
          left: frameRect.left + frame.clientLeft,
          top: frameRect.top + frame.clientTop,
          right: frameRect.left + frame.clientLeft + frame.clientWidth,
          bottom: frameRect.top + frame.clientTop + frame.clientHeight,
        };
        return {
          rightGap: Math.abs(labelRect.left - (cursorRect.right + 4)) <= 1,
          topGap: Math.abs(labelRect.bottom - (cursorRect.top - 4)) <= 1,
          inside:
            labelRect.left >= inner.left &&
            labelRect.top >= inner.top &&
            labelRect.right <= inner.right &&
            labelRect.bottom <= inner.bottom,
        };
      }),
    )
    .toEqual({ rightGap: true, topGap: true, inside: true });
  await capture(page, "Ctrl+j を押し、カーソルの右上に入力モードの「あ」の札が出た状態");
  await page.keyboard.press("Control+j");
  await expect(label).toHaveText("直");
  await expect(page.getByText("INSERT", { exact: true })).toBeVisible();
  await capture(page, "Ctrl+j をもう一度押し、入力モードの「直」の札が出た状態");
});
