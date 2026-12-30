import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { App } from "../../App";
import { Buffer } from "../../buffer/Buffer";
import { BufferController } from "../../buffer/controller";
import { Layout } from "../../buffer/Layout";
import { ConversationApiError } from "../../lib/conversation/api";
import type { Conversation, ConversationApi, Project } from "../../lib/conversation/types";
import type { StartProject } from "../../lib/conversation/start-modal";
import { registerConversationStart } from "./ConversationStart";
import { registerWindowCommands } from "../../buffer/window-commands";
import { layoutRects } from "../../buffer/window-layout";

const disposals: (() => void)[] = [];
afterEach(() => {
  cleanup();
  disposals.splice(0).forEach((dispose) => dispose());
});

const project = (id: string, name: string): Project => ({
  id,
  name,
  conversations: [],
});
const registered = [
  project("p1", "booking-web"),
  project("p2", "shop-api"),
  project("p3", "myshop"),
];
const started = (worktree: boolean) => ({
  conversation: {
    id: "c2",
    worktree: worktree ? { id: "w1", name: "chat-20261206-1530", branch: "b" } : null,
  } as Conversation,
});

function open({
  initial = null,
  projects = async () => registered,
  start = async (_: string, worktree: boolean) => started(worktree),
}: {
  initial?: StartProject | null;
  projects?: ConversationApi["projects"];
  start?: ConversationApi["start"];
} = {}) {
  const navigate = vi.fn();
  const controller = new BufferController({ navigate });
  const api = { projects: vi.fn(projects), start: vi.fn(start) };
  disposals.push(registerConversationStart(controller, api, () => initial));
  render(
    <Layout
      controller={controller}
      main={<Buffer side="main" lines={[{ kind: "text", text: "会話" }]} onReady={() => {}} />}
    />,
  );
  const main = document.querySelector<HTMLElement>(".cm-content")!;
  act(() => {
    main.focus();
    fireEvent.keyDown(main, { key: " " });
    fireEvent.keyDown(main, { key: "n" });
  });
  return { controller, api, navigate, main };
}
const dialog = () => screen.getByRole("dialog", { name: "会話を始める" });
const field = () => within(dialog()).getByRole("combobox", { name: "プロジェクト" });
const press = (key: string, init: KeyboardEventInit = {}) =>
  act(async () => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init });
  });
const type = (text: string) =>
  act(async () => {
    fireEvent.change(field(), { target: { value: text } });
  });
const candidates = () =>
  within(dialog())
    .queryAllByRole("option")
    .map((option) => option.textContent);
const button = (name: string) => within(dialog()).getByRole("button", { name });
const onWorktree = "worktree を作って始める: 新しい worktree を作り、その中で会話を始める";
const mode = () => document.querySelector('[role="status"] > span')?.textContent;

it.each([
  {
    keys: ["Enter"],
    body: true,
    notice: "GitHub から取得できなかったので、手元の既定ブランチから worktree を作りました",
  },
  { keys: ["l", "Enter"], body: false, notice: null },
])(
  "画面のプロジェクトが欄に入って「worktree を作って始める」が選ばれ、$keys で始めると会話へ移り、応答の注意の文だけをメッセージに出す",
  async ({ keys, body, notice }) => {
    const { controller, api, navigate } = open({
      initial: { id: "p2", name: "shop-api" },
      projects: () => new Promise(() => {}),
      start: async (_, worktree) => ({ ...started(worktree), notice }),
    });
    expect(field()).toHaveValue("shop-api");
    expect(button("worktree を作って始める")).toHaveAccessibleDescription(onWorktree);
    expect(mode()).toBe("NORMAL");

    for (const key of keys) await press(key);

    expect(api.start.mock.calls).toEqual([["p2", body]]);
    expect(navigate).toHaveBeenCalledWith("/conversations/c2");
    expect(screen.queryByRole("dialog", { name: "会話を始める" })).toBeNull();
    expect(controller.snapshot().notice).toEqual(notice && { message: notice, kind: "info" });
  },
);

it("欄に打つと名前にその文字を含むプロジェクトだけが候補に並び、Enter で入れて「worktree を作って始める」で始める", async () => {
  const { api } = open();
  await act(async () => {});
  expect(field()).toHaveFocus();
  expect(mode()).toBe("INSERT");

  await type("shop");
  expect(candidates()).toEqual(["shop-api", "myshop"]);
  await press("n", { ctrlKey: true });
  await press("Enter");

  expect(field()).toHaveValue("myshop");
  expect(button("worktree を作って始める")).toHaveAccessibleDescription(onWorktree);
  await press("Enter");
  expect(api.start.mock.calls).toEqual([["p3", true]]);
});

