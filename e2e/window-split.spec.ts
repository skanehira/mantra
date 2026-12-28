import { expect, test } from "@playwright/test";
import Database from "better-sqlite3";
import { capture } from "./evidence";
import { databasePath } from "./database-path";
import { replaceSearchText } from "./ime";

const chatId = "00000000000000000000000201";
const title = "分割の元になる会話";

function withDatabase(work: (db: Database.Database) => void) {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  const db = new Database(databasePath(home), { fileMustExist: true });
  try {
    db.pragma("foreign_keys = ON");
    db.transaction(() => work(db)).immediate();
  } finally {
    db.close();
  }
}

test.beforeAll(() =>
  withDatabase((db) => {
    const at = Date.now();
    const { path: cwd } = db
      .prepare("SELECT path FROM projects WHERE id = 'e2e-shop-api'")
      .get() as { path: string };
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,last_seq,last_activity_at) VALUES (?,'e2e-shop-api','chat',?,?,'idle',1,?)",
    ).run(chatId, cwd, title, at);
    db.prepare(
      "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES (?,1,'assistant_text',?,?)",
    ).run(chatId, JSON.stringify({ text: "元の会話の本文", parent_tool_use_id: null }), at);
  }),
);

test.afterAll(() =>
  withDatabase((db) => {
    db.prepare("DELETE FROM conversations WHERE id=?").run(chatId);
  }),
);

test.use({ viewport: { width: 1440, height: 900 } });

test("会話の画面で :new を実行するとモーダルが開き、プロジェクトを選んで始めると上下に分かれ、元の会話を上に残したまま下の分割ウィンドウに新しい会話が開いて入力欄にフォーカスがある", async ({
  page,
}) => {
  let created: string | undefined;
  try {
    await page.goto(`/conversations/${chatId}`);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
    await capture(page, "分割する前の会話の画面");

    await page.keyboard.press(":");
    await expect(page.getByRole("textbox", { name: "コマンド", exact: true })).toBeFocused();
    await page.keyboard.type("new");
    await page.keyboard.press("Enter");

    const dialog = page.getByRole("dialog", { name: "会話を始める" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("combobox", { name: "プロジェクト" })).toHaveValue("shop-api");
    await capture(page, ":new で開いた会話を始めるモーダル");

    const response = page.waitForResponse(
      (value) =>
        new URL(value.url()).pathname === "/api/conversations" &&
        value.request().method() === "POST",
    );
    await page.keyboard.press("l");
    await page.keyboard.press("Enter");
    const body = (await (await response).json()) as { conversation: { id: string } };
    created = body.conversation.id;
    await expect(page).toHaveURL(`/conversations/${created}`);
    await expect(dialog).toHaveCount(0);

    const splits = page.locator("[data-split-window]");
    await expect(splits).toHaveCount(2);
    const [upper, lower] = await Promise.all([
      splits.nth(0).boundingBox(),
      splits.nth(1).boundingBox(),
    ]);
    expect(upper).not.toBeNull();
    expect(lower).not.toBeNull();
    expect(Math.abs(upper!.height - lower!.height)).toBeLessThan(2);
    expect(lower!.y).toBeGreaterThanOrEqual(upper!.y + upper!.height - 1);
    expect(Math.abs(upper!.width - lower!.width)).toBeLessThan(2);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "新しい会話", exact: true })).toBeVisible();
    const prompt = page.getByRole("textbox", { name: "指示", exact: true });
    await expect(prompt).toBeFocused();
    await expect(page.getByRole("status").first()).toContainText("INSERT");
    await capture(page, "上下に分割され下の新しい会話の入力欄にフォーカスがある状態");
  } finally {
    if (created)
      withDatabase((db) => {
        db.prepare("DELETE FROM conversations WHERE id=?").run(created);
      });
  }
});

