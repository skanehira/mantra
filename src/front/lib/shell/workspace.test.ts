import { describe, expect, it, vi } from "vite-plus/test";
import type { BufferController } from "../../buffer/controller";
import { BufferController as Controller } from "../../buffer/controller";
import { parseRoute } from "../routes";
import { createWorktreeWorkspace } from "../worktree-workspace";
import type { WorktreeApi } from "../worktree-api";
import { createShellWorkspace, type ShellPort } from "./workspace";

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
}

function worktrees(
  options: {
    conversation?: (id: string) => Promise<unknown>;
    projects?: () => Promise<{ id: string; name: string }[]>;
  } = {},
) {
  const store = storage();
  const browser = { sessionStorage: store } as unknown as Window;
  const conversations = {
    get:
      options.conversation ??
      (async (id: string) => ({
        conversation: {
          id,
          projectId: "p",
          projectName: "shop",
          worktree: { id: "w" },
        },
      })),
    projects: options.projects ?? (async () => [{ id: "p", name: "shop" }]),
  };
  const workspace = createWorktreeWorkspace({
    browser,
    controller: new Controller(),
    api: {} as WorktreeApi,
    conversations: conversations as never,
    stockSession: vi.fn(),
  });
  return { workspace, store };
}

describe("コマンド行のシェルコマンドの実行先", () => {
  it("会話の画面ならその会話、プロジェクトの画面ならプロジェクトか選んだ worktree、ターミナルの画面なら開いたときの ID の組、それ以外はホームにする", async () => {
    const { workspace, store } = worktrees();
    expect(await workspace.shellTarget(parseRoute("/conversations/c"))).toEqual({
      projectId: "p",
      conversationId: "c",
      worktreeId: null,
    });
    expect(await workspace.shellTarget(parseRoute("/conversations/c/file?path=x"))).toEqual({
      projectId: "p",
      conversationId: "c",
      worktreeId: null,
    });
    expect(await workspace.shellTarget(parseRoute("/projects/p"))).toEqual({
      projectId: "p",
      conversationId: null,
      worktreeId: null,
    });
    store.setItem("mantra:worktree:p", "w");
    expect(await workspace.shellTarget(parseRoute("/projects/p"))).toEqual({
      projectId: "p",
      conversationId: null,
      worktreeId: "w",
    });
    store.setItem(
      "mantra:terminal:t1",
      JSON.stringify({
        opened: { id: "t1", cwd: "/x", label: "x", conversationId: "c", reused: false },
        input: { projectId: "p", worktreeId: "w", conversationId: "c", cols: 120, rows: 40 },
        projectName: "shop",
      }),
    );
    expect(await workspace.shellTarget(parseRoute("/terminals/t1"))).toEqual({
      projectId: "p",
      conversationId: "c",
      worktreeId: "w",
    });
    expect(await workspace.shellTarget(parseRoute("/"))).toEqual({
      projectId: null,
      conversationId: null,
      worktreeId: null,
    });
    expect(await workspace.shellTarget(parseRoute("/settings"))).toEqual({
      projectId: null,
      conversationId: null,
      worktreeId: null,
    });
  });

  it("場所が見つからないときは null を返し、実行しない", async () => {
    const { workspace } = worktrees({
      conversation: async () => {
        throw new Error("ありません");
      },
    });
    expect(await workspace.shellTarget(parseRoute("/conversations/missing"))).toBeNull();
    expect(await workspace.shellTarget(parseRoute("/terminals/missing"))).toBeNull();
    const projects = worktrees({
      projects: async () => {
        throw new Error("ありません");
      },
    });
    expect(await projects.workspace.shellTarget(parseRoute("/projects/missing"))).toBeNull();
  });
});

class FakeSocket {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  readonly url: URL;
  readyState = 1;
  readonly sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(url: URL) {
    this.url = url;
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

function shellPort(
  options: {
    controller?: Pick<BufferController, "splitUrl">;
    fetcher?: typeof fetch;
    target?: ShellPort["resolveTarget"];
    listeners?: Set<string>;
  } = {},
) {
  const listeners = options.listeners ?? new Set<string>();
  const browser = {
    location: { href: "http://localhost/" },
    WebSocket: FakeSocket,
    addEventListener: (name: string) => listeners.add(name),
    removeEventListener: (name: string) => listeners.delete(name),
  } as unknown as Window & { WebSocket: typeof WebSocket };
  const controller =
    options.controller ??
    ({ splitUrl: () => "/conversations/c" } as Pick<BufferController, "splitUrl">);
  const worktrees = {
    shellTarget:
      options.target ??
      vi.fn(async () => ({ projectId: "p", conversationId: "c", worktreeId: null })),
  };
  const fetcher = options.fetcher ?? vi.fn(async () => Response.json({}));
  const port = createShellWorkspace({
    browser,
    controller: controller as BufferController,
    fetcher,
    worktrees,
  });
  return { port, listeners, worktrees, fetcher };
}

describe("コマンド行のシェルコマンドの接続の組み込み", () => {
  it("実行先を今の分割ウィンドウの画面から解決する", async () => {
    const worktrees = {
      shellTarget: vi.fn(async () => ({ projectId: "p", conversationId: "c", worktreeId: null })),
    };
    const { port } = shellPort({
      controller: { splitUrl: () => "/projects/p?tab=1" },
      target: worktrees.shellTarget,
    });
    expect(await port.resolveTarget()).toEqual({
      projectId: "p",
      conversationId: "c",
      worktreeId: null,
    });
    expect(worktrees.shellTarget).toHaveBeenCalledWith(parseRoute("/projects/p?tab=1"));
  });

  it("補完のコマンド名とディレクトリの API を呼び、ID の組と探すディレクトリをクエリで渡す", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      urls.push(url);
      return url.includes("/shell/commands")
        ? Response.json({ names: ["git"], truncated: false })
        : Response.json({
            entries: [{ name: "docs", directory: true }],
            truncated: false,
            status: "listed",
          });
    });
    const { port } = shellPort({ fetcher: fetcher as typeof fetch });
    expect(await port.commands()).toEqual({ names: ["git"], truncated: false });
    expect(
      await port.directory({ projectId: "p", conversationId: null, worktreeId: "w" }, "my dir/"),
    ).toEqual({
      entries: [{ name: "docs", directory: true }],
      truncated: false,
      status: "listed",
    });
    const directory = new URL(urls[1]!, "http://localhost");
    expect(directory.pathname).toBe("/api/shell/directory");
    expect([...directory.searchParams.entries()]).toEqual([
      ["projectId", "p"],
      ["worktreeId", "w"],
      ["path", "my dir/"],
    ]);
  });

