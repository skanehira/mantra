import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { App } from "../App";
import { BufferController } from "../buffer/controller";
import { ItemWindow } from "../items/ItemWindow";
import type { NotificationItem } from "../../shared/inbox/notification";
import { createNotificationCenter } from "../lib/notifications";
import { NotificationCenter, createNotificationArea } from "./NotificationCenter";

afterEach(() => cleanup());

const item = (id: string, minute: number, url: string | null) =>
  ({
    id,
    kind: "decision",
    level: "info",
    title: `会話 ${id} (shop-api)`,
    body: "どちらにしますか",
    url,
    created_at: new Date(2026, 11, 6, 15, minute).toISOString(),
    workspace: { id: "work", name: "仕事" },
  }) satisfies NotificationItem;

function mount(items: NotificationItem[], options: { side?: boolean } = {}) {
  const navigate = vi.fn();
  const reload = vi.fn();
  const switchTo = vi.fn();
  const dismiss = vi.fn(async (_ids: string[]) => {});
  const controller = new BufferController();
  const center = createNotificationCenter({
    workspaceId: "work",
    api: { list: async () => items, dismiss },
    report: (message) => controller.notify(message, "error"),
    schedule: () => () => {},
    now: () => new Date(2026, 11, 6, 16, 0).getTime(),
    id: () => "local",
  });
  for (const payload of items)
    center.receive({ topic: "app", seq: 1, type: "notification", payload });
  act(() => center.collapse());
  const area = createNotificationArea(controller, center, { navigate, reload, switchTo });
  const stop = area.register();
  render(
    <App
      controller={controller}
      main={
        <>
          <ItemWindow side="main" lines={[{ kind: "text", text: "本文" }]} onReady={() => {}} />
          {options.side ? (
            <ItemWindow
              side="side"
              name="横のファイル"
              lines={[{ kind: "text", text: "横のファイルの本文" }]}
              onReady={() => {}}
            />
          ) : null}
        </>
      }
      notifications={<NotificationCenter center={center} area={area} shown="work" />}
    />,
  );
  act(() => controller.focus("main"));
  const press = (...keys: string[]) => {
    for (const key of keys)
      act(() => {
        fireEvent.keyDown(document.activeElement!, { key });
      });
  };
  const cards = () =>
    within(screen.getByRole("listbox", { name: "通知の一覧" }))
      .queryAllByRole("option")
      .map(
        (card) => `${card.getAttribute("aria-label")}${card.ariaSelected === "true" ? " *" : ""}`,
      );
  return { controller, center, navigate, switchTo, dismiss, press, cards, stop };
}

it("（US-024）Space u で通知の領域に移り、j / k で選んで dd で消し、Enter で開き、Esc で元のウィンドウへ戻るまでをキーボードだけで行える", async () => {
  const f = mount([
    item("a", 1, "/conversations/a"),
    item("b", 2, "/issues/b"),
    item("c", 3, null),
  ]);
  const main = document.activeElement;

  f.press(" ", "u");
  const opened = {
    focused: document.activeElement === screen.getByRole("listbox", { name: "通知の一覧" }),
    cards: f.cards(),
    mode: f.controller.snapshot().mode,
  };
  f.press("j");
  const moved = f.cards();
  f.press("k", "k");
  const header = screen.getByRole("button", { name: "表示を減らす" }).getAttribute("aria-current");
  f.press("j", "d", "d");
  const dismissed = f.cards();
  f.press("Escape");
  const closed = {
    area: screen.queryByRole("region", { name: "通知" }),
    back: document.activeElement === main,
  };
  f.press(" ", "u", "j");
  await act(async () => {
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
  });

  expect({
    opened,
    moved,
    header,
    dismissed,
    closed,
    sent: f.dismiss.mock.calls,
    navigated: f.navigate.mock.calls,
    after: {
      area: screen.queryByRole("region", { name: "通知" }),
      active: f.controller.snapshot().active,
    },
  }).toEqual({
    opened: {
      focused: true,
      cards: [
        "判断待ち: 会話 c (shop-api) *",
        "判断待ち: 会話 b (shop-api)",
        "判断待ち: 会話 a (shop-api)",
      ],
      mode: "NORMAL",
    },
    moved: [
      "判断待ち: 会話 c (shop-api)",
      "判断待ち: 会話 b (shop-api) *",
      "判断待ち: 会話 a (shop-api)",
    ],
    header: "true",
    dismissed: ["判断待ち: 会話 b (shop-api) *", "判断待ち: 会話 a (shop-api)"],
    closed: { area: null, back: true },
    sent: [[["c"]], [["a"]]],
    navigated: [["/conversations/a"]],
    after: { area: null, active: "main" },
  });
});

