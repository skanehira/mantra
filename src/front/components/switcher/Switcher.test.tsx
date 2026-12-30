import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { SwitcherResponse } from "../../../shared/inbox/schema";
import { Buffer } from "../../buffer/Buffer";
import { BufferController } from "../../buffer/controller";
import { Layout } from "../../buffer/Layout";
import { createTestIme } from "../../ime/anthy.test-support";
import { editorValue, setEditorValue } from "../../ime/ImeEditor.test-support";
import type { ImeEngine } from "../../ime/engine";
import { createRecentLog } from "../../lib/switcher/recent";
import { fullMotion, type MotionPreference, type Schedule } from "../working-line";
import { registerSwitcher, type SwitcherDeps } from "./Switcher";

const stops: (() => void)[] = [];
afterEach(() => {
  cleanup();
  stops.splice(0).forEach((stop) => stop());
});

function textWithoutIcons(element: Element) {
  const clone = element.cloneNode(true) as Element;
  clone.querySelectorAll(".nf").forEach((icon) => icon.remove());
  return clone.textContent;
}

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

function manualTimers() {
  const pending = new Map<symbol, () => void>();
  const intervals: number[] = [];
  return {
    schedule: (fn: () => void, ms: number) => {
      const key = Symbol();
      pending.set(key, fn);
      intervals.push(ms);
      return () => pending.delete(key);
    },
    tick: () =>
      act(() => {
        const due = [...pending.values()];
        pending.clear();
        due.forEach((fn) => fn());
      }),
    count: () => pending.size,
    intervals,
  };
}

function manualMotion(initial: boolean) {
  let reduced = initial;
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => reduced,
    set: (value: boolean) => {
      reduced = value;
      listeners.forEach((listener) => listener());
    },
  };
}

const mergeResponse: SwitcherResponse = {
  ...response,
  conversations: [
    {
      ...response.conversations[0]!,
      id: "merge",
      title: "マージ承認待ちの会話",
      sign: "merge_approval",
      unread: false,
      status: "",
      lastActivityAt: minutes(2),
    },
    {
      ...response.conversations[0]!,
      id: "waiting",
      title: "PR の待ちの会話",
      sign: "waiting",
      unread: false,
      status: "PR #12 · CI の実行中",
      lastActivityAt: minutes(3),
    },
  ],
};

