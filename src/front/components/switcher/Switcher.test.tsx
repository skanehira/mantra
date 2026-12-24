import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { SwitcherResponse } from "../../../shared/inbox/schema";
import { Buffer } from "../../buffer/Buffer";
import { BufferController } from "../../buffer/controller";
import { Layout } from "../../buffer/Layout";
import { createRecentLog } from "../../lib/switcher/recent";
import { registerSwitcher, type SwitcherDeps } from "./Switcher";

const stops: (() => void)[] = [];
afterEach(() => {
  cleanup();
  stops.splice(0).forEach((stop) => stop());
});

const now = 10 * 60 * 60 * 1000;
const minutes = (count: number) => now - count * 60 * 1000;
const none = { decision: 0, instruction: 0, working: 0 };
const response: SwitcherResponse = {
  workspaces: [
    {
      id: "w",
      name: "仕事",
      projectIds: ["p"],
      counts: { decision: 2, instruction: 0, working: 1 },
    },
    { id: "w2", name: "個人開発", projectIds: ["q"], counts: { ...none, instruction: 1 } },
  ],
  projects: [
    {
      id: "p",
      name: "shop-api",
      workspaceId: "w",
      colorIndex: 0,
      counts: { decision: 2, instruction: 0, working: 1 },
      conversationCount: 1,
    },
    {
      id: "q",
      name: "notes-cli",
      workspaceId: "w2",
      colorIndex: 1,
      counts: { ...none, instruction: 1 },
      conversationCount: 1,
    },
  ],
  conversations: [
    {
      id: "c",
      projectId: "p",
      title: "予約 API の壁打ち",
      sign: "decision",
      unread: true,
      status: "質問 2 件: 期限切れの戻し方",
      lastActivityAt: minutes(5),
      worktreeName: null,
      agent: "claude",
    },
    {
      id: "readme",
      projectId: "q",
      title: "README の見直し",
      sign: "instruction",
      unread: true,
      status: "構成の案を 3 つ出しました",
      lastActivityAt: minutes(8),
      worktreeName: "docs-rewrite",
      agent: "codex",
    },
  ],
};

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

async function openSwitcher(
  load: SwitcherDeps["api"]["load"],
  shown: SwitcherDeps["shown"] = () => ({
    workspaceId: "w",
    workspaceName: "仕事",
    focusedSplitId: "w1",
    current: [{ key: "conversation:c", splitId: "w1" }],
  }),
) {
  const controller = new BufferController({ navigate: vi.fn() });
  const open = vi.fn();
  const unsubscribe = vi.fn();
  const stop = registerSwitcher(controller, {
    api: { load },
    cache: { response: null, readAt: 0 },
    recent: createRecentLog(memoryStorage(), () => 0),
    now: () => now,
    shown,
    open,
    subscribeUpdates: () => unsubscribe,
    watchResize: () => unsubscribe,
  });
  stops.push(stop);
  render(
    <Layout
      controller={controller}
      main={<Buffer side="main" lines={[{ kind: "text", text: "元の画面" }]} onReady={() => {}} />}
    />,
  );
  await act(async () => controller.run("switcher.open"));
  const dialog = screen.getByRole("dialog", { name: "切り替える" });
  return { dialog, search: within(dialog).getByRole("combobox"), open, stop, unsubscribe };
}

it("（US-090）候補の行に種類、状態の記号、題名、未読の印、状態と経過、所属が出る。表示中でないワークスペースの候補には ↗ が付き、選んでいる行の下にだけ補足が出る", async () => {
  const { dialog, search } = await openSwitcher(async () => response);
  await within(dialog).findAllByRole("option");
  await act(async () => fireEvent.keyDown(search, { key: "ArrowDown" }));
  const rows = within(dialog)
    .getAllByRole("option")
    .map((row) => [
      within(row).getByRole("img").getAttribute("aria-label"),
      row.textContent,
      within(row).queryByLabelText("未読") !== null,
    ]);
  expect(rows).toEqual([
    ["会話", "›README の見直し指示待ち · 8分前個人開発 / notes-cli↗", true],
    ["プロジェクト", "shop-api?2✻1仕事会話 1 件", false],
    ["プロジェクト", "notes-cli›1個人開発↗", false],
    ["ワークスペース", "個人開発›1", false],
    ["ワークスペース", "すべてのワークスペース?2›1✻1", false],
    ["会話", "?予約 API の壁打ち表示中判断待ち · 5分前shop-api", true],
    ["ワークスペース", "仕事表示中?2✻1", false],
  ]);
});

