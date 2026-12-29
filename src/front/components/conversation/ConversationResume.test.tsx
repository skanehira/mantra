import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { Buffer } from "../../buffer/Buffer";
import { BufferController } from "../../buffer/controller";
import { Layout } from "../../buffer/Layout";
import { createTestIme } from "../../ime/anthy.test-support";
import { editorValue, setEditorValue } from "../../ime/ImeEditor.test-support";
import type { Event } from "../../lib/conversation/types";
import { createResumeApi } from "../../lib/conversation/resume-api";
import { ConversationPreview } from "../../pages/conversation/ConversationPreview";
import { registerConversationResume } from "./ConversationResume";

function mockScrollGeometryFromCreate() {
  const scrollTops = new WeakMap<Element, number>();
  const originalRect = Object.getOwnPropertyDescriptor(Element.prototype, "getBoundingClientRect")
    ?.value as (this: Element) => DOMRect;
  const block = (view: EditorView, index: number) =>
    ({
      from: view.state.doc.line(index + 1).from,
      top: index * 24,
      bottom: (index + 1) * 24,
      height: 24,
    }) as unknown as ReturnType<typeof EditorView.prototype.lineBlockAt>;
  const spies = [
    vi.spyOn(EditorView.prototype, "lineBlockAt").mockImplementation(function (
      this: EditorView,
      pos: number,
    ) {
      return block(this, this.state.doc.lineAt(pos).number - 1);
    } as typeof EditorView.prototype.lineBlockAt),
    vi.spyOn(EditorView.prototype, "lineBlockAtHeight").mockImplementation(function (
      this: EditorView,
      height: number,
    ) {
      return block(this, Math.max(0, Math.min(this.state.doc.lines - 1, Math.floor(height / 24))));
    } as typeof EditorView.prototype.lineBlockAtHeight),
    vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) {
      return scrollTops.get(this) ?? 0;
    }),
    vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (
      this: Element,
      value: number,
    ) {
      scrollTops.set(this, value);
    }),
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains("cm-scroller")) return new DOMRect(0, 0, 400, 400);
      if (this.classList.contains("cm-content")) {
        const scroller = this.parentElement;
        return new DOMRect(0, -(scroller ? (scrollTops.get(scroller) ?? 0) : 0), 400, 400);
      }
      return originalRect.call(this);
    }),
  ];
  return {
    top: (view: EditorView) => scrollTops.get(view.scrollDOM) ?? 0,
    restore: () => {
      for (const spy of spies) spy.mockRestore();
    },
  };
}

async function settleScroll() {
  for (let index = 0; index < 5; index += 1)
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
}

let release: (() => void) | undefined;
afterEach(() => {
  cleanup();
  release?.();
});
const candidate = (id: string, title: string, age: number) => ({
  id,
  title,
  runState: "idle",
  closedAt: 10,
  lastActivityAt: age,
  threads: [],
});
const eventPage = (text: string) =>
  Response.json({
    events: [
      { seq: 1, createdAt: 5, type: "assistant_text", payload: { text, parent_tool_use_id: null } },
    ],
    hasMore: false,
  });

it("先に選んだ会話の応答が遅れて届いても選択中の履歴を保ち、Esc で元の位置に戻る", async () => {
  let resolveFirst!: (response: Response) => void;
  const first = new Promise<Response>((resolve) => {
    resolveFirst = resolve;
  });
  const observed: { path: string; method: string; signal?: AbortSignal | null }[] = [];
  const navigate = vi.fn();
  const controller = new BufferController({ navigate });
  const fetcher: typeof fetch = async (input, init) => {
    const path = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    observed.push({ path, method: init?.method ?? "GET", signal: init?.signal });
    if (path === "/api/projects/p/conversations")
      return Response.json({
        conversations: [candidate("a", "先の履歴", 100), candidate("b", "後の履歴", 20)],
        issueThreads: [],
      });
    if (path.endsWith("/claude") || path.endsWith("/codex"))
      return Response.json({ sessions: [], nextCursor: null });
    if (path === "/api/conversations/a") return first;
    if (path === "/api/conversations/b")
      return Response.json({ conversation: { cwd: "/project", lastSeq: 1 } });
    if (path.includes("/conversations/b/events")) return eventPage("最後に選んだ履歴の本文");
    throw new Error("Unexpected route " + path);
  };
  release = registerConversationResume(
    controller,
    createResumeApi(fetcher),
    () => 100,
    () => ({ id: "p", name: "プロジェクト" }),
  );
  render(
    <Layout
      controller={controller}
      main={<Buffer side="main" lines={[{ kind: "text", text: "元の画面" }]} onReady={() => {}} />}
    />,
  );
  const main = screen.getByRole("textbox", { name: "バッファ" });
  await act(async () => {
    main.focus();
    await controller.command(":resume");
  });
  const dialog = screen.getByRole("dialog", { name: "会話を探す" });
  const search = within(dialog).getByRole("combobox");
  await act(async () => fireEvent.keyDown(search, { key: "ArrowDown" }));
  expect(await within(dialog).findByText("最後に選んだ履歴の本文", { exact: true })).toBeVisible();
  await act(async () =>
    resolveFirst(Response.json({ conversation: { cwd: "/project", lastSeq: 1 } })),
  );
  expect(within(dialog).getByText("最後に選んだ履歴の本文", { exact: true })).toBeVisible();
  await act(async () => fireEvent.keyDown(search, { key: "Escape" }));
  expect(main).toHaveFocus();
  expect(navigate).not.toHaveBeenCalled();
  expect(observed.find(({ path }) => path === "/api/conversations/a")?.signal?.aborted).toBe(true);
  expect(observed.map(({ path, method }) => [path, method])).toEqual([
    ["/api/projects/p/conversations", "GET"],
    ["/api/projects/p/cli-sessions/claude", "GET"],
    ["/api/projects/p/cli-sessions/codex", "GET"],
    ["/api/conversations/a", "GET"],
    ["/api/conversations/b", "GET"],
    ["/api/conversations/b/events?after=0&limit=2000", "GET"],
  ]);
});

async function openResume(fetcher: typeof fetch) {
  const navigate = vi.fn();
  const controller = new BufferController({ navigate });
  release = registerConversationResume(
    controller,
    createResumeApi(fetcher),
    () => 100,
    () => ({ id: "p", name: "プロジェクト" }),
  );
  render(
    <Layout
      controller={controller}
      main={<Buffer side="main" lines={[{ kind: "text", text: "元の画面" }]} onReady={() => {}} />}
    />,
  );
  const main = screen.getByRole("textbox", { name: "バッファ" });
  await act(async () => {
    main.focus();
    await controller.command(":resume");
  });
  const dialog = within(screen.getByRole("dialog", { name: "会話を探す" }));
  return { main, controller, dialog, navigate, search: dialog.getByRole("combobox") };
}