it("0 件で Space u を押すと「通知はありません」の一覧を開き、「すべて消す」を出さない", () => {
  const f = mount([]);
  f.press(" ", "u");
  const list = screen.getByRole("listbox", { name: "通知の一覧" });
  expect({
    text: list.textContent,
    current: screen.getByRole("button", { name: "表示を減らす" }).getAttribute("aria-current"),
  }).toEqual({ text: "通知表示を減らす通知はありません", current: "true" });
});

it("バナーのカードを押すと、開き先の無い通知はフォーカスを変えずに消える", () => {
  const f = mount([]);
  act(() =>
    f.center.receive({
      topic: "app",
      seq: 1,
      type: "notification",
      payload: item("x", 1, null),
    }),
  );
  const banner = screen.getByRole("region", { name: "新しい通知" });
  const focused = document.activeElement;
  fireEvent.mouseDown(within(banner).getByRole("option"));
  fireEvent.click(within(banner).getByRole("option"));
  expect({
    banner: screen.queryByRole("region", { name: "新しい通知" }),
    focusKept: document.activeElement === focused,
    sent: f.dismiss.mock.calls,
    navigated: f.navigate.mock.calls,
  }).toEqual({ banner: null, focusKept: true, sent: [[["x"]]], navigated: [] });
});

it("（US-034）表示中のワークスペースの会話の通知は名前を付けずにバナーに出し、表示中でないワークスペースの通知はその名前を付けて出す", () => {
  const f = mount([]);
  const banner = (payload: NotificationItem) => {
    act(() => f.center.receive({ topic: "app", seq: 1, type: "notification", payload }));
    const card = within(screen.getByRole("region", { name: "新しい通知" })).getByRole("option");
    return [card.getAttribute("aria-label"), card.textContent];
  };
  expect([
    banner(item("a", 1, "/conversations/a")),
    banner({
      ...item("b", 2, "/conversations/b"),
      title: "README の見直し (notes-cli)",
      workspace: { id: "private", name: "個人開発の読書会メモ" },
    }),
  ]).toEqual([
    ["判断待ち: 会話 a (shop-api)", "?会話 a (shop-api)15:01どちらにしますか"],
    [
      "判断待ち: README の見直し (notes-cli) (個人開発の読書会メモ)",
      "?README の見直し (notes-cli)個人開発の読書会メモ15:02どちらにしますか",
    ],
  ]);
});

it("会話の横のファイルから Space u で通知の領域を開いて Esc で閉じると、横のファイルへフォーカスが戻る", () => {
  const f = mount([item("a", 1, "/conversations/a")], { side: true });
  const side = screen.getByRole("listbox", { name: "横のファイル" });
  act(() => f.controller.focus("side"));
  const before = {
    active: f.controller.snapshot().active,
    focused: document.activeElement === side,
  };
  f.press(" ", "u");
  const opened = f.controller.snapshot().active;
  f.press("Escape");
  expect({
    before,
    opened,
    closed: {
      active: f.controller.snapshot().active,
      focused: document.activeElement === side,
      memory: f.controller.positions.screen("/")?.active,
    },
  }).toEqual({
    before: { active: "side", focused: true },
    opened: "notifications",
    closed: { active: "side", focused: true, memory: "side" },
  });
});

it("読み込み中でまだ出ていない横のファイルから通知の領域を開いて Esc で閉じると、操作中のウィンドウが横のファイルに戻る", () => {
  const f = mount([item("a", 1, "/conversations/a")]);
  act(() => f.controller.activate("side"));
  const before = f.controller.snapshot().active;
  f.press(" ", "u");
  const opened = f.controller.snapshot().active;
  f.press("Escape");
  expect({
    before,
    opened,
    closed: {
      active: f.controller.snapshot().active,
      memory: f.controller.positions.screen("/")?.active,
    },
  }).toEqual({
    before: "side",
    opened: "notifications",
    closed: { active: "side", memory: "side" },
  });
});

it("（US-034）表示中でないワークスペースの通知を一覧で選ぶと、画面を移らずにそのワークスペースへの切り替えを頼み、通知はまだ消さない", async () => {
  const f = mount([
    item("a", 1, "/conversations/a"),
    { ...item("b", 2, "/conversations/b"), workspace: { id: "private", name: "個人開発" } },
  ]);
  f.press(" ", "u");
  await act(async () => {
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
  });
  expect({
    switched: f.switchTo.mock.calls,
    navigated: f.navigate.mock.calls,
    sent: f.dismiss.mock.calls,
    area: screen.queryByRole("region", { name: "通知" }),
  }).toEqual({
    switched: [[{ workspaceId: "private", url: "/conversations/b", id: "b" }]],
    navigated: [],
    sent: [],
    area: null,
  });
});