const workingResponse: SwitcherResponse = {
  ...response,
  conversations: [
    {
      ...response.conversations[0]!,
      id: "working",
      title: "実装中の会話",
      sign: "working",
      unread: false,
      status: "",
      lastActivityAt: minutes(1),
    },
    {
      ...response.conversations[0]!,
      id: "waiting",
      title: "待機中の会話",
      sign: "waiting",
      unread: false,
      status: "",
      lastActivityAt: minutes(2),
    },
  ],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function openSwitcher(
  load: SwitcherDeps["api"]["load"],
  shown: SwitcherDeps["shown"] = () => ({
    workspaceId: "w",
    workspaceName: "仕事",
    focusedSplitId: "w1",
    current: [{ key: "conversation:c", splitId: "w1" }],
  }),
  options: {
    motion?: MotionPreference;
    schedule?: Schedule;
    ime?: ImeEngine;
    settle?: () => Promise<void>;
  } = {},
) {
  const controller = new BufferController({
    navigate: vi.fn(),
    ...(options.ime ? { ime: options.ime } : {}),
  });
  const open = vi.fn();
  const unsubscribe = vi.fn();
  let receiveUpdate: (() => void) | null = null;
  const stop = registerSwitcher(controller, {
    api: { load },
    recent: createRecentLog(memoryStorage(), () => 0),
    now: () => now,
    shown,
    open,
    subscribeUpdates: (receive) => {
      receiveUpdate = receive;
      return unsubscribe;
    },
    watchResize: () => unsubscribe,
    motion: options.motion ?? fullMotion,
    schedule: options.schedule ?? (() => () => {}),
  });
  stops.push(stop);
  render(
    <Layout
      controller={controller}
      main={<Buffer side="main" lines={[{ kind: "text", text: "元の画面" }]} onReady={() => {}} />}
    />,
  );
  const openDialog = async () => {
    await act(async () => controller.run("switcher.open"));
    const dialog = screen.getByRole("dialog", { name: "切り替える" });
    return { dialog, search: within(dialog).getByRole("combobox") };
  };
  const { dialog, search } = await openDialog();
  const press = async (key: string, init: Partial<KeyboardEventInit> = {}) => {
    await act(async () => {
      fireEvent.keyDown(search, { key, ...init });
      await options.settle?.();
    });
  };
  const typeKeys = async (text: string) => {
    for (const char of text) await press(char);
  };
  return {
    dialog,
    search,
    open,
    stop,
    unsubscribe,
    press,
    typeKeys,
    reopen: openDialog,
    update: async () => {
      await act(async () => receiveUpdate?.());
    },
  };
}

it("（US-090）切り替えの窓の会話の候補は、最後の更新の時刻が 0 のとき経過の代わりに記録なしと書き、読み上げの名前にも記録なしを含める", async () => {
  const fresh: SwitcherResponse = {
    ...response,
    conversations: [{ ...response.conversations[0]!, lastActivityAt: 0 }],
  };
  const { dialog } = await openSwitcher(async () => fresh);
  const row = await within(dialog).findByRole("option", {
    name: "会話判断待ち予約 API の壁打ち未読表示中判断待ち · 記録なしshop-api 質問 2 件: 期限切れの戻し方 · プロジェクトのディレクトリ · Claude Code",
  });
  expect(textWithoutIcons(row)).toBe(
    "?予約 API の壁打ち表示中判断待ち · 記録なしshop-api質問 2 件: 期限切れの戻し方 · プロジェクトのディレクトリ · Claude Code",
  );
});

it("（US-090）候補の行に種類、状態の記号、題名、未読の印、状態と経過、所属が出る。会話の所属にはプロジェクト名だけを出し、ワークスペース名は出さない。表示中でないワークスペースの候補には ↗ が付き、選んでいる行の下にだけ補足が出る", async () => {
  const { dialog, search } = await openSwitcher(async () => response);
  await within(dialog).findAllByRole("option");
  const rows = () =>
    within(dialog)
      .getAllByRole("option")
      .map((row) => [
        within(row)
          .getAllByRole("img")
          .map((image) => image.getAttribute("aria-label")),
        textWithoutIcons(row),
        within(row).queryByLabelText("未読") !== null,
        row.querySelector("p")?.textContent ?? null,
      ]);
  expect(rows()).toEqual([
    [
      ["会話", "指示待ち"],
      "›README の見直し指示待ち · 8分前notes-cli↗構成の案を 3 つ出しました · worktree: docs-rewrite · Codex",
      true,
      "構成の案を 3 つ出しました · worktree: docs-rewrite · Codex",
    ],
    [["会話", "判断待ち"], "?予約 API の壁打ち表示中判断待ち · 5分前shop-api", true, null],
  ]);
  await act(async () => fireEvent.keyDown(search, { key: "ArrowDown" }));
  expect(rows()[1]).toEqual([
    ["会話", "判断待ち"],
    "?予約 API の壁打ち表示中判断待ち · 5分前shop-api質問 2 件: 期限切れの戻し方 · プロジェクトのディレクトリ · Claude Code",
    true,
    "質問 2 件: 期限切れの戻し方 · プロジェクトのディレクトリ · Claude Code",
  ]);
  await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  expect(rows()).toEqual([
    [["ワークスペース"], "個人開発›1notes-cli", false, "notes-cli"],
    [["ワークスペース"], "すべてのワークスペース?2›1✻1", false, null],
    [["ワークスペース"], "仕事表示中?2✻1", false, null],
  ]);
  await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  expect(rows()).toEqual([
    [["プロジェクト"], "shop-api?2✻1会話 1 件", false, "会話 1 件"],
    [["プロジェクト"], "notes-cli›1↗", false, null],
  ]);
});

it("（US-090）切り替えの窓の会話の行の作業中の記号は、左のツリーの会話の行と同じ字の順と速さで回り、動きを減らす設定のときは ✻ で止まる。ワークスペースとプロジェクトの行の件数の記号は回らない", async () => {
  const timers = manualTimers();
  const motion = manualMotion(false);
  const { dialog, search } = await openSwitcher(async () => workingResponse, undefined, {
    motion,
    schedule: timers.schedule,
  });
  await within(dialog).findAllByRole("option");
  const workingSign = () => within(dialog).getByRole("img", { name: "作業中" }).textContent;
  const frames = [workingSign()];
  timers.tick();
  frames.push(workingSign());
  timers.tick();
  frames.push(workingSign());
  const labels = within(dialog)
    .getAllByRole("option")
    .map((row) =>
      within(row)
        .getAllByRole("img")
        .map((image) => image.getAttribute("aria-label")),
    );
  await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  const workspace = within(dialog)
    .getAllByRole("option")
    .map((row) => textWithoutIcons(row));
  const workspaceTimers = timers.count();
  timers.tick();
  const workspaceAfterTick = within(dialog)
    .getAllByRole("option")
    .map((row) => textWithoutIcons(row));
  await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  const project = within(dialog)
    .getAllByRole("option")
    .map((row) => textWithoutIcons(row));
  const projectTimers = timers.count();
  expect({
    frames,
    intervals: [...new Set(timers.intervals)],
    labels,
    workspace,
    workspaceTimers,
    workspaceAfterTick,
    project,
    projectTimers,
  }).toEqual({
    frames: ["·", "✢", "✳"],
    intervals: [120],
    labels: [
      ["会話", "作業中"],
      ["会話", "待ち"],
    ],
    workspace: ["個人開発›1notes-cli", "すべてのワークスペース?2›1✻1", "仕事表示中?2✻1"],
    workspaceTimers: 0,
    workspaceAfterTick: ["個人開発›1notes-cli", "すべてのワークスペース?2›1✻1", "仕事表示中?2✻1"],
    project: ["shop-api?2✻1会話 1 件", "notes-cli›1↗"],
    projectTimers: 0,
  });
});

it("（US-090）切り替えの窓の PR の待ちの会話の行には ○ と「待ち」が出て、状態の記号の読み上げの名前は「待ち」になる", async () => {
  const { dialog } = await openSwitcher(async () => workingResponse);
  await within(dialog).findAllByRole("option");
  const waitingRow = within(dialog)
    .getAllByRole("option")
    .find((row) => row.textContent?.includes("待機中の会話"));
  expect(
    waitingRow && {
      images: within(waitingRow)
        .getAllByRole("img")
        .map((image) => image.getAttribute("aria-label")),
      sign: within(waitingRow).getByRole("img", { name: "待ち" }).textContent,
      text: textWithoutIcons(waitingRow),
    },
  ).toEqual({
    images: ["会話", "待ち"],
    sign: "○",
    text: "○待機中の会話待ち · 2分前shop-api",
  });
});

it("（US-090）切り替えの窓のマージ承認待ちの会話の行の状態の記号は、待ちの ○ ではなく PR のアイコンになり、状態の語と読み上げの名前は「マージ承認待ち」になる", async () => {
  const { dialog } = await openSwitcher(async () => mergeResponse);
  await within(dialog).findAllByRole("option");
  const mergeRow = within(dialog)
    .getAllByRole("option")
    .find((row) => row.textContent?.includes("マージ承認待ちの会話"));
  const sign = mergeRow && within(mergeRow).getByRole("img", { name: "マージ承認待ち" });
  expect(
    mergeRow &&
      sign && {
        images: within(mergeRow)
          .getAllByRole("img")
          .map((image) => image.getAttribute("aria-label")),
        glyph: sign.querySelector(".nf")?.textContent,
        text: textWithoutIcons(mergeRow),
      },
  ).toEqual({
    images: ["会話", "マージ承認待ち"],
    glyph: "",
    text: "マージ承認待ちの会話マージ承認待ち · 2分前shop-apiプロジェクトのディレクトリ · Claude Code",
  });
});

it("（US-002）切り替えの窓の種類のアイコンは Nerd Font のグリフで描かれる", async () => {
  const { dialog, search } = await openSwitcher(async () => response);
  await within(dialog).findAllByRole("option");
  const glyph = (label: string) =>
    within(dialog).getAllByRole("img", { name: label })[0]?.querySelector(".nf")?.textContent;
  const conversation = glyph("会話");
  await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  expect({ conversation, workspace: glyph("ワークスペース") }).toEqual({
    conversation: "\uEA6B",
    workspace: "\uEBD2",
  });
});

it("（US-103）切り替えの窓の会話の候補で、結び付いた有効な定期タスクがあるときだけ吹き出しの代わりに時計のアイコンと件数の読み上げ名を出す", async () => {
  const scheduled: SwitcherResponse = {
    ...response,
    conversations: [
      {
        ...response.conversations[0]!,
        id: "scheduled",
        title: "定期タスクの会話",
        scheduleTaskCount: 2,
      },
      {
        ...response.conversations[0]!,
        id: "plain",
        title: "ふつうの会話",
        scheduleTaskCount: 0,
      },
    ],
  };
  const { dialog } = await openSwitcher(async () => scheduled);
  await within(dialog).findAllByRole("option");
  const rowOf = (title: string) =>
    within(dialog)
      .getAllByRole("option")
      .find((row) => row.textContent?.includes(title))!;
  const iconOf = (row: HTMLElement, name: string) => {
    const icon = within(row).getByRole("img", { name });
    const glyph = icon.querySelector<HTMLElement>(".nf")!;
    return { glyph: glyph.textContent, size: glyph.style.fontSize };
  };
  expect({
    scheduled: iconOf(rowOf("定期タスクの会話"), "定期タスク 2 件"),
    plain: iconOf(rowOf("ふつうの会話"), "会話"),
    scheduledComment: within(rowOf("定期タスクの会話")).queryByRole("img", { name: "会話" }),
  }).toEqual({
    scheduled: { glyph: "", size: "16px" },
    plain: { glyph: "", size: "16px" },
    scheduledComment: null,
  });
});

it("動きを減らす設定のときは作業中の記号を ✻ で止めて予定を残さず、窓を開いたまま設定が変わると追随する", async () => {
  const timers = manualTimers();
  const motion = manualMotion(true);
  const { dialog } = await openSwitcher(async () => workingResponse, undefined, {
    motion,
    schedule: timers.schedule,
  });
  await within(dialog).findAllByRole("option");
  const workingSign = () => within(dialog).getByRole("img", { name: "作業中" }).textContent;
  const reduced = { sign: workingSign(), timers: timers.count() };
  act(() => motion.set(false));
  const running = { sign: workingSign(), timers: timers.count() };
  timers.tick();
  const next = workingSign();
  act(() => motion.set(true));
  const stopped = { sign: workingSign(), timers: timers.count() };
  expect({ reduced, running, next, stopped, intervals: timers.intervals }).toEqual({
    reduced: { sign: "✻", timers: 0 },
    running: { sign: "·", timers: 1 },
    next: "✢",
    stopped: { sign: "✻", timers: 0 },
    intervals: [120, 120],
  });
});

it("切り替えの窓を閉じると、会話の行の作業中の記号の予定を残さない", async () => {
  const timers = manualTimers();
  const motion = manualMotion(false);
  const { search } = await openSwitcher(async () => workingResponse, undefined, {
    motion,
    schedule: timers.schedule,
  });
  const dialog = screen.getByRole("dialog", { name: "切り替える" });
  await within(dialog).findAllByRole("option");
  const opened = timers.count();
  await act(async () => fireEvent.keyDown(search, { key: "Escape" }));
  expect({
    dialog: screen.queryByRole("dialog", { name: "切り替える" }),
    opened,
    afterClose: timers.count(),
  }).toEqual({ dialog: null, opened: 1, afterClose: 0 });
});

it("未読の会話は、最後の更新が新しくても既読の会話より先に描画される", async () => {
  const unreadOlder = {
    ...response.conversations[0]!,
    unread: true,
    lastActivityAt: minutes(30),
  };
  const readNewer = {
    ...response.conversations[1]!,
    unread: false,
    lastActivityAt: minutes(1),
  };
  const { dialog } = await openSwitcher(
    async () => ({ ...response, conversations: [readNewer, unreadOlder] }),
    () => ({
      workspaceId: "w",
      workspaceName: "仕事",
      focusedSplitId: "w1",
      current: [],
    }),
  );
  await within(dialog).findAllByRole("option");
  expect(
    within(dialog)
      .getAllByRole("option")
      .map((row) => row.querySelector(".flex-1")?.firstChild?.textContent),
  ).toEqual(["予約 API の壁打ち", "README の見直し"]);
});

it("候補の応答が届くまで「候補を読み込んでいます」を出して候補を出さず、届いた候補ではいま開いている会話を除いて未読の会話が先頭に並び、その先頭が選ばれる", async () => {
  const pending = deferred<SwitcherResponse>();
  const { dialog } = await openSwitcher(() => pending.promise);
  const loading = {
    status: within(dialog).getByRole("status").textContent,
    options: within(dialog).queryAllByRole("option").length,
  };
  await act(async () => pending.resolve(response));
  const rows = within(dialog).getAllByRole("option");
  const titles = (list: HTMLElement[]) =>
    list.map((row) => row.querySelector(".flex-1")?.firstChild?.textContent);
  expect({
    loading,
    titles: titles(rows),
    selected: titles(rows.filter((row) => row.getAttribute("aria-selected") === "true")),
    status: within(dialog).queryByRole("status"),
  }).toEqual({
    loading: { status: "候補を読み込んでいます", options: 0 },
    titles: ["README の見直し", "予約 API の壁打ち"],
    selected: ["README の見直し"],
    status: null,
  });
});

it("閉じて開き直すと、2 回目の応答が届くまで前の候補を出さず「候補を読み込んでいます」を出し、届いた候補で未読の会話が先頭に並んで選ばれる", async () => {
  const read = response.conversations.map((conversation) => ({
    ...conversation,
    unread: false,
  }));
  const unreadReadme: SwitcherResponse = {
    ...response,
    conversations: [
      { ...response.conversations[0]!, unread: false },
      { ...response.conversations[1]!, unread: true },
    ],
  };
  const pending = deferred<SwitcherResponse>();
  const load = vi
    .fn<SwitcherDeps["api"]["load"]>()
    .mockResolvedValueOnce({ ...response, conversations: read })
    .mockReturnValueOnce(pending.promise);
  const shown: SwitcherDeps["shown"] = () => ({
    workspaceId: "w",
    workspaceName: "仕事",
    focusedSplitId: "w1",
    current: [],
  });
  const { dialog, search, reopen } = await openSwitcher(load, shown);
  const titles = (root: HTMLElement) =>
    within(root)
      .getAllByRole("option")
      .map((row) => row.querySelector(".flex-1")?.firstChild?.textContent);
  await within(dialog).findAllByRole("option");
  const first = titles(dialog);
  await act(async () => fireEvent.keyDown(search, { key: "Escape" }));
  const reopened = await reopen();
  const loading = {
    status: within(reopened.dialog).getByRole("status").textContent,
    options: within(reopened.dialog).queryAllByRole("option").length,
  };
  await act(async () => pending.resolve(unreadReadme));
  const rows = within(reopened.dialog).getAllByRole("option");
  expect({
    first,
    loading,
    titles: titles(reopened.dialog),
    selected: rows
      .filter((row) => row.getAttribute("aria-selected") === "true")
      .map((row) => row.querySelector(".flex-1")?.firstChild?.textContent),
  }).toEqual({
    first: ["予約 API の壁打ち", "README の見直し"],
    loading: { status: "候補を読み込んでいます", options: 0 },
    titles: ["README の見直し", "予約 API の壁打ち"],
    selected: ["README の見直し"],
  });
});

it("窓を開いているあいだに届いた更新では候補を並べ直さず、選んでいる候補が残れば保つ", async () => {
  const initial: SwitcherResponse = {
    ...response,
    conversations: [
      { ...response.conversations[0]!, unread: false },
      { ...response.conversations[1]!, unread: true },
    ],
  };
  const updated: SwitcherResponse = {
    ...response,
    conversations: [
      { ...response.conversations[0]!, unread: false, status: "更新後の状況" },
      { ...response.conversations[1]!, unread: false },
      {
        ...response.conversations[0]!,
        id: "new",
        title: "新しい未読の会話",
        unread: true,
        status: "",
      },
    ],
  };
  const pending = deferred<SwitcherResponse>();
  const load = vi
    .fn<SwitcherDeps["api"]["load"]>()
    .mockResolvedValueOnce(initial)
    .mockReturnValueOnce(pending.promise);
  const shown: SwitcherDeps["shown"] = () => ({
    workspaceId: "w",
    workspaceName: "仕事",
    focusedSplitId: "w1",
    current: [],
  });
  const { dialog, search, update } = await openSwitcher(load, shown);
  await within(dialog).findAllByRole("option");
  await act(async () => fireEvent.keyDown(search, { key: "ArrowDown" }));
  const selectedTitle = (root: HTMLElement) => {
    const row = within(root)
      .getAllByRole("option")
      .find((option) => option.getAttribute("aria-selected") === "true");
    return row
      ? {
          title: row.querySelector(".flex-1")?.firstChild?.textContent,
          detail: row.querySelector("p")?.textContent,
        }
      : null;
  };
  const before = selectedTitle(dialog);
  await update();
  await act(async () => pending.resolve(updated));
  expect({
    before,
    titles: within(dialog)
      .getAllByRole("option")
      .map((row) => row.querySelector(".flex-1")?.firstChild?.textContent),
    selected: selectedTitle(dialog),
  }).toEqual({
    before: {
      title: "予約 API の壁打ち",
      detail: "質問 2 件: 期限切れの戻し方 · プロジェクトのディレクトリ · Claude Code",
    },
    titles: ["README の見直し", "予約 API の壁打ち", "新しい未読の会話"],
    selected: {
      title: "予約 API の壁打ち",
      detail: "更新後の状況 · プロジェクトのディレクトリ · Claude Code",
    },
  });
});

it("「すべてのワークスペース」の表示中は候補の所属に ↗ を付けない", async () => {
  const { dialog, search } = await openSwitcher(
    async () => response,
    () => ({
      workspaceId: "all",
      workspaceName: "すべてのワークスペース",
      focusedSplitId: "w1",
      current: [],
    }),
  );
  await within(dialog).findAllByRole("option");
  const rows = () =>
    within(dialog)
      .getAllByRole("option")
      .map((row) => textWithoutIcons(row));
  const conversation = rows();
  await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  const project = rows();
  expect({ conversation, project }).toEqual({
    conversation: [
      "?予約 API の壁打ち判断待ち · 5分前shop-api質問 2 件: 期限切れの戻し方 · プロジェクトのディレクトリ · Claude Code",
      "›README の見直し指示待ち · 8分前notes-cli",
    ],
    project: ["shop-api?2✻1会話 1 件", "notes-cli›1"],
  });
});

it("（US-090）切り替えの窓を開くと「会話」が選ばれており、`Tab` か `Ctrl+i` を押すと種類が「会話」「ワークスペース」「プロジェクト」の順に進み、`Shift+Tab` か `Shift+Ctrl+i` で戻る。種類を変えても検索語は残る", async () => {
  const { dialog, search } = await openSwitcher(async () => response);
  await within(dialog).findAllByRole("option");
  const tabs = within(dialog)
    .getAllByRole("tab")
    .map((tab) => tab.textContent);
  const initial = within(dialog).getByRole("tab", { selected: true }).textContent;
  act(() => setEditorValue(search, "a"));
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
      editorValue(search),
    ]);
  }
  expect({ tabs, initial, seen }).toEqual({
    tabs: ["会話", "ワークスペース", "プロジェクト"],
    initial: "会話",
    seen: [
      ["ワークスペース", "a"],
      ["プロジェクト", "a"],
      ["会話", "a"],
      ["ワークスペース", "a"],
      ["プロジェクト", "a"],
      ["ワークスペース", "a"],
      ["会話", "a"],
    ],
  });
});