const blankCandidates = () => Response.json({ conversations: [], issueThreads: [] });
const blankHistory = () => Response.json({ sessions: [], nextCursor: null });
const requestPath = (input: Parameters<typeof fetch>[0]) =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
const cliCandidates = () =>
  Response.json({
    sessions: [
      { id: "payment", title: "決済の再試行", lastActivityAt: 50 },
      { id: "other", title: "ほかの作業", lastActivityAt: 100 },
    ],
    nextCursor: null,
  });

it("CLI の引き継ぎをボタンで始めると、完了前も Tab と Esc が使え、遅れて成功しても元の画面に留まる", async () => {
  let complete!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    complete = resolve;
  });
  const { main, dialog, navigate, search } = await openResume(async (input) => {
    const path = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (path.endsWith("/conversations")) return blankCandidates();
    if (path.endsWith("/claude")) return blankHistory();
    if (path.endsWith("/codex")) return cliCandidates();
    if (path.endsWith("/other")) return Response.json({ messages: [] });
    if (path.endsWith("/other/open")) return pending;
    throw new Error("Unexpected route " + path);
  });
  const open = await dialog.findByRole("button", { name: "Mantra で開く" });
  expect(open).toBeEnabled();
  open.focus();

  await act(async () => fireEvent.click(open));
  expect(dialog.getByText("引き継ぎ中")).toBeVisible();
  expect(search).toHaveFocus();
  await act(async () => fireEvent.keyDown(document.activeElement!, { key: "Tab" }));
  expect(dialog.getByRole("button", { name: "閉じる" })).toHaveFocus();
  await act(async () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
  expect(main).toHaveFocus();
  expect(screen.queryByRole("dialog", { name: "会話を探す" })).toBeNull();

  await act(async () => complete(Response.json({ conversationId: "opened" })));
  expect(screen.getByRole("status", { name: "メッセージ" })).toHaveTextContent(
    "CLI の会話を引き継ぎました",
  );
  expect(navigate).not.toHaveBeenCalled();
});

it("Claude Code の取得失敗を表示していても、Codex CLI の候補を絞り込んで履歴を読める", async () => {
  const seen: string[] = [];
  const { dialog, search } = await openResume(async (input) => {
    const path = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    seen.push(path);
    if (path.endsWith("/conversations")) return blankCandidates();
    if (path.endsWith("/claude")) return Response.json({ message: "offline" }, { status: 500 });
    if (path.endsWith("/codex")) return cliCandidates();
    if (path.endsWith("/other")) return Response.json({ messages: [] });
    if (path.endsWith("/payment"))
      return Response.json({ messages: [{ role: "assistant", text: "決済履歴の本文" }] });
    throw new Error("Unexpected route " + path);
  });

  expect(await dialog.findByText("Claude Code の会話を取得できませんでした")).toBeVisible();
  await act(async () => setEditorValue(search, "決再試"));
  expect(await dialog.findByText("決済履歴の本文", { exact: true })).toBeVisible();
  expect(dialog.getByText("Claude Code の会話を取得できませんでした")).toBeVisible();
  expect(dialog.getByRole("option", { name: /決済の再試行/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(dialog.queryByRole("option", { name: /ほかの作業/ })).toBeNull();
  expect(seen).toContain("/api/projects/p/cli-sessions/codex/payment");
});

it("作業場所の読み取りをやり直す間も、作業場所のモーダル内で Esc が使える", async () => {
  const workspaces = vi.fn(async () => new Response(null, { status: 500 }));
  const { dialog, search } = await openResume(async (input) => {
    const path = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (path.endsWith("/conversations")) return blankCandidates();
    if (path.endsWith("/claude")) return blankHistory();
    if (path.endsWith("/codex")) return cliCandidates();
    if (path.endsWith("/other")) return Response.json({ messages: [] });
    if (path.endsWith("/other/open"))
      return Response.json(
        {
          error: {
            code: "conflict",
            message: "作業場所を選んでください",
            details: { reason: "workspace_required" },
          },
        },
        { status: 409 },
      );
    if (path.endsWith("/worktrees")) return workspaces();
    throw new Error("Unexpected route " + path);
  });
  await act(async () => setEditorValue(search, "ほか"));
  const open = await dialog.findByRole("button", { name: "Mantra で開く" });
  expect(open).toBeEnabled();
  await act(async () => fireEvent.click(open));
  const workspace = within(await screen.findByRole("dialog", { name: "作業場所を選ぶ" }));
  expect(workspace.getByText("引き継ぎに使う作業場所を選んでください。")).toBeVisible();
  const retry = await workspace.findByRole("button", { name: "再試行" });
  retry.focus();

  await act(async () => fireEvent.click(retry));
  expect(workspaces).toHaveBeenCalledTimes(2);
  expect(workspace.getByRole("button", { name: "プロジェクトのディレクトリ" })).toHaveFocus();
  await act(async () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
  const restored = within(screen.getByRole("dialog", { name: "会話を探す" })).getByRole("combobox");
  expect(restored).toHaveFocus();
  expect(editorValue(restored)).toBe("ほか");
  expect(screen.getByRole("button", { name: "Mantra で開く" })).toBeEnabled();
});

it("成否不明の再試行で作業場所を選ばず戻ると、明示的な再試行だけを復元する", async () => {
  const requests: unknown[] = [];
  const { dialog } = await openResume(async (input, init) => {
    const path = requestPath(input);
    if (path.endsWith("/conversations")) return blankCandidates();
    if (path.endsWith("/claude")) return blankHistory();
    if (path.endsWith("/codex")) return cliCandidates();
    if (path.endsWith("/other")) return Response.json({ messages: [] });
    if (path.endsWith("/worktrees")) return Response.json({ worktrees: [] });
    if (path.endsWith("/other/open")) {
      if (typeof init?.body !== "string") throw new Error("確定の要求には JSON の本文が必要です");
      requests.push(JSON.parse(init.body));
      return Response.json(
        {
          error: {
            code: "conflict",
            message:
              requests.length === 1
                ? "分岐の結果を確認できませんでした"
                : "作業場所を選んでください",
            details:
              requests.length === 1
                ? { reason: "fork_outcome_unknown", attemptId: "attempt" }
                : { reason: "workspace_required" },
          },
        },
        { status: 409 },
      );
    }
    throw new Error("Unexpected route " + path);
  });
  await act(async () =>
    fireEvent.click(await dialog.findByRole("button", { name: "Mantra で開く" })),
  );
  await act(async () => fireEvent.click(dialog.getByRole("button", { name: "もう一度分岐する" })));
  const workspace = within(await screen.findByRole("dialog", { name: "作業場所を選ぶ" }));
  await act(async () => fireEvent.click(workspace.getByRole("button", { name: "戻る" })));
  const restored = within(screen.getByRole("dialog", { name: "会話を探す" }));
  expect(restored.getByText("分岐の結果を確認できませんでした", { exact: true })).toBeVisible();
  await act(async () => fireEvent.keyDown(restored.getByRole("combobox"), { key: "Enter" }));
  expect(requests).toEqual([{}, { retryUnknownAttemptId: "attempt" }]);
  await act(async () =>
    fireEvent.click(restored.getByRole("button", { name: "もう一度分岐する" })),
  );
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "プロジェクトのディレクトリ" })),
  );
  expect(requests).toEqual([
    {},
    { retryUnknownAttemptId: "attempt" },
    { retryUnknownAttemptId: "attempt" },
    { workspace: { kind: "project" }, retryUnknownAttemptId: "attempt" },
  ]);
});

