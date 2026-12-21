import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { capture } from "./evidence";
import { conversationFrame } from "./start-conversation";

test.use({ viewport: { width: Number(process.env.UI_VIEWPORT_WIDTH ?? 1360), height: 900 } });

test("（US-088）PC の会話の設定で切り替えて、同じ履歴と作業場所で次の指示を届ける", async ({
  page,
  request,
}) => {
  const path = mkdtempSync(join(process.env.MANTRA_E2E_HOME!, "conversation-agent-"));
  execFileSync("git", ["-C", path, "init", "-b", "main"]);
  execFileSync("git", [
    "-C",
    path,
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
  const registration = await request.post("/api/projects", {
    data: { path, workspaceId: "01J0000000000000000000000W" },
  });
  await expect(registration).toBeOK();
  const { project } = (await registration.json()) as { project: { id: string } };
  const created = await request.post("/api/conversations", {
    data: { projectId: project.id, workspace: { kind: "new_worktree", name: "agent-worktree" } },
  });
  await expect(created).toBeOK();
  const { conversation } = (await created.json()) as {
    conversation: { id: string; worktree: { name: string } };
  };
  const url = `/conversations/${conversation.id}`;
  await page.goto(url);
  const keyboard = conversationFrame(page).getByRole("textbox", { name: "バッファ" });
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(prompt).toBeFocused();
  let first = true;
  const send = async () => {
    if (!first) await page.keyboard.press("i");
    first = false;
    await expect(prompt).toBeFocused();
    await page.keyboard.insertText("会話の切り替えを試す");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
  };
  await send();
  const previous = page.getByText("Claude Code で会話の前提を整理しました。", { exact: true });
  await expect(previous).toBeVisible();
  await page.keyboard.press("Space");
  await page.keyboard.press(",");
  const dialog = page.getByRole("dialog", { name: "会話の設定" });
  const select = dialog.getByRole("combobox", { name: "エージェント" });
  await expect(select).toBeEnabled();
  await expect(select).toHaveValue("claude");
  await capture(page, "PC で開いた会話の設定");
  await select.selectOption("codex");
  const switchButton = dialog.getByRole("button", { name: "切り替える" });
  await expect(switchButton).toBeEnabled();
  await capture(page, "PC で Codex を選んだ状態");
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 640, height: 330 });
  await select.hover();
  await page.mouse.wheel(0, 450);
  await expect(switchButton).toBeInViewport({ ratio: 1 });
  await switchButton.click();
  await page.setViewportSize(viewport);
  await expect(switchButton).toBeDisabled();
  await expect(select).toHaveValue("codex");
  await expect(keyboard.locator(".cm-kind-separator").filter({ hasText: "Codex" })).toBeVisible();
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await expect(keyboard).toBeFocused();
  await expect(page).toHaveURL(url);
  await send();
  await expect(
    page.getByText("Codex で引き継いだ会話を続けました。", { exact: true }),
  ).toBeVisible();
  await expect(previous).toBeVisible();
  await capture(page, "PC の同じ会話に新旧の返答と区切りが並ぶ");

  await page.keyboard.press("Space");
  await page.keyboard.press("k");
  const worktree = page
    .getByRole("region", { name: "worktree", exact: true })
    .getByRole("option")
    .filter({ hasText: conversation.worktree.name });
  await expect(worktree).toContainText("●");
  await capture(page, "PC の worktree 一覧で元の作業場所が選ばれている");
});

test("（US-097）PC の会話の設定で Ollama Cloud とモデルを選ぶと、同じ会話の次の指示からその組で動く", async ({
  page,
  request,
}) => {
  const path = mkdtempSync(join(process.env.MANTRA_E2E_HOME!, "conversation-cloud-"));
  execFileSync("git", ["-C", path, "init", "-b", "main"]);
  execFileSync("git", [
    "-C",
    path,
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
  const registration = await request.post("/api/projects", {
    data: { path, workspaceId: "01J0000000000000000000000W" },
  });
  expect(registration.ok()).toBe(true);
  const { project } = (await registration.json()) as { project: { id: string } };
  const created = await request.post("/api/conversations", {
    data: { projectId: project.id, workspace: { kind: "project" } },
  });
  expect(created.ok()).toBe(true);
  const { conversation } = (await created.json()) as { conversation: { id: string } };
  const url = `/conversations/${conversation.id}`;
  await page.goto(url);
  const keyboard = conversationFrame(page).getByRole("textbox", { name: "バッファ" });
  const prompt = page.getByRole("textbox", { name: "指示", exact: true });
  await expect(prompt).toBeFocused();
  let first = true;
  const send = async () => {
    if (!first) await page.keyboard.press("i");
    first = false;
    await expect(prompt).toBeFocused();
    await page.keyboard.insertText("会話の切り替えを試す");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
  };
  await send();
  await expect(
    page.getByText("Claude Code で会話の前提を整理しました。", { exact: true }),
  ).toHaveCount(1);
  await capture(page, "会話の設定を開く前の初期表示");

  await page.keyboard.press("Space");
  await page.keyboard.press(",");
  const dialog = page.getByRole("dialog", { name: "会話の設定" });
  await dialog.getByRole("combobox", { name: "API プロバイダー" }).selectOption("ollama-cloud");
  const providerSave = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/conversations/${conversation.id}/agent` &&
      response.request().method() === "PUT",
  );
  await dialog.getByRole("button", { name: "切り替える" }).click();
  expect((await providerSave).ok()).toBe(true);
  await expect(dialog.getByRole("combobox", { name: "API プロバイダー" })).toHaveValue(
    "ollama-cloud",
  );
  await expect(dialog.getByRole("combobox", { name: "モデル" })).toHaveValue(
    "deepseek-v4.1-flash:1214",
  );
  await capture(page, "PC の会話の設定で Ollama Cloud の既定モデルを選んだ状態");
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await expect(keyboard).toBeFocused();
  await expect(page).toHaveURL(url);
  await send();
  await expect(
    page.getByText("Claude Code で会話の前提を整理しました。", { exact: true }),
  ).toHaveCount(2);
  await expect(page.getByRole("status")).toContainText("Ollama Cloud / deepseek-v4.1-flash:1214");

  await page.keyboard.press("Space");
  await page.keyboard.press(",");
  await dialog.getByRole("combobox", { name: "モデル" }).selectOption("qwen3:cloud");
  const modelSave = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/conversations/${conversation.id}/agent` &&
      response.request().method() === "PUT",
  );
  await dialog.getByRole("button", { name: "切り替える" }).click();
  expect((await modelSave).ok()).toBe(true);
  await expect(dialog.getByRole("combobox", { name: "モデル" })).toHaveValue("qwen3:cloud");
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await send();
  await expect(
    page.getByText("Claude Code で会話の前提を整理しました。", { exact: true }),
  ).toHaveCount(3);
  await expect(page.getByRole("status")).toContainText("Ollama Cloud / qwen3:cloud");
  await page.keyboard.press("Space");
  await page.keyboard.press(",");
  await expect(dialog.getByRole("combobox", { name: "API プロバイダー" })).toHaveValue(
    "ollama-cloud",
  );
  await expect(dialog.getByRole("combobox", { name: "モデル" })).toHaveValue("qwen3:cloud");
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await capture(page, "PC の同じ会話で接続先とモデルを変えて続けた状態");
  await request.delete(`/api/projects/${project.id}`);
});