  it("補完の API に実行先の ID の組とカーソルまでの文を JSON で送り、応答を読む", async () => {
    let seen:
      | { url: string; method?: string; body?: unknown; signal?: AbortSignal | null }
      | undefined;
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      seen = {
        url,
        method: init?.method,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
        signal: init?.signal,
      };
      return Response.json({
        status: "listed",
        candidates: [{ text: "push", directory: false }],
        truncated: false,
      });
    });
    const { port } = shellPort({ fetcher: fetcher as typeof fetch });
    const abort = new AbortController();
    expect(
      await port.complete(
        { projectId: "p", conversationId: null, worktreeId: "w" },
        "git p",
        abort.signal,
      ),
    ).toEqual({
      status: "listed",
      candidates: [{ text: "push", directory: false }],
      truncated: false,
    });
    expect(seen).toEqual({
      url: "/api/shell/complete",
      method: "POST",
      body: { projectId: "p", conversationId: null, worktreeId: "w", text: "git p" },
      signal: abort.signal,
    });
  });

  it("API の失敗は状態コードと message を付けて伝える", async () => {
    const fetcher = vi.fn(async () =>
      Response.json(
        { error: { code: "not_found", message: "プロジェクトがありません" } },
        { status: 404 },
      ),
    );
    const { port } = shellPort({ fetcher: fetcher as typeof fetch });
    await expect(
      port.directory({ projectId: "p", conversationId: null, worktreeId: null }, ""),
    ).rejects.toMatchObject({ status: 404, message: "プロジェクトがありません" });
  });

  it("WebSocket の接続先にコマンドや場所を含めず、run を送り、フレームを読み、閉じたら後始末する", () => {
    FakeSocket.instances = [];
    const { port } = shellPort();
    const frames: unknown[] = [];
    const close = vi.fn();
    const connection = port.connect(
      {
        projectId: "p",
        conversationId: "c",
        worktreeId: null,
        command: "git status",
        cols: 80,
        rows: 24,
      },
      { frame: (frame) => frames.push(frame), close },
    );
    const socket = FakeSocket.instances[0]!;
    expect(`${socket.url.pathname}${socket.url.search}`).toBe("/ws/command-shell");
    socket.onopen?.();
    expect(socket.sent.map((text) => JSON.parse(text))).toEqual([
      {
        type: "run",
        projectId: "p",
        conversationId: "c",
        worktreeId: null,
        command: "git status",
        cols: 80,
        rows: 24,
      },
    ]);
    socket.onmessage?.({ data: JSON.stringify({ type: "started", shell: "zsh", cwd: "/tmp" }) });
    expect(frames).toEqual([{ type: "started", shell: "zsh", cwd: "/tmp" }]);
    connection.send({ type: "interrupt" });
    expect(JSON.parse(socket.sent[1]!)).toEqual({ type: "interrupt" });
    socket.onclose?.();
    expect(close).toHaveBeenCalledTimes(1);
    connection.close();
    expect(socket.closed).toBe(true);

    const invalid = port.connect(
      {
        projectId: null,
        conversationId: null,
        worktreeId: null,
        command: "x",
        cols: 80,
        rows: 24,
      },
      { frame: vi.fn(), close: vi.fn() },
    );
    const bad = FakeSocket.instances[1]!;
    bad.onmessage?.({ data: "not json" });
    expect(bad.closed).toBe(true);
    invalid.close();
  });

  it("ページを離れるときの通知を pagehide と popstate で受け取り、外すと外れる", () => {
    const listeners = new Set<string>();
    const { port } = shellPort({ listeners });
    const handler = vi.fn();
    const off = port.onLeave(handler);
    expect([...listeners].toSorted()).toEqual(["pagehide", "popstate"]);
    off();
    expect(listeners.size).toBe(0);
  });
});