it("プロジェクトが見つからない理由を残し、選び直しで先頭のプロジェクトを Enter で開く", async () => {
  let reply!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    reply = resolve;
  });
  await openResume(async (input) => {
    const path = requestPath(input);
    if (path === "/api/projects")
      return Response.json({ projects: [{ id: "other", name: "別のプロジェクト" }] });
    if (path === "/api/projects/p/conversations") return response;
    if (path.endsWith("/conversations")) return blankCandidates();
    if (path.endsWith("/claude") || path.endsWith("/codex")) return blankHistory();
    throw new Error("Unexpected route " + path);
  });
  await act(async () => reply(new Response(null, { status: 404 })));
  const chooser = within(screen.getByRole("dialog", { name: "プロジェクトを選ぶ" }));
  expect(chooser.getByText("プロジェクトが見つかりません", { exact: true })).toBeVisible();
  expect(chooser.getByRole("option", { name: "別のプロジェクト" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await act(async () => fireEvent.keyDown(chooser.getByRole("combobox"), { key: "Enter" }));
  expect(screen.getByRole("dialog", { name: "会話を探す" })).toBeVisible();
});

it("（US-048）:resume のモーダルは会話の候補とプレビューを出す段階で幅と高さの 80%、プロジェクトを選ぶ段階で幅 32rem までの枠にする", async () => {
  const navigate = vi.fn();
  const controller = new BufferController({ navigate });
  release = registerConversationResume(
    controller,
    createResumeApi(async (input) => {
      const path = requestPath(input);
      if (path === "/api/projects")
        return Response.json({ projects: [{ id: "p", name: "プロジェクト" }] });
      if (path.endsWith("/conversations")) return blankCandidates();
      if (path.endsWith("/claude") || path.endsWith("/codex")) return blankHistory();
      throw new Error("Unexpected route " + path);
    }),
    () => 100,
    () => null,
  );
  render(
    <Layout
      controller={controller}
      main={<Buffer side="main" lines={[{ kind: "text", text: "元の画面" }]} onReady={() => {}} />}
    />,
  );
  const main = screen.getByRole("textbox", { name: "バッファ" });
  await act(async () => {
    main.focus();
    await controller.command(":resume");
  });
  const chooser = screen.getByRole("dialog", { name: "プロジェクトを選ぶ" });
  expect(chooser).toHaveClass("max-w-lg");
  expect(chooser).not.toHaveClass("h-[80%]", "w-[80%]");
  await act(async () => fireEvent.keyDown(within(chooser).getByRole("combobox"), { key: "Enter" }));
  const finder = screen.getByRole("dialog", { name: "会話を探す" });
  expect(finder).toHaveClass("h-[80%]", "w-[80%]");
  expect(finder).not.toHaveClass("max-w-5xl", "h-[min(34rem,100%)]");
  expect(await within(finder).findByText("このプロジェクトに会話はありません")).toBeVisible();
});

it("履歴の 404 で一覧を読み直しても、別の会話を自動で開ける選択にしない", async () => {
  const { dialog, navigate, search } = await openResume(async (input) => {
    const path = requestPath(input);
    if (path.endsWith("/conversations"))
      return Response.json({
        conversations: [candidate("gone", "消えた履歴", 100), candidate("other", "もう一件", 50)],
        issueThreads: [],
      });
    if (path.endsWith("/claude") || path.endsWith("/codex")) return blankHistory();
    if (path.endsWith("/gone")) return new Response(null, { status: 404 });
    throw new Error("Unexpected route " + path);
  });
  expect(await dialog.findByText("会話が見つかりません", { exact: true })).toBeVisible();
  expect(dialog.getByRole("option", { name: /もう一件/ })).toHaveAttribute(
    "aria-selected",
    "false",
  );
  await act(async () => fireEvent.keyDown(search, { key: "Enter" }));
  expect(navigate).not.toHaveBeenCalled();
});

it("切り替え前の質問・選択肢・許可の確認を履歴順に読み取れる", async () => {
  const events: Event[] = [
    {
      seq: 1,
      createdAt: 0,
      type: "question",
      payload: {
        request_id: "ask",
        questions: [
          {
            question: "保存先は？",
            header: "確認",
            options: [{ label: "共有先", description: "" }],
            multi_select: false,
          },
        ],
      },
    },
    {
      seq: 2,
      createdAt: 0,
      type: "permission_request",
      payload: { request_id: "permission", tool_name: "Write", title: "ファイルの更新", input: {} },
    },
    { seq: 3, createdAt: 0, type: "agent_changed", payload: { from: "claude", to: "codex" } },
  ];
  const { dialog } = await openResume(async (input) => {
    const path = requestPath(input);
    if (path.endsWith("/conversations"))
      return Response.json({
        conversations: [candidate("a", "切り替えた会話", 100)],
        issueThreads: [],
      });
    if (path.endsWith("/claude") || path.endsWith("/codex")) return blankHistory();
    if (path.endsWith("/a"))
      return Response.json({ conversation: { cwd: "/project", lastSeq: events.length } });
    if (path.includes("/a/events")) return Response.json({ events, hasMore: false });
    throw new Error("Unexpected route " + path);
  });
  const pane = within(dialog.getByRole("region", { name: "プレビュー" }));
  const buffer = await pane.findByRole("textbox", { name: "バッファ" });
  expect(buffer.textContent).toMatch(
    /Q1\. 保存先は？\s*1\.\s*A\. 共有先\s*許可の確認: ファイルの更新（切り替え前の確認）\s*エージェントを Codex に切り替えました/,
  );
  expect(within(buffer).queryByRole("button")).toBeNull();
});

it("プレビューのツールのまとまり、個別の結果、長い差分をそれぞれ操作できる", async () => {
  const events: Event[] = [
    {
      seq: 1,
      createdAt: 0,
      type: "tool_result",
      payload: {
        tool_use_id: "edit",
        content: "更新した結果",
        bytes: 15,
        truncated: false,
        is_error: false,
      },
    },
    {
      seq: 2,
      createdAt: 0,
      type: "diff",
      payload: {
        tool_use_id: "edit",
        path: "/project/a.txt",
        change: "create",
        hunks: [],
        content: Array.from({ length: 26 }, (_, index) => `差分の行 ${index + 1}`).join("\n"),
        truncated: false,
      },
    },
  ];
  const { dialog } = await openResume(async (input) => {
    const path = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (path.endsWith("/conversations"))
      return Response.json({
        conversations: [candidate("a", "ツールの履歴", 100)],
        issueThreads: [],
      });
    if (path.endsWith("/claude") || path.endsWith("/codex")) return blankHistory();
    if (path.endsWith("/a"))
      return Response.json({ conversation: { cwd: "/project", lastSeq: events.length } });
    if (path.includes("/a/events")) return Response.json({ events, hasMore: false });
    throw new Error("Unexpected route " + path);
  });
  const pane = within(dialog.getByRole("region", { name: "プレビュー" }));
  const group = await pane.findByRole("button", { name: /ツールの実行を表示/ });
  await act(async () => fireEvent.click(group));
  const result = await pane.findByRole("button", { name: /結果を表示/ });
  const expandedGroup = pane.getByRole("button", { name: /ツールの実行を隠す/ });
  expandedGroup.focus();
  await act(async () => fireEvent.keyDown(expandedGroup, { key: "Tab" }));
  expect(result).toHaveFocus();
  await act(async () => fireEvent.keyDown(result, { key: "Enter" }));
  expect(await pane.findByText(/更新した結果/)).toBeVisible();

  const diff = pane.getByRole("button", { name: /残り 16 行/ });
  await act(async () => fireEvent.click(diff));
  expect(await pane.findByText(/差分の行 26/)).toBeVisible();
  expect(pane.getByText(/更新した結果/)).toBeVisible();

  const expandedResult = pane.getByRole("button", { name: /結果を隠す/ });
  expandedResult.focus();
  await act(async () => fireEvent.keyDown(expandedResult, { key: " " }));
  expect(pane.queryByText(/更新した結果/)).toBeNull();
  expect(pane.getByText(/差分の行 26/)).toBeVisible();
});

it("プレビューの結果に同じ ID の先頭のツール名を表示する", async () => {
  const events: Event[] = [
    {
      seq: 1,
      createdAt: 0,
      type: "tool_use",
      payload: {
        tool_use_id: "tool",
        name: "Bash",
        input: { command: "first" },
        parent_tool_use_id: null,
      },
    },
    {
      seq: 2,
      createdAt: 0,
      type: "tool_use",
      payload: {
        tool_use_id: "tool",
        name: "Bash",
        input: { command: "second" },
        parent_tool_use_id: null,
      },
    },
    {
      seq: 3,
      createdAt: 0,
      type: "tool_result",
      payload: {
        tool_use_id: "tool",
        content: "結果",
        bytes: 6,
        truncated: false,
        is_error: false,
      },
    },
  ];
  render(<ConversationPreview preview={{ id: "history", cwd: "/project", events }} />);
  await act(async () =>
    fireEvent.click(await screen.findByRole("button", { name: /ツールの実行を表示/ })),
  );
  expect(screen.getByRole("button", { name: "▸ 結果を表示 (1 行・Bash(first))" })).toBeVisible();
});

it("プレビューを展開してから一覧の会話を選ぶと検索欄へ戻り、同じ会話は展開を保つ", async () => {
  const reads: string[] = [];
  const { dialog, search } = await openResume(async (input) => {
    const path = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (path.endsWith("/conversations"))
      return Response.json({
        conversations: [candidate("a", "ツールの履歴", 100), candidate("b", "別の履歴", 50)],
        issueThreads: [],
      });
    if (path.endsWith("/claude") || path.endsWith("/codex")) return blankHistory();

    reads.push(path);
    if (path === "/api/conversations/a" || path === "/api/conversations/b")
      return Response.json({ conversation: { cwd: "/project", lastSeq: 1 } });
    if (path.includes("/a/events"))
      return Response.json({
        events: [
          {
            seq: 1,
            createdAt: 0,
            type: "tool_result",
            payload: {
              tool_use_id: "read",
              content: "履歴の出力",
              bytes: 15,
              truncated: false,
              is_error: false,
            },
          },
        ],
        hasMore: false,
      });
    if (path.includes("/b/events")) return eventPage("別の会話の本文");
    throw new Error("Unexpected route " + path);
  });
  const pane = within(dialog.getByRole("region", { name: "プレビュー" }));
  const collapsed = await pane.findByRole("button", { name: /ツールの実行を表示/ });
  await act(async () => fireEvent.click(collapsed));
  const expanded = await pane.findByRole("button", { name: /ツールの実行を隠す/ });
  expect(expanded).toHaveFocus();

  await act(async () => fireEvent.click(dialog.getByRole("option", { name: /ツールの履歴/ })));
  expect(search).toHaveFocus();
  expect(expanded).toBeVisible();

  await act(async () => setEditorValue(search, "ツール"));
  expect(dialog.getAllByRole("option")).toHaveLength(1);
  const navigationKeys = [
    { key: "ArrowDown" },
    { key: "ArrowUp" },
    { key: "n", ctrlKey: true },
    { key: "p", ctrlKey: true },
  ];
  for (const key of navigationKeys) {
    expanded.focus();
    await act(async () => fireEvent.keyDown(expanded, key));
    expect(search).toHaveFocus();
    expect(expanded).toBeVisible();
  }
  expect(reads).toEqual(["/api/conversations/a", "/api/conversations/a/events?after=0&limit=2000"]);

  await act(async () => setEditorValue(search, ""));
  expanded.focus();
  await act(async () => fireEvent.click(dialog.getByRole("option", { name: /別の履歴/ })));
  expect(search).toHaveFocus();
  expect(await pane.findByText("別の会話の本文", { exact: true })).toBeVisible();
});

it("プレビューの結果を開くと本文の API から本文を取得して表示する", async () => {
  const reads: string[] = [];
  const { dialog } = await openResume(async (input) => {
    const path = requestPath(input);
    if (path.endsWith("/conversations"))
      return Response.json({
        conversations: [candidate("a", "結果の履歴", 100)],
        issueThreads: [],
      });
    if (path.endsWith("/claude") || path.endsWith("/codex")) return blankHistory();
    if (path === "/api/conversations/a")
      return Response.json({ conversation: { cwd: "/project", lastSeq: 2 } });
    if (path === "/api/conversations/a/events?after=0&limit=2000")
      return Response.json({
        events: [
          {
            seq: 1,
            createdAt: 0,
            type: "tool_use",
            payload: {
              tool_use_id: "tool",
              name: "Bash",
              input: { command: "echo" },
              parent_tool_use_id: null,
            },
          },
          {
            seq: 2,
            createdAt: 0,
            type: "tool_result",
            payload: {
              tool_use_id: "tool",
              lines: 2,
              bytes: 16,
              truncated: false,
              is_error: false,
            },
          },
        ],
        hasMore: false,
      });
    if (path === "/api/conversations/a/events/2/content") {
      reads.push(path);
      return Response.json({ content: "一行目\n二行目" });
    }
    throw new Error("Unexpected route " + path);
  });
  const pane = within(dialog.getByRole("region", { name: "プレビュー" }));
  await act(async () =>
    fireEvent.click(await pane.findByRole("button", { name: /ツールの実行を表示/ })),
  );
  await act(async () =>
    fireEvent.click(await pane.findByRole("button", { name: /結果を表示 \(2 行/ })),
  );
  expect(await pane.findByText(/一行目/)).toBeVisible();
  expect(reads).toEqual(["/api/conversations/a/events/2/content"]);
});

it(":resume のプレビューを Ctrl+d / Ctrl+u で半画面ずつスクロールし、候補の選択を保ち、PgUp / PgDn では動かず案内にも出ない", async () => {
  const events: Event[] = Array.from({ length: 40 }, (_, index) => ({
    seq: index + 1,
    createdAt: 0,
    type: "assistant_text",
    payload: { text: `行 ${index + 1}`, parent_tool_use_id: null },
  }));
  const { dialog, search } = await openResume(async (input) => {
    const path = requestPath(input);
    if (path.endsWith("/conversations"))
      return Response.json({
        conversations: [candidate("a", "長い履歴", 100)],
        issueThreads: [],
      });
    if (path.endsWith("/claude") || path.endsWith("/codex")) return blankHistory();
    if (path === "/api/conversations/a")
      return Response.json({ conversation: { cwd: "/project", lastSeq: events.length } });
    if (path.includes("/a/events")) return Response.json({ events, hasMore: false });
    throw new Error("Unexpected route " + path);
  });
  const pane = within(dialog.getByRole("region", { name: "プレビュー" }));
  const buffer = await pane.findByRole("textbox", { name: "バッファ" });
  const scroller = buffer.closest(".cm-editor")!.querySelector<HTMLElement>(".cm-scroller")!;
  const scrollBy = vi.fn();
  scroller.scrollBy = scrollBy;
  Object.defineProperty(scroller, "clientHeight", { value: 400, configurable: true });
  expect(dialog.queryByText(/PgUp|PgDn/)).toBeNull();
  await act(async () => fireEvent.keyDown(search, { key: "d", ctrlKey: true }));
  expect(scrollBy).toHaveBeenLastCalledWith({ top: 200 });
  await act(async () => fireEvent.keyDown(search, { key: "u", ctrlKey: true }));
  expect(scrollBy).toHaveBeenLastCalledWith({ top: -200 });
  await act(async () => fireEvent.keyDown(search, { key: "PageDown" }));
  await act(async () => fireEvent.keyDown(search, { key: "PageUp" }));
  expect(scrollBy.mock.calls).toEqual([[{ top: 200 }], [{ top: -200 }]]);
  expect(dialog.getByRole("option", { name: /長い履歴/ })).toHaveAttribute("aria-selected", "true");
});

async function openResumeIme({
  fetcher,
  initial,
  words = {},
  enabled = false,
}: {
  fetcher: typeof fetch;
  initial: () => { id: string; name: string } | null;
  words?: Record<string, string[]>;
  enabled?: boolean;
}) {
  const ime = createTestIme({ words });
  const navigate = vi.fn();
  const controller = new BufferController({ navigate, ime: ime.engine });
  const project = initial();
  release = registerConversationResume(
    controller,
    createResumeApi(fetcher),
    () => 100,
    () => project,
  );
  render(
    <Layout
      controller={controller}
      main={<Buffer side="main" lines={[{ kind: "text", text: "元の画面" }]} onReady={() => {}} />}
    />,
  );
  const main = screen.getByRole("textbox", { name: "バッファ" });
  if (enabled) {
    await act(async () => {
      ime.engine.toggle();
      await ime.settle();
    });
  }
  await act(async () => {
    main.focus();
    await controller.command(":resume");
  });
  const dialog = within(
    screen.getByRole("dialog", {
      name: project ? "会話を探す" : "プロジェクトを選ぶ",
    }),
  );
  const press = async (key: string, init: Partial<KeyboardEventInit> = {}) => {
    await act(async () => {
      fireEvent.keyDown(dialog.getByRole("combobox"), { key, ...init });
      await ime.settle();
    });
  };
  const typeKeys = async (text: string) => {
    for (const char of text) await press(char);
  };
  return { ime, navigate, main, dialog, press, typeKeys };
}

it("（US-085）:resume のプロジェクト名の検索欄で日本語入力を使って語を確定すると候補が絞られ、Enter でそのプロジェクトに決まる", async () => {
  const seen: string[] = [];
  const app = await openResumeIme({
    words: { にほんご: ["日本語", "二本後"] },
    initial: () => null,
    fetcher: async (input) => {
      const path = requestPath(input);
      seen.push(path);
      if (path === "/api/projects")
        return Response.json({
          projects: [
            { id: "jp", name: "日本語プロジェクト" },
            { id: "other", name: "別のプロジェクト" },
          ],
        });
      if (path.endsWith("/conversations")) return blankCandidates();
      if (path.endsWith("/claude") || path.endsWith("/codex")) return blankHistory();
      throw new Error("Unexpected route " + path);
    },
  });
  expect(await app.dialog.findByRole("option", { name: "日本語プロジェクト" })).toBeVisible();
  expect(app.dialog.getByRole("option", { name: "別のプロジェクト" })).toBeVisible();
  expect(app.dialog.getByText("Ctrl+j 日本語入力")).toBeVisible();
  await app.press("j", { ctrlKey: true });
  expect(app.dialog.getByRole("status", { name: "入力モード" })).toHaveTextContent("あ");
  expect(app.dialog.getByText("Ctrl+j 日本語入力を止める")).toBeVisible();
  await app.typeKeys("nihongo");
  expect(editorValue(app.dialog.getByRole("combobox"))).toBe("");
  expect(
    within(app.dialog.getByRole("listbox", { name: "プロジェクトの候補" })).getAllByRole("option"),
  ).toHaveLength(2);
  expect(app.dialog.getByRole("listbox", { name: "日本語入力の候補" })).toBeVisible();
  expect(app.dialog.getByText("Ctrl+j 日本語入力を止める")).toBeVisible();
  expect(app.dialog.queryByText("↑↓ 候補を選ぶ")).toBeNull();
  await app.press(" ");
  await app.press("Enter");
  expect(editorValue(app.dialog.getByRole("combobox"))).toBe("日本語");
  await waitFor(() =>
    expect(app.dialog.queryByRole("option", { name: "別のプロジェクト" })).toBeNull(),
  );
  expect(app.dialog.getByRole("option", { name: "日本語プロジェクト" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(app.dialog.getByText("↑↓ 候補を選ぶ")).toBeVisible();
  expect(app.dialog.getByText("Ctrl+j 日本語入力を止める")).toBeVisible();
  await app.press("Enter");
  await waitFor(() => expect(seen).toContain("/api/projects/jp/conversations"));
  expect(editorValue(app.dialog.getByRole("combobox"))).toBe("");
  expect(app.dialog.getByText("Ctrl+j 日本語入力を止める")).toBeVisible();
});

it("（US-085）:resume の会話の題名の検索欄は会話の入力欄とオンの状態を共有し、確定した語で候補を絞って Enter で開く", async () => {
  const app = await openResumeIme({
    enabled: true,
    words: { にほんご: ["日本語", "二本後"] },
    initial: () => ({ id: "p", name: "プロジェクト" }),
    fetcher: async (input) => {
      const path = requestPath(input);
      if (path === "/api/projects/p/conversations")
        return Response.json({
          conversations: [candidate("c1", "日本語の会話", 100), candidate("c2", "別の会話", 50)],
          issueThreads: [],
        });
      if (path.endsWith("/claude") || path.endsWith("/codex")) return blankHistory();
      if (path === "/api/conversations/c1" || path === "/api/conversations/c2")
        return Response.json({ conversation: { cwd: "/project", lastSeq: 0 } });
      throw new Error("Unexpected route " + path);
    },
  });
  expect(await app.dialog.findByRole("option", { name: /日本語の会話/ })).toBeVisible();
  expect(app.dialog.getByRole("option", { name: /別の会話/ })).toBeVisible();
  expect(app.dialog.getByText("Ctrl+j 日本語入力を止める")).toBeVisible();
  await app.typeKeys("nihongo");
  expect(editorValue(app.dialog.getByRole("combobox"))).toBe("");
  expect(
    within(app.dialog.getByRole("listbox", { name: "会話の候補" })).getAllByRole("option"),
  ).toHaveLength(2);
  expect(app.dialog.getByRole("listbox", { name: "日本語入力の候補" })).toBeVisible();
  await app.press(" ");
  await app.press("Enter");
  expect(editorValue(app.dialog.getByRole("combobox"))).toBe("日本語");
  await waitFor(() => expect(app.dialog.queryByRole("option", { name: /別の会話/ })).toBeNull());
  expect(app.dialog.getByRole("option", { name: /日本語の会話/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await app.press("Enter");
  expect(app.navigate).toHaveBeenCalledWith("/conversations/c1");
});

it("（US-085）:resume の引き継ぎ中は検索欄が読み取り専用になり、Ctrl+j を押しても日本語入力はオンにならない", async () => {
  let complete!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    complete = resolve;
  });
  const app = await openResumeIme({
    initial: () => ({ id: "p", name: "プロジェクト" }),
    fetcher: async (input) => {
      const path = requestPath(input);
      if (path.endsWith("/conversations")) return blankCandidates();
      if (path.endsWith("/claude")) return blankHistory();
      if (path.endsWith("/codex")) return cliCandidates();
      if (path.endsWith("/other")) return Response.json({ messages: [] });
      if (path.endsWith("/other/open")) return pending;
      throw new Error("Unexpected route " + path);
    },
  });
  const open = await app.dialog.findByRole("button", { name: "Mantra で開く" });
  expect(open).toBeEnabled();
  await act(async () => {
    fireEvent.click(open);
  });
  expect(app.dialog.getByText("引き継ぎ中")).toBeVisible();
  expect(app.dialog.getByRole("combobox")).toHaveFocus();
  expect(app.dialog.queryByText("Ctrl+j 日本語入力")).toBeNull();
  await app.press("j", { ctrlKey: true });
  expect(app.ime.engine.enabled()).toBe(false);
  expect(app.dialog.queryByRole("status", { name: "入力モード" })).toBeNull();
  await app.press("k");
  expect(editorValue(app.dialog.getByRole("combobox"))).toBe("");
  expect(app.dialog.queryByRole("listbox", { name: "日本語入力の候補" })).toBeNull();
  await act(async () => {
    complete(Response.json({ conversationId: "opened" }));
  });
  await waitFor(() => expect(app.navigate).toHaveBeenCalledWith("/conversations/opened"));
});

it("モーダルを閉じてから開き直すと段階・プロジェクト・検索語・候補・選んでいる候補・プレビュー (先頭の行と折りたたみ) が戻る", async () => {
  const reads: string[] = [];
  const events: Event[] = [
    {
      seq: 1,
      createdAt: 0,
      type: "tool_use",
      payload: {
        tool_use_id: "tool",
        name: "Bash",
        input: { command: "echo" },
        parent_tool_use_id: null,
      },
    },
    {
      seq: 2,
      createdAt: 0,
      type: "tool_result",
      payload: { tool_use_id: "tool", lines: 2, bytes: 16, truncated: false, is_error: false },
    },
    ...Array.from({ length: 40 }, (_, index) => ({
      seq: index + 3,
      createdAt: 0,
      type: "assistant_text" as const,
      payload: { text: `行 ${index + 3}`, parent_tool_use_id: null },
    })),
  ];
  const { controller, dialog, search } = await openResume(async (input) => {
    const path = requestPath(input);
    reads.push(path);
    if (path.endsWith("/conversations"))
      return Response.json({
        conversations: [candidate("a", "ツールの履歴", 100), candidate("b", "別の履歴", 50)],
        issueThreads: [],
      });
    if (path.endsWith("/claude") || path.endsWith("/codex")) return blankHistory();
    if (path === "/api/conversations/a")
      return Response.json({ conversation: { cwd: "/project", lastSeq: events.length } });
    if (path === "/api/conversations/a/events/2/content")
      return Response.json({ content: "一行目\n二行目" });
    if (path.includes("/a/events")) return Response.json({ events, hasMore: false });
    if (path === "/api/conversations/b")
      return Response.json({ conversation: { cwd: "/project", lastSeq: 1 } });
    if (path.includes("/b/events")) return eventPage("別の会話の本文");
    throw new Error("Unexpected route " + path);
  });
  const pane = within(dialog.getByRole("region", { name: "プレビュー" }));
  const group = await pane.findByRole("button", { name: /ツールの実行を表示/ });
  await act(async () => fireEvent.click(group));
  await act(async () =>
    fireEvent.click(await pane.findByRole("button", { name: /結果を表示 \(2 行/ })),
  );
  expect(await pane.findByText(/一行目/)).toBeVisible();
  await act(async () => setEditorValue(search, "ツール"));
  const buffer = pane.getByRole("textbox", { name: "バッファ" });
  const view = EditorView.findFromDOM(buffer)!;
  const original = view.lineBlockAtHeight.bind(view);
  const firstBlock = original(0);
  view.lineBlockAtHeight = ((height: number) =>
    height >= 24
      ? (Object.assign(Object.create(null) as object, firstBlock, {
          from: view.state.doc.line(22).from,
        }) as ReturnType<typeof original>)
      : original(height)) as typeof view.lineBlockAtHeight;
  let top = 24;
  Object.defineProperty(view.scrollDOM, "scrollTop", {
    get: () => top,
    set: (value: number) => {
      top = value;
    },
    configurable: true,
  });
  await act(async () => fireEvent.scroll(view.scrollDOM));
  await act(async () => fireEvent.keyDown(search, { key: "Escape" }));
  expect(screen.queryByRole("dialog", { name: "会話を探す" })).toBeNull();
  const readsBefore = reads.length;
  const clientHeight = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  const geometry = mockScrollGeometryFromCreate();
  try {
    await act(async () => {
      await controller.command(":resume");
    });
    const reopened = within(screen.getByRole("dialog", { name: "会話を探す" }));
    expect(reopened.getByRole("button", { name: /プロジェクトを変更 プロジェクト/ })).toBeVisible();
    expect(editorValue(reopened.getByRole("combobox"))).toBe("ツール");
    expect(reopened.getByRole("option", { name: /ツールの履歴/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await reopened.findByRole("button", { name: /結果を隠す/ })).toBeVisible();
    expect(reopened.getByText(/一行目/)).toBeVisible();
    const restoredView = EditorView.findFromDOM(
      reopened.getByRole("textbox", { name: "バッファ" }),
    )!;
    expect(restoredView.state.doc.lineAt(restoredView.state.selection.main.head).number - 1).toBe(
      21,
    );
    await settleScroll();
    const scrollTop = geometry.top(restoredView);
    expect({
      topLine:
        restoredView.state.doc.lineAt(restoredView.lineBlockAtHeight(scrollTop).from).number - 1,
      scrollTop,
    }).toEqual({ topLine: 21, scrollTop: 21 * 24 });
    expect(reads.length).toBe(readsBefore);
  } finally {
    geometry.restore();
    clientHeight.mockRestore();
  }
});

it("プロジェクトを選ぶ段階で閉じてから開き直すと、選んだプロジェクトの会話を探す段階に戻る", async () => {
  const navigate = vi.fn();
  const controller = new BufferController({ navigate });
  release = registerConversationResume(
    controller,
    createResumeApi(async (input) => {
      const path = requestPath(input);
      if (path === "/api/projects")
        return Response.json({ projects: [{ id: "p", name: "プロジェクト" }] });
      if (path.endsWith("/conversations")) return blankCandidates();
      if (path.endsWith("/claude") || path.endsWith("/codex")) return blankHistory();
      throw new Error("Unexpected route " + path);
    }),
    () => 100,
    () => null,
  );
  render(
    <Layout
      controller={controller}
      main={<Buffer side="main" lines={[{ kind: "text", text: "元の画面" }]} onReady={() => {}} />}
    />,
  );
  const main = screen.getByRole("textbox", { name: "バッファ" });
  await act(async () => {
    main.focus();
    await controller.command(":resume");
  });
  const chooser = within(screen.getByRole("dialog", { name: "プロジェクトを選ぶ" }));
  await act(async () => fireEvent.keyDown(chooser.getByRole("combobox"), { key: "Enter" }));
  expect(screen.getByRole("dialog", { name: "会話を探す" })).toBeVisible();
  await act(async () =>
    fireEvent.keyDown(
      within(screen.getByRole("dialog", { name: "会話を探す" })).getByRole("combobox"),
      { key: "Escape" },
    ),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => {
    await controller.command(":resume");
  });
  const reopened = within(screen.getByRole("dialog", { name: "会話を探す" }));
  expect(reopened.getByRole("button", { name: /プロジェクトを変更 プロジェクト/ })).toBeVisible();
});

it("閉じたときに読み込み中だった読み取りは開き直すと読み直す", async () => {
  const pendingConversations: ((response: Response) => void)[] = [];
  const pendingPreview: ((response: Response) => void)[] = [];
  const seen: string[] = [];
  const { controller } = await openResume(async (input) => {
    const path = requestPath(input);
    seen.push(path);
    if (path.endsWith("/conversations"))
      return new Promise<Response>((resolve) => pendingConversations.push(resolve));
    if (path.endsWith("/claude") || path.endsWith("/codex")) return blankHistory();
    if (path === "/api/conversations/a")
      return new Promise<Response>((resolve) => pendingPreview.push(resolve));
    if (path.includes("/a/events")) return eventPage("履歴 a");
    throw new Error("Unexpected route " + path);
  });
  const current = () => within(screen.getByRole("dialog", { name: "会話を探す" }));
  expect(seen.filter((path) => path.endsWith("/conversations"))).toHaveLength(1);
  await act(async () => fireEvent.keyDown(current().getByRole("combobox"), { key: "Escape" }));
  await act(async () => {
    await controller.command(":resume");
  });
  expect(seen.filter((path) => path.endsWith("/conversations"))).toHaveLength(2);
  await act(async () =>
    pendingConversations[1]!(
      Response.json({
        conversations: [candidate("a", "会話 a", 100)],
        issueThreads: [],
      }),
    ),
  );
  await waitFor(() => expect(current().getByRole("option", { name: /会話 a/ })).toBeVisible());
  expect(seen.filter((path) => path === "/api/conversations/a")).toHaveLength(1);
  await act(async () => fireEvent.keyDown(current().getByRole("combobox"), { key: "Escape" }));
  await act(async () => {
    await controller.command(":resume");
  });
  expect(seen.filter((path) => path === "/api/conversations/a")).toHaveLength(2);
  await act(async () =>
    pendingPreview[1]!(Response.json({ conversation: { cwd: "/project", lastSeq: 1 } })),
  );
  expect(await current().findByText("履歴 a", { exact: true })).toBeVisible();
});

it("CLI の引き継ぎ中に閉じてから開き直すと検索の状態に戻り、遅れて届いた結果は通知だけにする", async () => {
  let complete!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    complete = resolve;
  });
  const { controller, dialog, navigate, search } = await openResume(async (input) => {
    const path = requestPath(input);
    if (path.endsWith("/conversations")) return blankCandidates();
    if (path.endsWith("/claude")) return blankHistory();
    if (path.endsWith("/codex")) return cliCandidates();
    if (path.endsWith("/other")) return Response.json({ messages: [] });
    if (path.endsWith("/other/open")) return pending;
    throw new Error("Unexpected route " + path);
  });
  await act(async () => setEditorValue(search, "ほか"));
  await act(async () =>
    fireEvent.click(await dialog.findByRole("button", { name: "Mantra で開く" })),
  );
  expect(dialog.getByText("引き継ぎ中")).toBeVisible();
  await act(async () => fireEvent.keyDown(search, { key: "Escape" }));
  expect(screen.queryByRole("dialog", { name: "会話を探す" })).toBeNull();
  await act(async () => {
    await controller.command(":resume");
  });
  const reopened = within(screen.getByRole("dialog", { name: "会話を探す" }));
  expect(editorValue(reopened.getByRole("combobox"))).toBe("ほか");
  expect(reopened.getByRole("option", { name: /ほかの作業/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(reopened.queryByText("引き継ぎ中")).toBeNull();
  expect(reopened.getByRole("button", { name: "Mantra で開く" })).toBeEnabled();
  await act(async () => complete(Response.json({ conversationId: "opened" })));
  expect(screen.getByRole("status", { name: "メッセージ" })).toHaveTextContent(
    "CLI の会話を引き継ぎました",
  );
  expect(navigate).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog", { name: "会話を探す" })).toBeVisible();
  expect(editorValue(reopened.getByRole("combobox"))).toBe("ほか");
});

it("CLI の引き継ぎの失敗の理由と「もう一度分岐する」は閉じて開き直しても残る", async () => {
  const { controller, dialog, search } = await openResume(async (input) => {
    const path = requestPath(input);
    if (path.endsWith("/conversations")) return blankCandidates();
    if (path.endsWith("/claude")) return blankHistory();
    if (path.endsWith("/codex")) return cliCandidates();
    if (path.endsWith("/other")) return Response.json({ messages: [] });
    if (path.endsWith("/other/open"))
      return Response.json(
        {
          error: {
            code: "conflict",
            message: "分岐の結果を確認できませんでした",
            details: { reason: "fork_outcome_unknown", attemptId: "attempt" },
          },
        },
        { status: 409 },
      );
    throw new Error("Unexpected route " + path);
  });
  await act(async () => setEditorValue(search, "ほか"));
  await act(async () =>
    fireEvent.click(await dialog.findByRole("button", { name: "Mantra で開く" })),
  );
  expect(
    await dialog.findByText("分岐の結果を確認できませんでした", { exact: true }),
  ).toBeVisible();
  expect(dialog.getByRole("button", { name: "もう一度分岐する" })).toBeVisible();
  await act(async () => fireEvent.keyDown(search, { key: "Escape" }));
  await act(async () => {
    await controller.command(":resume");
  });
  const reopened = within(screen.getByRole("dialog", { name: "会話を探す" }));
  expect(editorValue(reopened.getByRole("combobox"))).toBe("ほか");
  expect(reopened.getByRole("option", { name: /ほかの作業/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(reopened.getByText("分岐の結果を確認できませんでした", { exact: true })).toBeVisible();
  expect(reopened.getByRole("button", { name: "もう一度分岐する" })).toBeVisible();
});

it("閉じたときに読み込み中だったプロジェクトの一覧は開き直すと読み直す", async () => {
  const pending: ((response: Response) => void)[] = [];
  const seen: string[] = [];
  const navigate = vi.fn();
  const controller = new BufferController({ navigate });
  release = registerConversationResume(
    controller,
    createResumeApi(async (input) => {
      const path = requestPath(input);
      seen.push(path);
      if (path === "/api/projects")
        return new Promise<Response>((resolve) => pending.push(resolve));
      throw new Error("Unexpected route " + path);
    }),
    () => 100,
    () => null,
  );
  render(
    <Layout
      controller={controller}
      main={<Buffer side="main" lines={[{ kind: "text", text: "元の画面" }]} onReady={() => {}} />}
    />,
  );
  const main = screen.getByRole("textbox", { name: "バッファ" });
  await act(async () => {
    main.focus();
    await controller.command(":resume");
  });
  expect(seen.filter((path) => path === "/api/projects")).toHaveLength(1);
  await act(async () =>
    fireEvent.keyDown(
      within(screen.getByRole("dialog", { name: "プロジェクトを選ぶ" })).getByRole("combobox"),
      { key: "Escape" },
    ),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => {
    await controller.command(":resume");
  });
  expect(seen.filter((path) => path === "/api/projects")).toHaveLength(2);
  await act(async () =>
    pending[1]!(Response.json({ projects: [{ id: "p", name: "プロジェクト" }] })),
  );
  const chooser = within(screen.getByRole("dialog", { name: "プロジェクトを選ぶ" }));
  expect(await chooser.findByRole("option", { name: "プロジェクト" })).toBeVisible();
});

it("閉じたときに読み込み中だった Claude Code と Codex CLI の候補は開き直すと読み直す", async () => {
  const pending: Record<"claude" | "codex", ((response: Response) => void)[]> = {
    claude: [],
    codex: [],
  };
  const seen: string[] = [];
  const { controller } = await openResume(async (input) => {
    const path = requestPath(input);
    seen.push(path);
    if (path.endsWith("/conversations")) return blankCandidates();
    if (path.endsWith("/cli-sessions/claude"))
      return new Promise<Response>((resolve) => pending.claude.push(resolve));
    if (path.endsWith("/cli-sessions/codex"))
      return new Promise<Response>((resolve) => pending.codex.push(resolve));
    if (path.endsWith("/cli-sessions/claude/c")) return Response.json({ messages: [] });
    if (path.endsWith("/cli-sessions/codex/x")) return Response.json({ messages: [] });
    throw new Error("Unexpected route " + path);
  });
  const current = () => within(screen.getByRole("dialog", { name: "会話を探す" }));
  expect(seen.filter((path) => path.endsWith("/cli-sessions/claude"))).toHaveLength(1);
  expect(seen.filter((path) => path.endsWith("/cli-sessions/codex"))).toHaveLength(1);
  await act(async () => fireEvent.keyDown(current().getByRole("combobox"), { key: "Escape" }));
  await act(async () => {
    await controller.command(":resume");
  });
  expect(seen.filter((path) => path.endsWith("/cli-sessions/claude"))).toHaveLength(2);
  expect(seen.filter((path) => path.endsWith("/cli-sessions/codex"))).toHaveLength(2);
  await act(async () => {
    pending.claude[1]!(
      Response.json({
        sessions: [{ id: "c", title: "Claude の会話", lastActivityAt: 100 }],
        nextCursor: null,
      }),
    );
    pending.codex[1]!(
      Response.json({
        sessions: [{ id: "x", title: "Codex の会話", lastActivityAt: 50 }],
        nextCursor: null,
      }),
    );
  });
  expect(await current().findByRole("option", { name: /Claude の会話/ })).toBeVisible();
  expect(current().getByRole("option", { name: /Codex の会話/ })).toBeVisible();
});

it("CLI の引き継ぎ中に閉じてから開き直した後に失敗が届くと、失敗の理由を通知だけにする", async () => {
  let complete!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    complete = resolve;
  });
  const { controller, dialog, navigate, search } = await openResume(async (input) => {
    const path = requestPath(input);
    if (path.endsWith("/conversations")) return blankCandidates();
    if (path.endsWith("/claude")) return blankHistory();
    if (path.endsWith("/codex")) return cliCandidates();
    if (path.endsWith("/other")) return Response.json({ messages: [] });
    if (path.endsWith("/other/open")) return pending;
    throw new Error("Unexpected route " + path);
  });
  await act(async () => setEditorValue(search, "ほか"));
  await act(async () =>
    fireEvent.click(await dialog.findByRole("button", { name: "Mantra で開く" })),
  );
  expect(dialog.getByText("引き継ぎ中")).toBeVisible();
  await act(async () => fireEvent.keyDown(search, { key: "Escape" }));
  await act(async () => {
    await controller.command(":resume");
  });
  const reopened = within(screen.getByRole("dialog", { name: "会話を探す" }));
  expect(editorValue(reopened.getByRole("combobox"))).toBe("ほか");
  await act(async () =>
    complete(
      Response.json(
        { error: { code: "internal", message: "CLI の引き継ぎに失敗しました" } },
        { status: 500 },
      ),
    ),
  );
  expect(screen.getByRole("alert", { name: "メッセージ" })).toHaveTextContent(
    "! CLI の引き継ぎに失敗しました",
  );
  expect(navigate).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog", { name: "会話を探す" })).toBeVisible();
  expect(reopened.queryByText("引き継ぎ中")).toBeNull();
  expect(editorValue(reopened.getByRole("combobox"))).toBe("ほか");
  expect(reopened.getByRole("option", { name: /ほかの作業/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});