it("（US-090）`Tab` か `Ctrl+i` を押すと種類が「すべて」「ワークスペース」「プロジェクト」「会話」の順に進み、`Shift+Tab` か `Shift+Ctrl+i` で戻る。種類を変えても検索語は残る", async () => {
  const { dialog, search } = await openSwitcher(async () => response);
  await within(dialog).findAllByRole("option");
  fireEvent.change(search, { target: { value: "a" } });
  const seen: [string | null, string][] = [];
  for (const key of [
    { key: "Tab" },
    { key: "i", ctrlKey: true },
    { key: "Tab" },
    { key: "Tab" },
    { key: "Tab" },
    { key: "Tab", shiftKey: true },
    { key: "I", ctrlKey: true, shiftKey: true },
  ]) {
    await act(async () => fireEvent.keyDown(search, key));
    seen.push([
      within(dialog).getByRole("tab", { selected: true }).textContent,
      (search as HTMLInputElement).value,
    ]);
  }
  expect(seen).toEqual([
    ["ワークスペース", "a"],
    ["プロジェクト", "a"],
    ["会話", "a"],
    ["すべて", "a"],
    ["ワークスペース", "a"],
    ["すべて", "a"],
    ["会話", "a"],
  ]);
});

it("かな漢字の変換中に押した Enter と Esc は変換に渡し、窓を閉じず候補も開かない", async () => {
  const { dialog, search, open } = await openSwitcher(async () => response);
  await within(dialog).findAllByRole("option");
  fireEvent.change(search, { target: { value: "予約" } });
  await act(async () => fireEvent.keyDown(search, { key: "Enter", isComposing: true }));
  await act(async () => fireEvent.keyDown(search, { key: "Escape", isComposing: true }));
  expect([screen.getByRole("dialog", { name: "切り替える" }), open.mock.calls]).toEqual([
    dialog,
    [],
  ]);
});

it("（US-090）候補を読めないと「候補を取得できませんでした」と「再試行」が出て、再試行で候補が出る", async () => {
  const load = vi
    .fn<SwitcherDeps["api"]["load"]>()
    .mockRejectedValueOnce(new Error("つながらない"))
    .mockResolvedValue(response);
  const { dialog } = await openSwitcher(load);
  expect((await within(dialog).findByRole("alert")).textContent).toBe("候補を取得できませんでした");
  await act(async () => within(dialog).getByRole("button", { name: "再試行" }).click());
  expect(within(dialog).getAllByRole("option")).toHaveLength(7);
});

it("表示先を作り直して窓の登録を外すと、開いている窓の更新と大きさの購読を外す", async () => {
  const { dialog, stop, unsubscribe } = await openSwitcher(async () => response);
  await within(dialog).findAllByRole("option");
  act(() => stop());
  expect(unsubscribe).toHaveBeenCalledTimes(2);
});

it("下端の案内に Ctrl+v 左右分割と Ctrl+x 上下分割を 1 行に並べる", async () => {
  const { dialog } = await openSwitcher(async () => response);
  await within(dialog).findAllByRole("option");
  const footer = dialog.querySelector("footer")!;
  expect({
    items: [...footer.querySelectorAll("span")].map((item) => item.textContent),
    wrap: footer.className.includes("flex-wrap"),
    nowrap: footer.className.includes("whitespace-nowrap"),
  }).toEqual({
    items: [
      "↑↓ Ctrl+n/p 選ぶ",
      "Tab・Ctrl+i 種類を切り替える",
      "Enter 開く",
      "Ctrl+v 左右分割",
      "Ctrl+x 上下分割",
      "↗ 別のワークスペース",
      "Esc 閉じる",
    ],
    wrap: false,
    nowrap: true,
  });
});

it("会話の候補を Ctrl+v / Ctrl+x で開くと、表示先と同じワークスペースは分割、別のワークスペースは表示先の切り替えと分割の計画を返し、窓を閉じる", async () => {
  const shown: SwitcherDeps["shown"] = () => ({
    workspaceId: "w",
    workspaceName: "仕事",
    focusedSplitId: "w1",
    current: [],
  });
  for (const [query, key, expected] of [
    [
      "予約 API",
      { key: "v", ctrlKey: true },
      { kind: "split", direction: "horizontal", url: "/conversations/c" },
    ],
    [
      "README",
      { key: "x", ctrlKey: true },
      {
        kind: "switch-split",
        direction: "vertical",
        workspaceId: "w2",
        url: "/conversations/readme",
      },
    ],
  ] as const) {
    const { dialog, search, open } = await openSwitcher(async () => response, shown);
    await within(dialog).findAllByRole("option");
    fireEvent.change(search, { target: { value: query } });
    await act(async () => fireEvent.keyDown(search, key));
    expect({
      dialog: screen.queryByRole("dialog", { name: "切り替える" }),
      plans: open.mock.calls.map(([plan]) => plan),
    }).toEqual({ dialog: null, plans: [expected] });
    cleanup();
  }
});

