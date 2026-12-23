import { describe, expect, it, vi } from "vite-plus/test";
import { BufferController } from "./controller";
import { registerWindowCommands, type WindowCommandPorts } from "./window-commands";
import { layoutRects } from "./window-layout";
import type { TerminalRecord } from "../pages/terminal/terminal-page";
import { deferred } from "../deferred.test-support";
import type { WorktreeLocation } from "../lib/worktree-location";

const terminalRecord = (id: string, conversationId: string | null = null): TerminalRecord => ({
  opened: {
    id,
    cwd: "/repo",
    label: "worktree: demo",
    conversationId,
    reused: false,
  },
  input: { projectId: "p1", worktreeId: "w1", conversationId, cols: 120, rows: 40 },
  projectName: "demo",
});

function setup(overrides: Partial<WindowCommandPorts> = {}) {
  const navigate = vi.fn();
  const controller = new BufferController({ navigate, url: "/conversations/c1" });
  const records = new Map<string, TerminalRecord>();
  const openTerminal = vi.fn(overrides.openTerminal ?? (async () => terminalRecord("t1").opened));
  const ports: WindowCommandPorts = {
    conversationApi: {
      projects: vi.fn(async () => []),
      start: vi.fn(async () => ({ conversation: { id: "c2" } as never, notice: null })),
    },
    currentProject: () => ({ id: "p1", name: "demo" }),
    locate: vi.fn(async () => ({
      projectId: "p1",
      projectName: "demo",
      source: "conversation" as const,
      conversationId: "c1",
      worktreeId: "w1",
    })),
    openTerminal,
    terminalRecord: (id) => records.get(id),
    rememberTerminal: (record) => records.set(record.opened.id, record),
    ...overrides,
  };
  const stop = registerWindowCommands(controller, ports);
  return { controller, ports, navigate, records, stop, openTerminal };
}