test("切り替えの窓で会話を選んで Ctrl+v を押すと、窓が閉じ、左右に画面が分かれて左の分割ウィンドウにその会話が開き、指示をまだ送っていないので入力欄にフォーカスがある", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  const secondId = "00000000000000000000000202";
  const secondTitle = "分割で開く会話";
  const db = new Database(databasePath(home), { fileMustExist: true });
  try {
    const { path: cwd } = db
      .prepare("SELECT path FROM projects WHERE id = 'e2e-shop-api'")
      .get() as { path: string };
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,last_seq,last_activity_at) VALUES (?,'e2e-shop-api','chat',?,?,'idle',0,?)",
    ).run(secondId, cwd, secondTitle, Date.now());
    await page.goto(`/conversations/${chatId}`);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("p");
    const dialog = page.getByRole("dialog", { name: "切り替える" });
    await expect(dialog.getByRole("combobox")).toBeFocused();
    await page.keyboard.type("分割で開く");
    await expect(dialog.getByRole("option", { selected: true })).toContainText(secondTitle);
    await capture(page, "切り替えの窓で分割して開く会話を選んだ状態");

    await page.keyboard.press("Control+v");
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/conversations/${secondId}$`));
    const splits = page.locator("[data-split-window]");
    await expect(splits).toHaveCount(2);
    const [left, right] = await Promise.all([
      splits.nth(0).boundingBox(),
      splits.nth(1).boundingBox(),
    ]);
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x + 1);
    expect(Math.abs(left!.width - right!.width)).toBeLessThan(2);
    await expect(
      splits.nth(0).getByRole("region", { name: secondTitle, exact: true }),
    ).toBeVisible();
    await expect(splits.nth(1).getByRole("region", { name: title, exact: true })).toBeVisible();
    const prompt = splits.nth(0).getByRole("textbox", { name: "指示", exact: true });
    await expect(prompt).toBeFocused();
    await expect(page.getByRole("status").first()).toContainText("INSERT");
    await capture(page, "切り替えの窓から左右に分割して左の分割ウィンドウに会話を開いた状態");
  } finally {
    db.prepare("DELETE FROM conversations WHERE id=?").run(secondId);
    db.close();
  }
});

test("左のツリーで会話の行にフォーカスを置いて Ctrl+v を押すと、左右に分割して新しい分割ウィンドウでその会話が開き、フォーカスが新しい分割ウィンドウに移る", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  const secondId = "00000000000000000000000203";
  const secondTitle = "分割で開く会話";
  const db = new Database(databasePath(home), { fileMustExist: true });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  try {
    const { path: cwd } = db
      .prepare("SELECT path FROM projects WHERE id = 'e2e-shop-api'")
      .get() as { path: string };
    const at = Date.now();
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,last_seq,last_activity_at) VALUES (?,'e2e-shop-api','chat',?,?,'idle',1,?)",
    ).run(secondId, cwd, secondTitle, at);
    db.prepare(
      "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES (?,1,'assistant_text',?,?)",
    ).run(secondId, JSON.stringify({ text: "分割で開く会話の本文", parent_tool_use_id: null }), at);
    await page.goto(`/conversations/${chatId}`);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
    const tree = page.locator("[data-tree-panel]");
    await tree.getByRole("button", { name: "shop-api を開閉" }).click();
    const row = tree.locator(`button[data-focus="project:e2e-shop-api:conversation:${secondId}"]`);
    await expect(row).toBeVisible();
    await row.focus();
    await expect(row).toBeFocused();
    await capture(page, "左のツリーで分割して開く会話の行にフォーカスがある状態");
    await page.keyboard.press("Control+v");
    await expect(page).toHaveURL(new RegExp(`/conversations/${secondId}$`));
    const splits = page.locator("[data-split-window]");
    await expect(splits).toHaveCount(2);
    const [left, right] = await Promise.all([
      splits.nth(0).boundingBox(),
      splits.nth(1).boundingBox(),
    ]);
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x + 1);
    expect(Math.abs(left!.width - right!.width)).toBeLessThan(2);
    await expect(
      splits.nth(0).getByRole("region", { name: secondTitle, exact: true }),
    ).toBeVisible();
    await expect(splits.nth(1).getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(
      splits.nth(0).getByRole("textbox", { name: "バッファ", exact: true }),
    ).toBeFocused();
    await capture(page, "左のツリーから左右に分割して左の分割ウィンドウにフォーカスがある状態");
    expect(errors).toEqual([]);
  } finally {
    db.prepare("DELETE FROM conversations WHERE id=?").run(secondId);
    db.close();
  }
});

test("通知の領域で通知のカードにフォーカスがあるとき Ctrl+v を押すと、通知を消して通知の領域を閉じ、左右に分割して左の新しい分割ウィンドウにその通知の開き先が開いてフォーカスが移る", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  const secondId = "00000000000000000000000204";
  const secondTitle = "通知から開く会話";
  const notificationId = "n-split-204";
  const db = new Database(databasePath(home), { fileMustExist: true });
  try {
    const { path: cwd } = db
      .prepare("SELECT path FROM projects WHERE id = 'e2e-shop-api'")
      .get() as { path: string };
    const at = Date.now();
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,last_seq,last_activity_at) VALUES (?,'e2e-shop-api','chat',?,?,'idle',1,?)",
    ).run(secondId, cwd, secondTitle, at);
    db.prepare(
      "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES (?,1,'assistant_text',?,?)",
    ).run(
      secondId,
      JSON.stringify({ text: "通知から開く会話の本文", parent_tool_use_id: null }),
      at,
    );
    db.prepare(
      "INSERT INTO notifications(id,target_kind,target_id,reason,title,body,created_at) VALUES (?,'conversation',?,'waiting',?,?,?)",
    ).run(notificationId, secondId, secondTitle, "通知の本文", at);
    await page.goto(`/conversations/${chatId}`);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("u");
    const list = page.getByRole("listbox", { name: "通知の一覧" });
    await expect(list).toBeFocused();
    await expect(list.getByRole("option", { name: "判断待ち: " + secondTitle })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await capture(page, "通知の一覧で分割して開く通知のカードを選んだ状態");
    await page.keyboard.press("Control+v");
    await expect(page).toHaveURL(new RegExp(`/conversations/${secondId}$`));
    const splits = page.locator("[data-split-window]");
    await expect(splits).toHaveCount(2);
    await expect(
      splits.nth(0).getByRole("region", { name: secondTitle, exact: true }),
    ).toBeVisible();
    await expect(splits.nth(1).getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(
      splits.nth(0).getByRole("textbox", { name: "バッファ", exact: true }),
    ).toBeFocused();
    await expect(page.getByRole("listbox", { name: "通知の一覧" })).toHaveCount(0);
    await page.keyboard.press("Space");
    await page.keyboard.press("u");
    const reopened = page.getByRole("listbox", { name: "通知の一覧" });
    await expect(reopened).toBeFocused();
    await expect(reopened.getByRole("option", { name: "判断待ち: " + secondTitle })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await capture(page, "通知の一覧から左右に分割して左の分割ウィンドウに会話を開いた状態");
  } finally {
    db.prepare("DELETE FROM notifications WHERE id=?").run(notificationId);
    db.prepare("DELETE FROM conversations WHERE id=?").run(secondId);
    db.close();
  }
});

test("会話の画面で :new terminal を実行すると上下に分かれ、その会話の作業ディレクトリで下の分割ウィンドウにターミナルが開き、Space c の送り先がその会話になる", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  await page.goto(`/conversations/${chatId}`);
  await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();

  await page.keyboard.press(":");
  await page.keyboard.type("new terminal");
  await page.keyboard.press("Enter");

  const terminal = page.getByRole("region", { name: /^ターミナル/ });
  await expect(terminal).toBeVisible();
  await expect(terminal.locator(".xterm-helper-textarea")).toBeFocused();
  await expect(page.locator("[data-split-window]")).toHaveCount(2);
  const splits = page.locator("[data-split-window]");
  const [upper, lower] = await Promise.all([
    splits.nth(0).boundingBox(),
    splits.nth(1).boundingBox(),
  ]);
  expect(lower!.y).toBeGreaterThanOrEqual(upper!.y + upper!.height - 1);
  await capture(page, ":new terminal で上下に分割して開いたターミナル");

  await page.keyboard.type("printf 'split-pwd:%s\\n' \"$PWD\"");
  await page.keyboard.press("Enter");
  await expect(terminal.locator(".xterm-rows")).toContainText("split-pwd:");
  await expect(terminal.locator(".xterm-rows")).toContainText("shop-api");
  await capture(page, "会話の作業ディレクトリで実行したターミナルの出力");

  await page.keyboard.press("Control+]");
  await expect(page.getByRole("status").first()).toContainText("NORMAL");
  await page.keyboard.press("k");
  await page.keyboard.press("Space");
  await page.keyboard.press("c");
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(prompt).toBeFocused();
  await expect(page.locator('div[aria-label="指示"]').filter({ hasText: title })).toBeVisible();
  await capture(page, "ターミナルの出力を引用した指示の入力欄 (送り先は元の会話)");
});

test("会話の画面で :new を実行して新しい分割ウィンドウの会話を始め、2 つの会話で同時に AI が返事を返すと、元の会話の分割ウィンドウにも返事が最後まで表示される", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  let created: string | undefined;
  try {
    await page.goto(`/conversations/${chatId}`);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
    await page.keyboard.press("i");
    const promptA = page.getByRole("textbox", { name: "指示", exact: true });
    await expect(promptA).toBeFocused();
    await page.keyboard.type("並行の返事 A");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect(promptA).toHaveCount(0);
    const splits = page.locator("[data-split-window]");
    await expect(splits.nth(0).getByText("返事1", { exact: true })).toBeVisible();
    await capture(page, "元の会話で AI が返事を返している状態");

    await page.keyboard.press(":");
    await page.keyboard.type("new");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "会話を始める" });
    await expect(dialog).toBeVisible();
    const response = page.waitForResponse(
      (value) =>
        new URL(value.url()).pathname === "/api/conversations" &&
        value.request().method() === "POST",
    );
    await page.keyboard.press("l");
    await page.keyboard.press("Enter");
    const body = (await (await response).json()) as { conversation: { id: string } };
    created = body.conversation.id;
    await expect(dialog).toHaveCount(0);
    await expect(splits).toHaveCount(2);
    const promptB = page.getByRole("textbox", { name: "指示", exact: true });
    await expect(promptB).toBeFocused();
    await capture(page, "上下に分割して新しい会話の入力欄にフォーカスがある状態");

    await page.keyboard.type("並行の返事 B");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    for (const pane of [splits.nth(0), splits.nth(1)]) {
      await expect(pane.getByText("返事20", { exact: true })).toBeVisible({ timeout: 20000 });
    }
    await capture(page, "2 つの分割ウィンドウの両方に AI の返事が最後まで表示された状態");
    expect(errors).toEqual([]);
  } finally {
    if (created)
      withDatabase((db) => {
        db.prepare("DELETE FROM conversations WHERE id=?").run(created);
      });
  }
});

test("左右に分割した右の分割ウィンドウと上下に分割した下の分割ウィンドウを Ctrl+r のリサイズモードで変え、Esc と Enter で終わり、再読み込みでも同じ大きさで戻る", async ({
  page,
}) => {
  const created: string[] = [];
  try {
    await page.goto(`/conversations/${chatId}`);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
    const splits = page.locator("[data-split-window]");
    const boxes = () =>
      splits.evaluateAll((elements) =>
        elements.map((element) => {
          const rect = element.getBoundingClientRect();
          return {
            id: element.getAttribute("data-split-window"),
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
          };
        }),
      );
    const startSplit = async (command: "new" | "vnew") => {
      await page.keyboard.press(":");
      await page.keyboard.type(command);
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name: "会話を始める" });
      await expect(dialog).toBeVisible();
      const response = page.waitForResponse(
        (value) =>
          new URL(value.url()).pathname === "/api/conversations" &&
          value.request().method() === "POST",
      );
      await page.keyboard.press("l");
      await page.keyboard.press("Enter");
      const body = (await (await response).json()) as { conversation: { id: string } };
      created.push(body.conversation.id);
      await expect(dialog).toHaveCount(0);
      await expect(page).toHaveURL(`/conversations/${body.conversation.id}`);
      await expect(page.getByRole("textbox", { name: "指示", exact: true })).toBeFocused();
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
    };

    await startSplit("vnew");
    await expect(splits).toHaveCount(2);
    await page.keyboard.press("Control+w");
    await page.keyboard.press("l");
    await expect(
      splits.nth(1).getByRole("textbox", { name: "バッファ", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Control+r");
    await expect(page.getByRole("status").first()).toContainText("RESIZE");
    await capture(page, "左右に分割した右の分割ウィンドウでリサイズモードに入った状態");
    const rightWidth = async () => (await splits.nth(1).boundingBox())!.width;
    const beforeRight = await rightWidth();
    await page.keyboard.press("l");
    await expect.poll(async () => (await rightWidth()) - beforeRight).toBeGreaterThan(20);
    const widened = await rightWidth();
    await page.keyboard.press("l");
    await expect.poll(async () => (await rightWidth()) - widened).toBeGreaterThan(20);
    const wider = await rightWidth();
    await page.keyboard.press("h");
    await expect.poll(async () => wider - (await rightWidth())).toBeGreaterThan(20);
    await capture(page, "右の分割ウィンドウの幅を広げて狭めた状態");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("status").first()).not.toContainText("RESIZE");

    await startSplit("new");
    await expect(splits).toHaveCount(3);
    const bottom = splits.nth(2);
    await expect(bottom.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
    await page.keyboard.press("Control+r");
    await expect(page.getByRole("status").first()).toContainText("RESIZE");
    await capture(page, "上下に分割した下の分割ウィンドウでリサイズモードに入った状態");
    const bottomHeight = async () => (await bottom.boundingBox())!.height;
    const beforeBottom = await bottomHeight();
    await page.keyboard.press("j");
    await expect.poll(async () => (await bottomHeight()) - beforeBottom).toBeGreaterThan(20);
    const taller = await bottomHeight();
    await page.keyboard.press("j");
    await expect.poll(async () => (await bottomHeight()) - taller).toBeGreaterThan(20);
    const tallest = await bottomHeight();
    await page.keyboard.press("k");
    await expect.poll(async () => tallest - (await bottomHeight())).toBeGreaterThan(20);
    await capture(page, "下の分割ウィンドウの高さを広げて狭めた状態");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("status").first()).not.toContainText("RESIZE");

    const beforeReload = await boxes();
    await page.reload();
    await expect(splits).toHaveCount(3);
    await expect
      .poll(async () => (await boxes()).map(({ id }) => id))
      .toEqual(beforeReload.map(({ id }) => id));
    const afterReload = await boxes();
    for (const box of beforeReload) {
      const same = afterReload.find(({ id }) => id === box.id)!;
      expect(Math.abs(same.x - box.x)).toBeLessThan(2);
      expect(Math.abs(same.y - box.y)).toBeLessThan(2);
      expect(Math.abs(same.width - box.width)).toBeLessThan(2);
      expect(Math.abs(same.height - box.height)).toBeLessThan(2);
    }
    await capture(page, "再読み込みして同じ大きさで戻った状態");
  } finally {
    if (created.length)
      withDatabase((db) => {
        for (const id of created) db.prepare("DELETE FROM conversations WHERE id=?").run(id);
      });
  }
});

test("分割ウィンドウで開いた確認・コマンド行・検索の欄・メッセージは操作した分割ウィンドウの下の行に出て、その分割ウィンドウだけが縮み、左のツリーとほかの分割ウィンドウは変わらない", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  const secondId = "00000000000000000000000205";
  const secondTitle = "下の行を出す会話";
  const db = new Database(databasePath(home), { fileMustExist: true });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  const boxOf = async (locator: import("@playwright/test").Locator) => {
    const box = await locator.boundingBox();
    expect(box).not.toBeNull();
    return box!;
  };
  const near = (actual: number, expected: number) => Math.abs(actual - expected) <= 2;
  try {
    const { path: cwd } = db
      .prepare("SELECT path FROM projects WHERE id = 'e2e-shop-api'")
      .get() as { path: string };
    const at = Date.now();
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,last_seq,last_activity_at) VALUES (?,'e2e-shop-api','chat',?,?,'idle',1,?)",
    ).run(secondId, cwd, secondTitle, at);
    db.prepare(
      "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES (?,1,'assistant_text',?,?)",
    ).run(
      secondId,
      JSON.stringify({ text: "下の行を確かめる会話の本文", parent_tool_use_id: null }),
      at,
    );
    await page.goto(`/conversations/${chatId}`);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    const tree = page.locator("[data-tree-panel]");
    await tree.getByRole("button", { name: "shop-api を開閉" }).click();
    const row = tree.locator(`button[data-focus="project:e2e-shop-api:conversation:${secondId}"]`);
    await expect(row).toBeVisible();
    await row.focus();
    await page.keyboard.press("Control+v");
    await expect(page).toHaveURL(new RegExp(`/conversations/${secondId}$`));
    const splits = page.locator("[data-split-window]");
    await expect(splits).toHaveCount(2);
    const left = splits.nth(0);
    const right = splits.nth(1);
    const leftFrame = left.getByRole("region", { name: secondTitle, exact: true });
    const rightFrame = right.getByRole("region", { name: title, exact: true });
    await expect(leftFrame).toBeVisible();
    await expect(rightFrame).toBeVisible();
    await expect(left.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();

    const before = {
      left: await boxOf(leftFrame),
      right: await boxOf(rightFrame),
      tree: await boxOf(tree),
    };

    await page.keyboard.press(":");
    const command = left.getByRole("textbox", { name: "コマンド", exact: true });
    await expect(command).toBeVisible();
    await expect(command).toBeFocused();
    await capture(page, "分割ウィンドウの左の下の行に開いたコマンド行");
    const commandRow = await command.evaluate((element) => {
      let node: HTMLElement | null = element as HTMLElement;
      while (node.parentElement && !node.parentElement.hasAttribute("data-split-window"))
        node = node.parentElement;
      return node.getBoundingClientRect().toJSON() as DOMRect;
    });
    const withCommand = {
      left: await boxOf(leftFrame),
      right: await boxOf(rightFrame),
      tree: await boxOf(tree),
    };
    expect({
      rowInsideLeft:
        near(commandRow.left, withCommand.left.x) && near(commandRow.width, withCommand.left.width),
      leftShrunk: near(withCommand.left.height, before.left.height - commandRow.height),
      rightSame: near(withCommand.right.height, before.right.height),
      treeSame: near(withCommand.tree.height, before.tree.height),
      inRight: await right.getByRole("textbox", { name: "コマンド", exact: true }).count(),
      inTree: await tree.getByRole("textbox", { name: "コマンド", exact: true }).count(),
    }).toEqual({
      rowInsideLeft: true,
      leftShrunk: true,
      rightSame: true,
      treeSame: true,
      inRight: 0,
      inTree: 0,
    });
    await page.keyboard.press("Escape");
    await expect(command).toHaveCount(0);
    expect(near((await boxOf(leftFrame)).height, before.left.height)).toBe(true);

    await page.keyboard.press(":");
    await page.keyboard.type("map j back");
    await page.keyboard.press("Enter");
    const confirmation = left.getByLabel("操作の確認", { exact: true });
    await expect(confirmation).toBeVisible();
    await capture(page, "分割ウィンドウの左の下の行に出た確認");
    const confirmBox = await boxOf(confirmation);
    const withConfirm = {
      left: await boxOf(leftFrame),
      right: await boxOf(rightFrame),
      tree: await boxOf(tree),
    };
    expect({
      width: near(confirmBox.width, withConfirm.left.width),
      insideLeft: confirmBox.x >= withConfirm.left.x - 1 && confirmBox.y >= withConfirm.left.y - 1,
      leftShrunk: near(withConfirm.left.height, before.left.height - confirmBox.height),
      rightSame: near(withConfirm.right.height, before.right.height),
      treeSame: near(withConfirm.tree.height, before.tree.height),
    }).toEqual({
      width: true,
      insideLeft: true,
      leftShrunk: true,
      rightSame: true,
      treeSame: true,
    });
    await page.keyboard.press("n");
    await expect(confirmation).toHaveCount(0);

    await page.keyboard.press("i");
    const prompt = left.getByRole("textbox", { name: "指示", exact: true });
    await expect(prompt).toBeFocused();
    await page.keyboard.press("Escape");
    const promptHeight = (await boxOf(leftFrame)).height;
    await page.keyboard.press("Enter");
    const message = left.getByLabel("メッセージ", { exact: true });
    await expect(message).toBeVisible();
    await capture(page, "分割ウィンドウの左の入力欄の下に出たメッセージ");
    const messageBox = await boxOf(message);
    const withMessage = {
      left: await boxOf(leftFrame),
      right: await boxOf(rightFrame),
      tree: await boxOf(tree),
    };
    expect({
      insideLeft: messageBox.x >= withMessage.left.x - 1 && messageBox.y >= withMessage.left.y - 1,
      belowPrompt: messageBox.y >= (await boxOf(prompt)).y,
      leftShrunk: near(withMessage.left.height, promptHeight - messageBox.height),
      rightSame: near(withMessage.right.height, before.right.height),
      treeSame: near(withMessage.tree.height, before.tree.height),
    }).toEqual({
      insideLeft: true,
      belowPrompt: true,
      leftShrunk: true,
      rightSame: true,
      treeSame: true,
    });
    await page.keyboard.press("j");
    await expect(message).toHaveCount(0);
    expect(near((await boxOf(leftFrame)).height, promptHeight)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(prompt).toHaveCount(0);
    await expect(left.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();

    await page.keyboard.press("Space");
    await page.keyboard.press("t");
    const timeline = page.getByRole("region", { name: "タイムライン", exact: true });
    await expect(timeline).toBeVisible();
    const rightWindow = timeline.locator("xpath=..");
    const timelineHeight = (await boxOf(timeline)).height;
    const leftBeforeRightCommand = (await boxOf(leftFrame)).height;
    await timeline.click();
    await page.keyboard.press(":");
    const rightCommand = rightWindow.getByRole("textbox", { name: "コマンド", exact: true });
    await expect(rightCommand).toBeVisible();
    await expect(rightCommand).toBeFocused();
    await expect(rightWindow.getByText("Enter 実行", { exact: false })).toHaveCount(0);
    await capture(page, "右のウィンドウの下の行に開いたコマンド行");
    const rightRow = await rightCommand.evaluate((element) => {
      return (element.closest("div.relative") as HTMLElement)
        .getBoundingClientRect()
        .toJSON() as DOMRect;
    });
    const rightColumnBox = await boxOf(rightWindow);
    const withRightCommand = {
      timeline: await boxOf(timeline),
      left: await boxOf(leftFrame),
      tree: await boxOf(tree),
    };
    expect({
      rowInsideRight:
        near(rightRow.left, rightColumnBox.x) && near(rightRow.width, rightColumnBox.width),
      rightShrunk: near(withRightCommand.timeline.height, timelineHeight - rightRow.height),
      leftSame: near(withRightCommand.left.height, leftBeforeRightCommand),
      treeSame: near(withRightCommand.tree.height, before.tree.height),
      inLeft: await left.getByRole("textbox", { name: "コマンド", exact: true }).count(),
    }).toEqual({
      rowInsideRight: true,
      rightShrunk: true,
      leftSame: true,
      treeSame: true,
      inLeft: 0,
    });
    await page.keyboard.press("Escape");
    await expect(rightCommand).toHaveCount(0);
    expect(near((await boxOf(timeline)).height, timelineHeight)).toBe(true);
    await page.keyboard.press("Control+w");
    await page.keyboard.press("h");
    await expect(left.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();

    await page.keyboard.press(":");
    await page.keyboard.type("h");
    await page.keyboard.press("Enter");
    const help = left.getByRole("region", { name: "ヘルプ", exact: true });
    await expect(help).toBeVisible();
    await expect(left.getByRole("listbox")).toBeFocused();
    const helpHeight = (await boxOf(help)).height;
    await page.keyboard.press("/");
    const search = left.getByRole("textbox", { name: "検索", exact: true });
    await expect(search).toBeVisible();
    await expect(search).toBeFocused();
    await capture(page, "分割ウィンドウの左の下の行に出た検索の欄");
    const searchRow = await search.evaluate((element) => {
      let node: HTMLElement | null = element as HTMLElement;
      while (node.parentElement && !node.parentElement.hasAttribute("data-split-window"))
        node = node.parentElement;
      return node.getBoundingClientRect().toJSON() as DOMRect;
    });
    const withSearch = {
      left: await boxOf(help),
      right: await boxOf(rightFrame),
      tree: await boxOf(tree),
    };
    expect({
      rowInsideLeft:
        near(searchRow.left, withSearch.left.x) && near(searchRow.width, withSearch.left.width),
      leftShrunk: near(withSearch.left.height, helpHeight - searchRow.height),
      rightSame: near(withSearch.right.height, before.right.height),
      treeSame: near(withSearch.tree.height, before.tree.height),
      inRight: await right.getByRole("textbox", { name: "検索", exact: true }).count(),
    }).toEqual({
      rowInsideLeft: true,
      leftShrunk: true,
      rightSame: true,
      treeSame: true,
      inRight: 0,
    });
    await page.keyboard.press("Escape");
    await expect(search).toHaveCount(0);
    expect(near((await boxOf(help)).height, helpHeight)).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    db.prepare("DELETE FROM conversations WHERE id=?").run(secondId);
    db.close();
  }
});

test("左右に分割した 2 つの分割ウィンドウで会話を開き、左でタイムラインを開いて右へフォーカスを移すと、タイムラインは閉じず右の会話のものに切り替わり、左へ戻すと左の会話のものに戻る", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME!;
  const secondId = "00000000000000000000000205";
  const secondTitle = "右の会話";
  const db = new Database(databasePath(home), { fileMustExist: true });
  try {
    const { path: cwd } = db
      .prepare("SELECT path FROM projects WHERE id = 'e2e-shop-api'")
      .get() as { path: string };
    const at = Date.now();
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,last_seq,last_activity_at) VALUES (?,'e2e-shop-api','chat',?,?,'idle',1,?)",
    ).run(secondId, cwd, secondTitle, at);
    db.prepare(
      "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES (?,1,'assistant_text',?,?)",
    ).run(secondId, JSON.stringify({ text: "右の会話の本文", parent_tool_use_id: null }), at);
    db.prepare(
      "INSERT INTO timeline_reports(conversation_id,through_seq,created_at,text,recap) VALUES (?,0,?,?,NULL)",
    ).run(secondId, at, "- 右の会話の報告");
    db.prepare(
      "INSERT INTO timeline_reports(conversation_id,through_seq,created_at,text,recap) VALUES (?,0,?,?,NULL)",
    ).run(chatId, at, "- 左の会話の報告");
    await page.goto(`/conversations/${chatId}`);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("p");
    const dialog = page.getByRole("dialog", { name: "切り替える" });
    await expect(dialog.getByRole("combobox")).toBeFocused();
    await page.keyboard.type("右の会話");
    await expect(dialog.getByRole("option", { selected: true })).toContainText(secondTitle);
    await page.keyboard.press("Control+v");
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/conversations/${secondId}$`));
    await expect(page.locator("[data-split-window]")).toHaveCount(2);
    await expect(page.getByRole("region", { name: secondTitle, exact: true })).toBeVisible();
    await capture(page, "左右に分割した 2 つの会話の画面");

    await page.keyboard.press("Space");
    await page.keyboard.press("t");
    const timeline = page.getByRole("region", { name: "タイムライン", exact: true });
    await expect(timeline.getByRole("option", { name: "右の会話の報告" })).toBeVisible();
    await capture(page, "左の会話のタイムラインを開いた状態");

    await page.keyboard.press("Control+w");
    await page.keyboard.press("h");
    await expect(
      page
        .getByRole("region", { name: secondTitle, exact: true })
        .getByRole("textbox", { name: "バッファ", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Control+w");
    await page.keyboard.press("l");
    await expect(timeline.getByRole("option", { name: "左の会話の報告" })).toBeVisible();
    await expect(timeline.getByRole("option", { name: "右の会話の報告" })).toHaveCount(0);
    await capture(
      page,
      "右の分割ウィンドウへフォーカスを移すとタイムラインが右の会話のものに切り替わった状態",
    );

    await page.keyboard.press("Control+w");
    await page.keyboard.press("h");
    await expect(timeline.getByRole("option", { name: "右の会話の報告" })).toBeVisible();
    await expect(timeline.getByRole("option", { name: "左の会話の報告" })).toHaveCount(0);
    await capture(page, "左の分割ウィンドウへ戻すとタイムラインが左の会話のものに戻った状態");
  } finally {
    db.prepare("DELETE FROM timeline_reports WHERE conversation_id IN (?, ?)").run(
      secondId,
      chatId,
    );
    db.prepare("DELETE FROM conversations WHERE id=?").run(secondId);
    db.close();
  }
});