it("会話の候補を選んで Ctrl+s を押しても分割の計画を返さず、窓を閉じない", async () => {
  const { dialog, search, open } = await openSwitcher(async () => response);
  await within(dialog).findAllByRole("option");
  fireEvent.change(search, { target: { value: "予約 API" } });
  await act(async () => fireEvent.keyDown(search, { key: "s", ctrlKey: true }));
  expect({
    dialog: screen.getByRole("dialog", { name: "切り替える" }),
    open: open.mock.calls,
  }).toEqual({ dialog, open: [] });
});

it("会話以外の候補で Ctrl+v / Ctrl+x を押しても窓を閉じず、検索語も変えない", async () => {
  const { dialog, search, open } = await openSwitcher(async () => response);
  await within(dialog).findAllByRole("option");
  fireEvent.change(search, { target: { value: "shop-api" } });
  for (const key of [
    { key: "v", ctrlKey: true },
    { key: "x", ctrlKey: true },
  ])
    await act(async () => fireEvent.keyDown(search, key));
  expect({
    dialog: screen.getByRole("dialog", { name: "切り替える" }),
    query: (search as HTMLInputElement).value,
    open: open.mock.calls,
  }).toEqual({ dialog, query: "shop-api", open: [] });
});

it("候補を読み込めなかったときに Ctrl+v / Ctrl+x を押しても何もしない", async () => {
  const { dialog, search, open } = await openSwitcher(async () => {
    throw new Error("つながらない");
  });
  expect((await within(dialog).findByRole("alert")).textContent).toBe("候補を取得できませんでした");
  await act(async () => fireEvent.keyDown(search, { key: "v", ctrlKey: true }));
  await act(async () => fireEvent.keyDown(search, { key: "x", ctrlKey: true }));
  expect([screen.getByRole("dialog", { name: "切り替える" }), open.mock.calls]).toEqual([
    dialog,
    [],
  ]);
});

it("会話の候補を Ctrl+v で押し続けたときは最初の 1 回だけを受け付け、別の分割ウィンドウにある会話はその分割へフォーカスを移す", async () => {
  const shown: SwitcherDeps["shown"] = () => ({
    workspaceId: "w",
    workspaceName: "仕事",
    focusedSplitId: "w1",
    current: [{ key: "conversation:c", splitId: "w2" }],
  });
  const { dialog, search, open } = await openSwitcher(async () => response, shown);
  await within(dialog).findAllByRole("option");
  fireEvent.change(search, { target: { value: "予約 API" } });
  await act(async () => fireEvent.keyDown(search, { key: "v", ctrlKey: true, repeat: true }));
  expect([screen.getByRole("dialog", { name: "切り替える" }), open.mock.calls]).toEqual([
    dialog,
    [],
  ]);
  await act(async () => fireEvent.keyDown(search, { key: "v", ctrlKey: true }));
  expect({
    dialog: screen.queryByRole("dialog", { name: "切り替える" }),
    plans: open.mock.calls.map(([plan]) => plan),
  }).toEqual({ dialog: null, plans: [{ kind: "focus", splitId: "w2" }] });
});

it("操作中の分割ウィンドウにある会話を Ctrl+v で選ぶと、窓を閉じるだけで開く操作はしない", async () => {
  const { dialog, search, open } = await openSwitcher(async () => response);
  await within(dialog).findAllByRole("option");
  fireEvent.change(search, { target: { value: "予約 API" } });
  await act(async () => fireEvent.keyDown(search, { key: "v", ctrlKey: true }));
  expect({
    dialog: screen.queryByRole("dialog", { name: "切り替える" }),
    plans: open.mock.calls.map(([plan]) => plan),
  }).toEqual({ dialog: null, plans: [{ kind: "stay" }] });
});

it("（US-090）分割ウィンドウが 2 つあるとき、いずれかの分割ウィンドウで開いている候補を表示中にして末尾に置き、別の分割ウィンドウの候補を選ぶとその分割ウィンドウへフォーカスを移す", async () => {
  const shown: SwitcherDeps["shown"] = () => ({
    workspaceId: "w",
    workspaceName: "仕事",
    focusedSplitId: "w1",
    current: [
      { key: "conversation:c", splitId: "w2" },
      { key: "project:p", splitId: "w1" },
    ],
  });
  const { dialog, search, open } = await openSwitcher(async () => response, shown);
  await within(dialog).findAllByRole("option");
  const rows = within(dialog).getAllByRole("option");
  const shownRows = rows
    .filter((row) => row.textContent?.includes("表示中"))
    .map((row) => row.querySelector(".flex-1")?.firstChild?.textContent);
  expect({
    shown: shownRows,
    tail: rows.slice(-3).every((row) => row.textContent?.includes("表示中")),
  }).toEqual({ shown: ["予約 API の壁打ち", "shop-api", "仕事"], tail: true });
  fireEvent.change(search, { target: { value: "予約 API" } });
  await act(async () => fireEvent.keyDown(search, { key: "Enter" }));
  expect(open.mock.calls.map(([plan]) => plan)).toEqual([{ kind: "focus", splitId: "w2" }]);
});