describe(":new / :vnew のコマンド", () => {
  it(":new を引数なしで実行すると「会話を始める」のモーダルを開き、分割しない", async () => {
    const { controller, ports } = setup();
    await controller.command(":new");
    expect(controller.snapshot().modal).not.toBeNull();
    expect(controller.splitWindows.ids()).toHaveLength(1);
    expect(ports.conversationApi.projects).toHaveBeenCalled();
  });

  it.each(["new", "vnew"])(
    ": %s に terminal 以外の引数や 2 語以上を渡すと、画面は分かれず使い方のエラーを出す",
    async (name) => {
      const { controller, openTerminal } = setup();
      await controller.command(`:${name} files`);
      expect({
        ids: controller.splitWindows.ids(),
        notice: controller.snapshot().notice,
        opened: openTerminal.mock.calls,
      }).toEqual({
        ids: ["w1"],
        notice: { message: `使い方: :${name} [terminal]`, kind: "error" },
        opened: [],
      });
      const fresh = setup();
      await fresh.controller.command(`:${name} terminal extra`);
      expect({
        ids: fresh.controller.splitWindows.ids(),
        notice: fresh.controller.snapshot().notice,
        opened: fresh.openTerminal.mock.calls,
      }).toEqual({
        ids: ["w1"],
        notice: { message: `使い方: :${name} [terminal]`, kind: "error" },
        opened: [],
      });
    },
  );

  it(":vnew terminal は左右に分割し、右の分割ウィンドウにターミナルを開き、右のウィンドウを引き継ぐ", async () => {
    const { controller, openTerminal, navigate, records } = setup();
    controller.openRight({ view: "timeline", target: "c1" });
    const first = controller.splitWindows.focused;
    await controller.command(":vnew terminal");
    await Promise.resolve();
    const ids = controller.splitWindows.ids();
    expect(ids).toHaveLength(2);
    const [left, right] = ids;
    expect(left).toBe(first);
    const rects = layoutRects(controller.snapshot().layout);
    expect(rects.get(right)!.left).toBeCloseTo(rects.get(left)!.right, 9);
    expect({
      focused: controller.snapshot().splitId,
      rightUrl: controller.splitWindows.state(right)?.url,
      rightActive: controller.snapshot().active,
      rightView: controller.right.current,
      navigate: navigate.mock.calls,
      records: [...records.keys()],
      input: openTerminal.mock.calls[0],
    }).toEqual({
      focused: right,
      rightUrl: "/terminals/t1",
      rightActive: "main",
      rightView: { view: "timeline", target: "c1" },
      navigate: [["/terminals/t1", undefined]],
      records: ["t1"],
      input: [{ projectId: "p1", worktreeId: null, conversationId: "c1", cols: 120, rows: 40 }],
    });
  });

  it("同じターミナルが既に別の分割ウィンドウに開いているときは、新しい分割を作らずその分割ウィンドウへフォーカスを移す", async () => {
    const { controller } = setup();
    await controller.command(":new terminal");
    await Promise.resolve();
    const [first, terminalSplit] = controller.splitWindows.ids();
    expect(controller.splitWindows.ids()).toHaveLength(2);
    controller.focusSplit(first);
    await controller.command(":new terminal");
    await Promise.resolve();
    expect({
      ids: controller.splitWindows.ids(),
      focused: controller.snapshot().splitId,
    }).toEqual({ ids: [first, terminalSplit], focused: terminalSplit });
  });

  it("操作中の分割ウィンドウに同じターミナルが開いているときは、何もしない", async () => {
    const { controller, navigate } = setup();
    await controller.command(":new terminal");
    await Promise.resolve();
    const calls = navigate.mock.calls.length;
    const ids = controller.splitWindows.ids();
    await controller.command(":new terminal");
    await Promise.resolve();
    expect({ ids: controller.splitWindows.ids(), calls: navigate.mock.calls.length }).toEqual({
      ids,
      calls,
    });
  });

  it("ターミナルの画面から :new terminal を実行すると、そのターミナルの作業ディレクトリと送り先で開く", async () => {
    const { controller, openTerminal, records } = setup();
    records.set("t1", terminalRecord("t1", "c1"));
    controller.changeScreen("/terminals/t1");
    await controller.command(":new terminal");
    await Promise.resolve();
    expect(openTerminal.mock.calls[0]).toEqual([
      { projectId: "p1", worktreeId: "w1", conversationId: "c1", cols: 120, rows: 40 },
    ]);
  });

  it("ターミナルを開けないときは画面を分けず、理由を表示する", async () => {
    const { controller } = setup({
      openTerminal: vi.fn(async () => {
        throw new Error("ターミナルの数が上限です");
      }),
    });
    const first = controller.splitWindows.focused;
    await controller.command(":new terminal");
    await Promise.resolve();
    expect({
      ids: controller.splitWindows.ids(),
      notice: controller.snapshot().notice,
      focused: controller.snapshot().splitId,
    }).toEqual({
      ids: [first],
      notice: { message: "ターミナルの数が上限です", kind: "error" },
      focused: first,
    });
  });

  it("応答を待つあいだに分割の構成が変わったときは、新しい分割を作らない", async () => {
    const pending = deferred<TerminalRecord["opened"]>();
    const { controller, records } = setup({ openTerminal: vi.fn(() => pending.promise) });
    const running = controller.command(":new terminal");
    await Promise.resolve();
    await controller.openInNewSplit("horizontal", "/conversations/other", "none");
    pending.resolve(terminalRecord("t1").opened);
    await running;
    await Promise.resolve();
    expect({
      ids: controller.splitWindows.ids(),
      urls: controller.splitWindows.splits().map((split) => split.url),
      records: [...records.keys()],
    }).toEqual({
      ids: ["w1", "w2"],
      urls: ["/conversations/c1", "/conversations/other"],
      records: ["t1"],
    });
  });

  it("プロジェクトの画面から :new terminal を実行すると、選んだ worktree を渡してターミナルを開く", async () => {
    const { controller, openTerminal } = setup({
      locate: vi.fn(async () => ({
        projectId: "p1",
        projectName: "demo",
        source: "project" as const,
        conversationId: null,
        worktreeId: "w1",
      })),
    });
    controller.changeScreen("/projects/p1");
    await controller.command(":new terminal");
    await Promise.resolve();
    expect(openTerminal.mock.calls[0]).toEqual([
      { projectId: "p1", worktreeId: "w1", conversationId: null, cols: 120, rows: 40 },
    ]);
  });

  it("会話もプロジェクトも無い画面から :new terminal を実行すると、プロジェクトも worktree も会話も無いターミナルを開く", async () => {
    const { controller, openTerminal, records } = setup({
      locate: vi.fn(async () => null),
    });
    controller.changeScreen("/");
    await controller.command(":new terminal");
    await Promise.resolve();
    expect({
      input: openTerminal.mock.calls[0],
      record: records.get("t1"),
    }).toEqual({
      input: [{ projectId: null, worktreeId: null, conversationId: null, cols: 120, rows: 40 }],
      record: {
        opened: terminalRecord("t1").opened,
        input: { projectId: null, worktreeId: null, conversationId: null, cols: 120, rows: 40 },
        projectName: null,
      },
    });
  });

  it("応答を待つあいだに同じ :new terminal を重ねて実行しても、開くターミナルと分割は 1 つだけにする", async () => {
    const located = deferred<WorktreeLocation | null>();
    const pending = deferred<TerminalRecord["opened"]>();
    const openTerminal = vi.fn(() => pending.promise);
    const { controller } = setup({ locate: vi.fn(() => located.promise), openTerminal });
    const first = controller.command(":new terminal");
    const second = controller.command(":new terminal");
    located.resolve({
      projectId: "p1",
      projectName: "demo",
      source: "conversation",
      conversationId: "c1",
      worktreeId: "w1",
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(openTerminal.mock.calls).toHaveLength(1);
    pending.resolve(terminalRecord("t1").opened);
    await first;
    await second;
    await Promise.resolve();
    expect({
      calls: openTerminal.mock.calls.length,
      ids: controller.splitWindows.ids(),
    }).toEqual({ calls: 1, ids: ["w1", "w2"] });
  });

  it("locate を待つあいだに分割の構成が変わったときは、ターミナルを開かない", async () => {
    const located = deferred<WorktreeLocation | null>();
    const openTerminal = vi.fn(async () => terminalRecord("t1").opened);
    const { controller } = setup({ locate: vi.fn(() => located.promise), openTerminal });
    const running = controller.command(":new terminal");
    await controller.openInNewSplit("horizontal", "/conversations/other", "none");
    located.resolve({
      projectId: "p1",
      projectName: "demo",
      source: "conversation",
      conversationId: "c1",
      worktreeId: "w1",
    });
    await running;
    await Promise.resolve();
    expect({
      ids: controller.splitWindows.ids(),
      urls: controller.splitWindows.splits().map((split) => split.url),
      calls: openTerminal.mock.calls,
    }).toEqual({
      ids: ["w1", "w2"],
      urls: ["/conversations/c1", "/conversations/other"],
      calls: [],
    });
  });

  it("locate を待つあいだに同じ分割の画面が変わったときは、ターミナルを開かない", async () => {
    const located = deferred<WorktreeLocation | null>();
    const openTerminal = vi.fn(async () => terminalRecord("t1").opened);
    const { controller, records } = setup({
      locate: vi.fn(() => located.promise),
      openTerminal,
    });
    const running = controller.command(":new terminal");
    controller.changeScreen("/conversations/c2");
    located.resolve({
      projectId: "p1",
      projectName: "demo",
      source: "conversation",
      conversationId: "c1",
      worktreeId: "w1",
    });
    await running;
    await Promise.resolve();
    expect({
      ids: controller.splitWindows.ids(),
      urls: controller.splitWindows.splits().map((split) => split.url),
      calls: openTerminal.mock.calls,
      records: [...records.keys()],
    }).toEqual({
      ids: ["w1"],
      urls: ["/conversations/c2"],
      calls: [],
      records: [],
    });
  });

  it("openTerminal を待つあいだに同じ分割の画面が変わったときは、新しい分割を作らない", async () => {
    const located = deferred<WorktreeLocation | null>();
    const pending = deferred<TerminalRecord["opened"]>();
    const openTerminal = vi.fn(() => pending.promise);
    const { controller, records } = setup({ locate: vi.fn(() => located.promise), openTerminal });
    const running = controller.command(":new terminal");
    located.resolve({
      projectId: "p1",
      projectName: "demo",
      source: "conversation",
      conversationId: "c1",
      worktreeId: "w1",
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(openTerminal).toHaveBeenCalledTimes(1);
    controller.changeScreen("/conversations/c2");
    pending.resolve(terminalRecord("t1").opened);
    await running;
    await Promise.resolve();
    expect({
      ids: controller.splitWindows.ids(),
      urls: controller.splitWindows.splits().map((split) => split.url),
      records: [...records.keys()],
    }).toEqual({
      ids: ["w1"],
      urls: ["/conversations/c2"],
      records: ["t1"],
    });
  });
});