it.each([
  { name: "候補を選ばずに名前の一部のまま", initial: null, text: "sh" },
  { name: "初めの値を書き換えて", initial: { id: "p2", name: "shop-api" }, text: "shop-apix" },
])("$name ボタンを押しても始めず、欄へ戻って案内を出す", async ({ initial, text }) => {
  const { api } = open({ initial });
  await act(async () => {});
  if (initial) await press("i");
  await type(text);

  await act(async () => {
    fireEvent.click(button("worktree を作って始める"));
  });

  expect(api.start).not.toHaveBeenCalled();
  expect(field()).toHaveFocus();
  expect(within(dialog()).getByText("候補からプロジェクトを選んでください")).toBeVisible();
});

it("worktree を作れないと、会話は始めずにモーダルを開いたまま理由をお知らせに出す", async () => {
  const { controller, navigate } = open({
    initial: { id: "p2", name: "shop-api" },
    start: async () => {
      throw new ConversationApiError(500, "worktree_failed", "fatal: invalid reference: main");
    },
  });

  await press("Enter");

  expect(navigate).not.toHaveBeenCalled();
  expect(dialog()).toBeVisible();
  expect(controller.snapshot().notice).toEqual({
    message: "fatal: invalid reference: main",
    kind: "error",
  });
  expect(button("worktree を作って始める")).toHaveAccessibleDescription(onWorktree);
  await press("l");
  expect(button("始める")).toHaveAccessibleDescription(
    "始める: プロジェクトのディレクトリで会話を始める",
  );
});

it("始められなかったあとにもう一度押して始めると、エラーのメッセージは消えて会話へ移る", async () => {
  let fail = true;
  const { controller, navigate } = open({
    initial: { id: "p2", name: "shop-api" },
    start: async (_, worktree) => {
      if (fail) throw new ConversationApiError(500, "worktree_failed", "fatal: invalid reference");
      return started(worktree);
    },
  });
  await press("Enter");
  expect(controller.snapshot().notice?.kind).toBe("error");

  fail = false;
  await press("Enter");

  expect(navigate).toHaveBeenCalledWith("/conversations/c2");
  expect(controller.snapshot().notice).toBeNull();
});

it("欄から押したボタンへカーソルが移り、始められなかったときもそのボタンに残る", async () => {
  open({
    start: async () => {
      throw new ConversationApiError(500, "worktree_failed", "fatal: invalid reference: main");
    },
  });
  await act(async () => {});
  await type("shop-api");

  await act(async () => {
    fireEvent.click(button("始める"));
  });

  expect(button("始める")).toHaveAccessibleDescription(
    "始める: プロジェクトのディレクトリで会話を始める",
  );
  expect(dialog()).toHaveFocus();
});

it.each([
  { label: "Esc", key: "Escape", init: {} },
  { label: "Ctrl+[", key: "[", init: { ctrlKey: true } },
  { label: "q", key: "q", init: {} },
])("始められずにモーダルを $label で閉じても、エラーのメッセージは残る", async ({ key, init }) => {
  const controller = new BufferController();
  disposals.push(
    registerConversationStart(
      controller,
      {
        projects: async () => registered,
        start: async () => {
          throw new ConversationApiError(500, "worktree_failed", "fatal: invalid reference: main");
        },
      },
      () => ({ id: "p2", name: "shop-api" }),
    ),
  );
  render(
    <App
      controller={controller}
      main={<Buffer side="main" lines={[{ kind: "text", text: "会話" }]} onReady={() => {}} />}
    />,
  );
  await act(async () => controller.run("conversation.new"));
  await press("Enter");

  await press(key, init);

  expect(screen.queryByRole("dialog", { name: "会話を始める" })).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe("! fatal: invalid reference: main");
});

it("始める応答を待つあいだは、Enter をもう一度押しても 2 つ目の会話を作らない", async () => {
  let finish = () => {};
  const { api } = open({
    initial: { id: "p2", name: "shop-api" },
    start: (_, worktree) =>
      new Promise((resolve) => {
        finish = () => resolve(started(worktree));
      }),
  });

  await press("Enter");
  expect(within(dialog()).getByRole("status", { name: "操作中" })).toBeVisible();
  await press("Enter");
  await act(async () => finish());

  expect(api.start).toHaveBeenCalledTimes(1);
});

it("始める応答を待つあいだは、ボタンをもう一度クリックしても 2 つ目の会話を作らない", async () => {
  let finish = () => {};
  const { api } = open({
    initial: { id: "p2", name: "shop-api" },
    start: (_, worktree) =>
      new Promise((resolve) => {
        finish = () => resolve(started(worktree));
      }),
  });

  await act(async () => {
    fireEvent.click(button("worktree を作って始める"));
    fireEvent.click(button("worktree を作って始める"));
  });
  await act(async () => finish());

  expect(api.start.mock.calls).toEqual([["p2", true]]);
});