it("かな漢字の変換中に押した Enter と Esc は変換に渡し、窓を閉じず候補も開かない", async () => {
  const { dialog, search, open } = await openSwitcher(async () => response);
  await within(dialog).findAllByRole("option");
  act(() => setEditorValue(search, "予約"));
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
  expect(within(dialog).getAllByRole("option")).toHaveLength(2);
});

it("表示先を作り直して窓の登録を外すと、開いている窓の更新と大きさの購読を外す", async () => {
  const { dialog, stop, unsubscribe } = await openSwitcher(async () => response);
  await within(dialog).findAllByRole("option");
  act(() => stop());
  expect(unsubscribe).toHaveBeenCalledTimes(2);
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
    act(() => setEditorValue(search, query));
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
  act(() => setEditorValue(search, "予約 API"));
  await act(async () => fireEvent.keyDown(search, { key: "s", ctrlKey: true }));
  expect({
    dialog: screen.getByRole("dialog", { name: "切り替える" }),
    open: open.mock.calls,
  }).toEqual({ dialog, open: [] });
});

it("会話以外の候補で Ctrl+v / Ctrl+x を押しても窓を閉じず、検索語も変えない", async () => {
  const { dialog, search, open } = await openSwitcher(async () => response);
  await within(dialog).findAllByRole("option");
  await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  act(() => setEditorValue(search, "shop-api"));
  for (const key of [
    { key: "v", ctrlKey: true },
    { key: "x", ctrlKey: true },
  ])
    await act(async () => fireEvent.keyDown(search, key));
  expect({
    dialog: screen.getByRole("dialog", { name: "切り替える" }),
    query: editorValue(search),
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
  act(() => setEditorValue(search, "予約 API"));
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
  act(() => setEditorValue(search, "予約 API"));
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
  const shownRows = () => {
    const rows = within(dialog).getAllByRole("option");
    return {
      shown: rows
        .filter((row) => row.textContent?.includes("表示中"))
        .map((row) => row.querySelector(".flex-1")?.firstChild?.textContent),
      tail: rows.at(-1)?.textContent?.includes("表示中") ?? false,
    };
  };
  const conversation = shownRows();
  await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  const workspace = shownRows();
  await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  const project = shownRows();
  await act(async () => fireEvent.keyDown(search, { key: "Tab" }));
  act(() => setEditorValue(search, "予約 API"));
  await act(async () => fireEvent.keyDown(search, { key: "Enter" }));
  expect({
    conversation,
    workspace,
    project,
    plans: open.mock.calls.map(([plan]) => plan),
  }).toEqual({
    conversation: { shown: ["予約 API の壁打ち"], tail: true },
    workspace: { shown: ["仕事"], tail: true },
    project: { shown: ["shop-api"], tail: true },
    plans: [{ kind: "focus", splitId: "w2" }],
  });
});

const jpResponse: SwitcherResponse = {
  ...response,
  conversations: [
    {
      ...response.conversations[0]!,
      id: "jp",
      projectId: "p",
      title: "日本語の会話",
      sign: "instruction",
      unread: false,
      status: "指示待ち",
      lastActivityAt: minutes(1),
    },
    {
      ...response.conversations[1]!,
      id: "other",
      projectId: "p",
      title: "別の会話",
      sign: "instruction",
      unread: false,
      status: "指示待ち",
      lastActivityAt: minutes(2),
    },
  ],
};

const switcherBadge = () =>
  screen
    .getAllByRole("status")
    .find((element) => element.classList.contains("bg-ground"))
    ?.querySelector("span")?.textContent ?? null;

it("（US-085）切り替えの窓の検索欄で Ctrl+j を押し、ローマ字を打って変換し Enter で確定すると候補が絞られ、選んで Enter で開く", async () => {
  const ime = createTestIme({ words: { にほんご: ["日本語", "二本後"] } });
  const app = await openSwitcher(async () => jpResponse, undefined, {
    ime: ime.engine,
    settle: ime.settle,
  });
  await within(app.dialog).findByRole("option", { name: /日本語の会話/ });
  act(() => {
    app.search.focus();
  });
  const badge = switcherBadge();
  expect(within(app.dialog).getByRole("option", { name: /別の会話/ })).toBeVisible();
  await app.press("j", { ctrlKey: true });
  expect(switcherBadge()).toBe(badge);
  expect(screen.getByRole("status", { name: "入力モード" })).toHaveTextContent("あ");
  await app.typeKeys("nihongo");
  expect(editorValue(app.search)).toBe("");
  expect(app.dialog.querySelector(".cm-ime-preedit")?.textContent).toBe("にほんご");
  expect(within(app.dialog).getByRole("listbox", { name: "日本語入力の候補" })).toBeVisible();
  expect(
    within(within(app.dialog).getByRole("listbox", { name: "候補" })).getAllByRole("option"),
  ).toHaveLength(2);
  await app.press("ArrowDown");
  expect(app.dialog.querySelector(".cm-ime-preedit")?.textContent).toBe("日本語");
  expect(within(app.dialog).getByRole("option", { name: /日本語の会話/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await app.press("ArrowUp");
  expect(app.dialog.querySelector(".cm-ime-preedit")?.textContent).toBe("にほんご");
  await app.press(" ");
  expect(app.dialog.querySelector(".cm-ime-preedit")?.textContent).toBe("日本語");
  expect(within(app.dialog).queryByRole("listbox", { name: "日本語入力の候補" })).toBeNull();
  await app.press("Enter");
  expect(editorValue(app.search)).toBe("日本語");
  expect(app.dialog.querySelector(".cm-ime-preedit")).toBeNull();
  expect(within(app.dialog).getByRole("option", { name: /日本語の会話/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(within(app.dialog).queryByRole("option", { name: /別の会話/ })).toBeNull();
  await app.press("Enter");
  expect(app.open).toHaveBeenCalledTimes(1);
  const [plan, candidate] = app.open.mock.calls[0]!;
  expect(candidate.key).toBe("conversation:jp");
  expect(plan).toEqual({ kind: "navigate", url: "/conversations/jp" });
  expect(screen.queryByRole("dialog", { name: "切り替える" })).toBeNull();
});

it("（US-085）切り替えの窓の検索欄で変換中に Ctrl+i を押すと注目する文節が縮み、変換中でないときは種類が切り替わる。未確定の文字があるときに Ctrl+v を押すと、未確定の文字を確定してから選んでいる会話が分割で開く", async () => {
  const ime = createTestIme({
    words: { きょう: ["今日", "京", "強"], は: ["は", "葉"], きょうは: ["今日は"] },
    splits: { きょうは: [3, 1] },
  });
  const app = await openSwitcher(async () => response, undefined, {
    ime: ime.engine,
    settle: ime.settle,
  });
  await within(app.dialog).findAllByRole("option");
  act(() => {
    app.search.focus();
  });
  await app.press("j", { ctrlKey: true });
  await app.typeKeys("kyouha");
  await app.press(" ");
  expect(app.dialog.querySelector(".cm-ime-preedit")?.textContent).toBe("今日は");
  expect(within(app.dialog).getByRole("tab", { name: "会話" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await app.press("i", { ctrlKey: true });
  expect(ime.anthy.calls).toContain("resize:0:-1");
  expect(within(app.dialog).getByRole("tab", { name: "会話" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(app.dialog.querySelector(".cm-ime-preedit")?.textContent).toBe("きょうは");
  await app.press("Escape");
  expect(screen.getByRole("dialog", { name: "切り替える" })).toBeVisible();
  expect(app.dialog.querySelector(".cm-ime-preedit")).toBeNull();
  await app.typeKeys("ka");
  expect(app.dialog.querySelector(".cm-ime-preedit")?.textContent).toBe("か");
  await app.press("i", { ctrlKey: true });
  expect(app.dialog.querySelector(".cm-ime-preedit")).toBeNull();
  expect(editorValue(app.search)).toBe("か");
  expect(within(app.dialog).getByRole("tab", { name: "ワークスペース" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await app.press("Tab");
  await app.press("Tab");
  expect(within(app.dialog).getByRole("tab", { name: "会話" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  act(() => {
    setEditorValue(app.search, "");
  });
  await app.press(";");
  expect(screen.getByRole("status", { name: "入力モード" })).toHaveTextContent("A");
  await app.typeKeys("README");
  expect(app.dialog.querySelector(".cm-ime-preedit")?.textContent).toBe("README");
  await app.press("v", { ctrlKey: true });
  expect(editorValue(app.search)).toBe("README");
  expect(app.open).toHaveBeenCalledTimes(1);
  const [plan, candidate] = app.open.mock.calls[0]!;
  expect(candidate.key).toBe("conversation:readme");
  expect(plan).toMatchObject({ direction: "horizontal", url: "/conversations/readme" });
  expect(plan.kind).toMatch(/split/);
  expect(screen.queryByRole("dialog", { name: "切り替える" })).toBeNull();
});