function seedLongConversation(
  db: Database.Database,
  id: string,
  title: string,
  cwd: string,
  runState: "working" | "idle",
) {
  const at = Date.now();
  let seq = 0;
  db.prepare(
    "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,stage,stage_changed_at,stage_manual,last_seq,last_read_seq,last_activity_at) VALUES (?,'e2e-shop-api','chat',?,?,?,'implement',?,0,0,0,?)",
  ).run(id, cwd, title, runState, at, at);
  const insert = (type: string, payload: unknown) => {
    seq += 1;
    db.prepare(
      "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES (?,?,?,?,?)",
    ).run(id, seq, type, JSON.stringify(payload), at + seq);
  };
  for (let turn = 1; turn <= 60; turn += 1) {
    insert("user_message", {
      text: `質問 ${turn} です。日本語の長い文章を入れて行の折り返しを増やします。`,
      images: [],
      origin: "developer",
    });
    insert("assistant_text", {
      text: [
        `## 見出し ${turn}`,
        "",
        "これは回答の本文です。日本語の文章が長くなるように同じような内容を何度も書いています。画面の幅が狭いと何行にも折り返されて、高さの見積もりと実際の高さがずれます。",
        "",
        ...Array.from({ length: 12 }, (_, column) => [
          "| 列 A | 列 B | 列 C |",
          "| --- | --- | --- |",
          `| 値 ${turn}-${column} | 長い説明の文章です。日本語の文章を入れています | 値 ${turn}-${column}b |`,
          "",
        ]).flat(),
        "最後の段落です。ここまでで十分に長いブロックになりました。",
      ].join("\n"),
      parent_tool_use_id: null,
    });
  }
  db.prepare(
    "UPDATE conversations SET last_seq=?, last_read_seq=?, last_activity_at=? WHERE id=?",
  ).run(seq, seq, at + seq, id);
}