it.each([
  { notice: null, messages: ["worktree chat-20261206-1530 を作り始め、その中で会話を始めました"] },
  {
    notice: "GitHub から取得できなかったので、手元の既定ブランチから worktree を作りました",
    messages: [
      "worktree chat-20261206-1530 を作り始め、その中で会話を始めました",
      "GitHub から取得できなかったので、手元の既定ブランチから worktree を作りました",
    ],
  },
])(
  "始める応答を待つあいだに画面を移ると、始めた会話へは移らずに、始めた知らせと応答の注意 $notice をメッセージに出す",
  async ({ notice, messages }) => {
    let finish = () => {};
    const { controller, navigate } = open({
      initial: { id: "p2", name: "shop-api" },
      start: (_, worktree) =>
        new Promise((resolve) => {
          finish = () => resolve({ ...started(worktree), notice });
        }),
    });
    await press("Enter");
    const notify = vi.spyOn(controller, "notify");

    await act(async () => controller.navigate("/projects/p1"));
    await act(async () => finish());

    expect(navigate.mock.calls).toEqual([["/projects/p1"]]);
    expect(notify.mock.calls).toEqual(messages.map((message) => [message]));
  },
);

it.each([
  {
    name: "読み込めない",
    projects: async () => Promise.reject(new Error("x")),
    text: "",
    note: "プロジェクトを取得できませんでした",
  },
  {
    name: "0 件",
    projects: async () => [],
    text: "",
    note: "プロジェクトがありません。:set からプロジェクトを登録します。",
  },
  {
    name: "一致しない",
    projects: async () => registered,
    text: "zzz",
    note: "一致するプロジェクトはありません",
  },
])("プロジェクトが$name ときは候補の場所に案内を出す", async ({ projects, text, note }) => {
  open({ projects });
  await act(async () => {});
  await type(text);

  expect(
    within(within(dialog()).getByRole("listbox")).getByText(note, { exact: true }),
  ).toBeVisible();
});

it("かな漢字変換を確定する Enter では候補を入れない", async () => {
  open();
  await act(async () => {});
  await type("shop");

  await press("Enter", { isComposing: true });

  expect(field()).toHaveValue("shop");
  expect(field()).toHaveFocus();
});

it("Ctrl+n と Ctrl+p は端の候補で反対の端へ移る", async () => {
  open();
  await act(async () => {});
  const selected = () =>
    within(dialog())
      .getAllByRole("option")
      .find((option) => option.getAttribute("aria-selected") === "true")?.textContent;

  await press("p", { ctrlKey: true });
  expect(selected()).toBe("myshop");
  await press("n", { ctrlKey: true });
  expect(selected()).toBe("booking-web");
});

it("ボタンで表に無い Ctrl+Enter を押しても始めず、続けて Enter を押すと始める", async () => {
  const { api } = open({
    initial: { id: "p2", name: "shop-api" },
    projects: () => new Promise(() => {}),
  });

  await press("Enter", { ctrlKey: true });

  expect(api.start).not.toHaveBeenCalled();
  expect(button("worktree を作って始める")).toHaveAccessibleDescription(onWorktree);
  await press("Enter");
  expect(api.start.mock.calls).toEqual([["p2", true]]);
});

it("欄で表に無い Shift+Enter を押しても候補を入れず、続けて Enter を押すと入れる", async () => {
  open();
  await act(async () => {});
  await type("shop");

  await press("Enter", { shiftKey: true });

  expect(field()).toHaveValue("shop");
  expect(field()).toHaveFocus();
  await press("Enter");
  expect(field()).toHaveValue("shop-api");
});

it("Esc で閉じると、開く前のウィンドウへ戻る", async () => {
  const { main } = open({ initial: { id: "p2", name: "shop-api" } });
  expect(dialog()).toHaveFocus();

  await press("Escape");

  expect(screen.queryByRole("dialog", { name: "会話を始める" })).toBeNull();
  expect(main).toHaveFocus();
});

function mountSplitCommand({
  initial = { id: "p2", name: "shop-api" },
  projects = async () => registered,
  start = async (_: string, worktree: boolean) => started(worktree),
  before,
}: {
  initial?: StartProject | null;
  projects?: ConversationApi["projects"];
  start?: ConversationApi["start"];
  before?: (controller: BufferController) => void;
} = {}) {
  const navigate = vi.fn();
  const controller = new BufferController({ navigate });
  before?.(controller);
  const api = { projects: vi.fn(projects), start: vi.fn(start) };
  disposals.push(
    registerWindowCommands(controller, {
      conversationApi: api,
      currentProject: () => initial,
      locate: async () => null,
      openTerminal: async () => {
        throw new Error("使わない");
      },
      terminalRecord: () => undefined,
      rememberTerminal: () => {},
    }),
  );
  render(
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) => (
        <Buffer
          side="main"
          viewName="conversation"
          lines={[{ kind: "text", text: `画面 ${id}` }]}
          onReady={() => {}}
        />
      )}
    />,
  );
  return { controller, api, navigate };
}