test("左のツリーから分割ウィンドウで会話を開くと、開く位置の行が画面に入り、本文が画面の下まで埋まる", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  const workingId = "00000000000000000000000211";
  const otherId = "00000000000000000000000212";
  const workingTitle = "作業中の長い会話";
  const otherTitle = "もう一つの長い会話";
  const db = new Database(databasePath(home), { fileMustExist: true });
  const paneState = (pane: import("@playwright/test").Locator) =>
    pane.evaluate((split) => {
      const scroller = split.querySelector<HTMLElement>(".cm-scroller");
      const active = split.querySelector<HTMLElement>(".cm-activeLine");
      const lines = [...split.querySelectorAll<HTMLElement>(".cm-line")];
      if (!scroller || !active || lines.length === 0) return { filled: false, visible: false };
      const rect = scroller.getBoundingClientRect();
      const last = lines[lines.length - 1]!.getBoundingClientRect();
      const activeRect = active.getBoundingClientRect();
      return {
        filled: last.bottom >= rect.bottom - 80,
        visible: activeRect.bottom > rect.top && activeRect.top < rect.bottom,
      };
    });
  try {
    const { path: cwd } = db
      .prepare("SELECT path FROM projects WHERE id = 'e2e-shop-api'")
      .get() as { path: string };
    seedLongConversation(db, workingId, workingTitle, cwd, "working");
    seedLongConversation(db, otherId, otherTitle, cwd, "idle");
    await page.goto(`/conversations/${chatId}`);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
    const tree = page.locator("[data-tree-panel]");
    await tree.getByRole("button", { name: "shop-api を開閉" }).click();
    const rowFor = (id: string) =>
      tree.locator(`button[data-focus="project:e2e-shop-api:conversation:${id}"]`);
    await expect(rowFor(otherId)).toBeVisible();
    await rowFor(otherId).focus();
    await page.keyboard.press("Control+v");
    await expect(page).toHaveURL(new RegExp(`/conversations/${otherId}$`));
    await expect(page.locator("[data-split-window]")).toHaveCount(2);

    await page.keyboard.press("Control+w");
    await page.keyboard.press("h");
    await expect(rowFor(workingId)).toBeVisible();
    await rowFor(workingId).focus();
    await capture(page, "左のツリーで作業中の会話を選び Enter を押す前");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/conversations/${workingId}$`));
    const left = page.locator("[data-split-window]").nth(0);
    await expect(left.getByRole("region", { name: workingTitle, exact: true })).toBeVisible();
    await expect.poll(() => paneState(left)).toEqual({ filled: true, visible: true });
    await capture(page, "左のツリーから開いた作業中の会話が画面の下まで表示された状態");
  } finally {
    db.prepare("DELETE FROM conversations WHERE id IN (?, ?)").run(workingId, otherId);
    db.close();
  }
});

test("会話の検索で会話を選んで Ctrl+v を押すと、窓が閉じ、左右に画面が分かれて左の分割ウィンドウにその会話が開き、元の画面は右に残る", async ({
  page,
}) => {
  const home = process.env.MANTRA_E2E_HOME;
  if (!home) throw new Error("E2E のデータの置き場所がありません");
  const secondId = "00000000000000000000000205";
  const secondTitle = "検索から分割で開く会話";
  const db = new Database(databasePath(home), { fileMustExist: true });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
  });
  try {
    const { path: cwd } = db
      .prepare("SELECT path FROM projects WHERE id = 'e2e-shop-api'")
      .get() as { path: string };
    const at = Date.now();
    db.prepare(
      "INSERT INTO conversations(id,project_id,kind,cwd,title,run_state,last_seq,last_activity_at) VALUES (?,'e2e-shop-api','chat',?,?,'idle',1,?)",
    ).run(secondId, cwd, secondTitle, at);
    db.prepare(
      "INSERT INTO conversation_events(conversation_id,seq,type,payload,created_at) VALUES (?,1,'assistant_text',?,?)",
    ).run(
      secondId,
      JSON.stringify({ text: "検索から開く会話の本文", parent_tool_use_id: null }),
      at,
    );
    await page.goto(`/conversations/${chatId}`);
    await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "バッファ", exact: true })).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("f");
    const dialog = page.getByRole("dialog", { name: "会話を検索", exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("combobox")).toBeFocused();
    await replaceSearchText(page, dialog.getByRole("combobox"), "検索から分割");
    const option = dialog.getByRole("option", { name: new RegExp(secondTitle) });
    await expect(option).toBeVisible();
    await expect(option).toHaveAttribute("aria-selected", "true");
    await capture(page, "会話の検索で分割して開く会話を選んだ状態");
    await page.keyboard.press("Control+v");
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/conversations/${secondId}$`));
    const splits = page.locator("[data-split-window]");
    await expect(splits).toHaveCount(2);
    const [left, right] = await Promise.all([
      splits.nth(0).boundingBox(),
      splits.nth(1).boundingBox(),
    ]);
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x + 1);
    expect(Math.abs(left!.width - right!.width)).toBeLessThan(2);
    await expect(
      splits.nth(0).getByRole("region", { name: secondTitle, exact: true }),
    ).toBeVisible();
    await expect(splits.nth(1).getByRole("region", { name: title, exact: true })).toBeVisible();
    await expect(
      splits.nth(0).getByRole("textbox", { name: "バッファ", exact: true }),
    ).toBeFocused();
    await capture(page, "会話の検索から左右に分割して左の分割ウィンドウに会話を開いた状態");
    expect(errors).toEqual([]);
  } finally {
    db.prepare("DELETE FROM conversations WHERE id=?").run(secondId);
    db.close();
  }
});