it.each([
  { command: "new" as const, direction: "vertical" as const },
  { command: "vnew" as const, direction: "horizontal" as const },
])(
  "会話の画面で :$command を実行するとモーダルが開き、プロジェクトを選んで始めると元の会話を残して新しい会話の分割ウィンドウが開く",
  async ({ command, direction }) => {
    const { controller, api, navigate } = mountSplitCommand();
    const first = controller.splitWindows.focused;
    await act(async () => {
      await controller.command(`:${command}`);
    });
    expect(dialog()).toBeVisible();
    expect(field()).toHaveValue("shop-api");
    await press("Enter");
    const ids = controller.splitWindows.ids();
    expect(ids).toHaveLength(2);
    const created = direction === "vertical" ? ids[1] : ids[0];
    const rects = layoutRects(controller.snapshot().layout);
    const [before, after] = [rects.get(first)!, rects.get(created)!];
    expect({
      api: api.start.mock.calls,
      navigate: navigate.mock.calls,
      focused: controller.snapshot().splitId,
      urls: controller.splitWindows.splits().map((split) => split.url),
      active: controller.snapshot().active,
      relation:
        direction === "vertical"
          ? { below: after.top === before.bottom, right: after.left === before.left }
          : { left: after.right === before.left, top: after.top === before.top },
      modal: screen.queryByRole("dialog", { name: "会話を始める" }),
    }).toEqual({
      api: [["p2", true]],
      navigate: [["/conversations/c2", undefined]],
      focused: created,
      urls: direction === "vertical" ? ["/", "/conversations/c2"] : ["/conversations/c2", "/"],
      active: "main",
      relation: direction === "vertical" ? { below: true, right: true } : { left: true, top: true },
      modal: null,
    });
  },
);

it(":new のモーダルを閉じたときは画面を分けず、元の画面のままにする", async () => {
  const { controller } = mountSplitCommand();
  await act(async () => {
    await controller.command(":new");
  });
  expect(dialog()).toBeVisible();
  await press("Escape");
  expect({
    ids: controller.splitWindows.ids(),
    urls: controller.splitWindows.splits().map((split) => split.url),
    modal: screen.queryByRole("dialog", { name: "会話を始める" }),
  }).toEqual({
    ids: ["w1"],
    urls: ["/"],
    modal: null,
  });
});

it(":new のモーダルで会話を始められなかったときは画面を分けず、モーダルを開いたまま理由を出す", async () => {
  const { controller } = mountSplitCommand({
    start: async () => {
      throw new ConversationApiError(500, "worktree_failed", "fatal: invalid reference: main");
    },
  });
  await act(async () => {
    await controller.command(":new");
  });
  expect(dialog()).toBeVisible();
  await press("Enter");
  expect({
    ids: controller.splitWindows.ids(),
    modal: dialog(),
    notice: controller.snapshot().notice,
  }).toEqual({
    ids: ["w1"],
    modal: dialog(),
    notice: { message: "fatal: invalid reference: main", kind: "error" },
  });
});

it.each([
  { command: "new" as const, direction: "vertical" as const },
  { command: "vnew" as const, direction: "horizontal" as const },
])(
  ":$command で新しい分割ウィンドウに会話を開くと、右のウィンドウのタイムラインと会話に結び付いた表示は新しい会話のものに切り替わる",
  async ({ command }) => {
    const { controller } = mountSplitCommand({
      before: (target) => {
        target.openRight({ view: "subagents", target: "c1", parent: "c1" });
        target.openRight({ view: "timeline", target: "c1" });
      },
    });
    await act(async () => {
      await controller.command(`:${command}`);
    });
    await press("Enter");
    expect({
      right: controller.right.current,
      stack: controller.right.state().stack,
      memory: controller.positions.screen("/conversations/c2"),
      stored: controller.positions.right(),
    }).toEqual({
      right: { view: "timeline", target: "c2" },
      stack: [{ view: "subagents", target: "c2", parent: "c2" }],
      memory: { active: "main" },
      stored: {
        current: { view: "timeline", target: "c2" },
        stack: [{ view: "subagents", target: "c2", parent: "c2" }],
      },
    });
  },
);
