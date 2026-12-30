import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { KeymapConfig, KeymapEntry } from "../../shared/settings/keymap-schema";
import type { Settings } from "../../shared/settings/settings-schema";
import { App } from "../App";
import { createNavigation } from "../shell/navigation";
import { Layout } from "../buffer/Layout";
import { BufferController } from "../buffer/controller";
import { createBrowserController } from "../lib/browser";
import { createSettingsStore } from "../lib/settings-store";
import { loadSettingsScreen, registerSettingsCommands } from "../lib/settings-workspace";
import { SettingsPage } from "./settings";
function settingsWindow() {
  return screen.getByRole("region", { name: "設定" });
}
function settingsRows() {
  return Array.from(
    settingsWindow().querySelectorAll(".pr-row"),
    (row) => row.querySelector(".pr-action")?.textContent ?? row.textContent,
  );
}

const settingsSeed: Settings = {
  keymap: { version: 1, entries: [] },
  runningAiCount: 0,
  backup: { schedule: "03:00", retentionDays: 3, lastAt: null, lastError: null, items: [] },
  lastRestore: null,
  push: { vapidPublicKey: null },
  defaultAgent: { agent: "claude", apiProvider: "default", model: null },
  improvement: {
    enabled: true,
    personalRepository: "",
    personalPaths: "",
    state: {
      lastStartedAt: null,
      lastFinishedAt: null,
      lastKind: null,
      lastFullStartedAt: null,
      criteriaCheckedAt: null,
      retry: null,
      running: false,
      lastError: null,
      progress: null,
    },
  },
  autoUpdate: { intervalMinutes: 30 },
};

afterEach(() => cleanup());

const entries: KeymapEntry[] = [
  { keys: "Q", context: "normal", to: { action: "open" } },
  { keys: "Z", context: "normal", to: null },
];

describe("設定画面", () => {
  it("起動時の取得中に :map と配信が重なっても、最後の読み直しの失敗を一度だけ知らせる", async () => {
    const notify = vi.fn();
    const load = vi.fn(async () => settingsSeed);
    let complete!: (settings: Settings) => void;
    const pending = new Promise<Settings>((resolve) => (complete = resolve));
    load
      .mockReturnValueOnce(pending)
      .mockReturnValueOnce(pending)
      .mockRejectedValueOnce(new Error("設定を取得できません"));
    const replace = vi.fn(async () => settingsSeed.keymap);
    const store = createSettingsStore(
      {
        load,
        replace,
        saveImprovement: async () => {},
        saveDefaultAgent: async () => {},
        saveBackup: async () => ({ retentionDays: 3 }),
        saveAutoUpdate: async () => {},
      },
      (error) => notify(error instanceof Error ? error.message : error, "error"),
    );
    const controller = new BufferController({ keymap: store.keymap, notify });
    const stop = controller.start();
    await act(async () => {
      void controller.command(":map zo open");
    });
    await act(async () => store.refreshInBackground());
    await act(async () => complete(settingsSeed));
    stop();

    expect(notify).toHaveBeenCalledExactlyOnceWith("設定を取得できません", "error");
    expect(replace).not.toHaveBeenCalled();
  });

  it("前回の成功日時が残っていても、ファイルが無ければまだありませんと表示する", async () => {
    const store = createSettingsStore({
      load: async () => ({
        keymap: { version: 1, entries: [] },
        runningAiCount: 0,
        lastRestore: null,
        push: { vapidPublicKey: null },
        defaultAgent: { agent: "claude", apiProvider: "default", model: null },
        improvement: {
          enabled: true,
          personalRepository: "",
          personalPaths: "",
          state: {
            lastStartedAt: null,
            lastFinishedAt: null,
            lastKind: null,
            lastFullStartedAt: null,
            criteriaCheckedAt: null,
            retry: null,
            running: false,
            lastError: null,
            progress: null,
          },
        },
        autoUpdate: { intervalMinutes: 30 },
        backup: {
          schedule: "03:00",
          retentionDays: 3,
          items: [],
          lastError: null,
          lastAt: Date.UTC(2026, 10, 26, 3),
        },
      }),
      replace: async (entries) => ({ version: 1, entries }),
      saveImprovement: async () => {},
      saveDefaultAgent: async () => {},
      saveBackup: async () => ({ retentionDays: 3 }),
      saveAutoUpdate: async () => {},
    });
    const controller = new BufferController({ keymap: store.keymap });
    const { container } = render(
      <Layout
        controller={controller}
        main={<SettingsPage store={store} formatTime={() => "11/26 03:00"} />}
      />,
    );
    await waitFor(() =>
      expect(settingsRows().slice(3, 6)).toEqual([
        "自動バックアップ  毎日 03:00",
        "保存する日数  3 日✎",
        "前回の保存  まだありません",
      ]),
    );
    expect(screen.getByRole("tab", { name: "全体", selected: true })).toBeVisible();
    expect(container.querySelectorAll(".cm-editor")).toHaveLength(0);
  });

  it.each([false, true])(
    "バックアップの最終結果と割り当てを表示し、確認して既定へ戻す (failure=%s)",
    async (failure) => {
      const backup = {
        schedule: "03:00",
        retentionDays: 3,
        lastAt: Date.UTC(2026, 10, 26, 3, 0),
        lastError: failure ? "空き容量がありません" : null,
        items: [
          { id: "2026-11-26", kind: "daily", createdAt: 0, sizeBytes: 1 },
          {
            id: "before-restore-20261125-101500",
            kind: "before_restore",
            createdAt: 0,
            sizeBytes: 1,
          },
        ],
      } satisfies Settings["backup"];
      let keymap: KeymapConfig = { version: 1, entries };
      const load = vi.fn(async () => ({
        keymap,
        backup,
        runningAiCount: 0,
        lastRestore: null,
        push: { vapidPublicKey: null },
        defaultAgent: { agent: "claude" as const, apiProvider: null, model: null },
        improvement: {
          enabled: true,
          personalRepository: "",
          personalPaths: "",
          state: {
            lastStartedAt: null,
            lastFinishedAt: null,
            lastKind: null,
            lastFullStartedAt: null,
            criteriaCheckedAt: null,
            retry: null,
            running: false,
            lastError: null,
            progress: null,
          },
        },
        autoUpdate: { intervalMinutes: 30 },
      }));
      const replace = vi.fn(async (entries: KeymapEntry[]) => {
        keymap = { version: 1, entries };
        return keymap;
      });
      const store = createSettingsStore({
        load,
        replace,
        saveImprovement: async () => {},
        saveDefaultAgent: async () => {},
        saveBackup: async () => ({ retentionDays: 3 }),
        saveAutoUpdate: async () => {},
      });
      const navigate = vi.fn();
      const controller = new BufferController({ keymap: store.keymap, navigate });
      const unregister = registerSettingsCommands(controller);
      const { rerender } = render(
        <Layout
          controller={controller}
          main={<SettingsPage store={store} formatTime={() => "11/26 03:00"} />}
        />,
      );
      await waitFor(() =>
        expect(settingsRows().slice(3, 6)).toEqual([
          "自動バックアップ  毎日 03:00",
          "保存する日数  3 日✎",
          failure
            ? "前回の保存  失敗 11/26 03:00 空き容量がありません"
            : "前回の保存  11/26 03:00、1 日分",
        ]),
      );
      expect(settingsRows()).toContain("変更した項目  1 件");
      await act(async () => controller.command(":set"));
      expect(navigate).toHaveBeenCalledWith("/settings");
      const index = settingsRows().indexOf("キーの割り当てを開く");
      expect(index).toBeGreaterThanOrEqual(0);
      fireEvent.click(screen.getByRole("button", { name: "キーの割り当てを開く" }));
      expect(navigate).toHaveBeenLastCalledWith("/settings?section=keymap");
      await act(async () => {
        const page = await loadSettingsScreen(
          { kind: "settings", query: "section=keymap" },
          controller,
          store,
          String,
        );
        if (page?.kind !== "ready") throw new Error("設定を取得できません");
        rerender(<Layout controller={controller} main={page.content} />);
      });
      const chooseReset = () => {
        fireEvent.click(screen.getByRole("button", { name: "すべて既定に戻す" }));
        expect(screen.getByRole("alertdialog").textContent).toBe(
          "プレフィックスとすべてのキーの割り当てを既定に戻しますか?はい (y)いいえ (n)",
        );
      };
      chooseReset();
      fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "n" });
      expect(replace).not.toHaveBeenCalled();
      chooseReset();
      await act(async () => {
        fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "y" });
      });
      expect(replace).toHaveBeenCalledExactlyOnceWith([]);
      await waitFor(() => expect(screen.getByText("変更した項目 0 件")).toBeVisible());
      expect(controller.snapshot().notice).toBeNull();
      act(() => unregister());
    },
  );
});

it("キーの割り当てから設定に戻ると検索を終えて全体の呼び出しボタンに戻り、新しく設定を開くと最初の項目から始まる", async () => {
  const navigation = createNavigation({ kind: "settings" }, () => {});
  const controller = new BufferController({ url: "/settings", navigate: navigation.navigate });
  const store = createSettingsStore({
    load: async () => settingsSeed,
    replace: async (entries) => ({ version: 1, entries }),
    saveImprovement: async () => {},
    saveDefaultAgent: async () => {},
    saveBackup: async () => ({ retentionDays: 3 }),
    saveAutoUpdate: async () => {},
  });
  const stop = registerSettingsCommands(controller);
  await act(async () => {
    render(
      <App
        controller={controller}
        navigation={navigation}
        loadScreen={(route) => loadSettingsScreen(route, controller, store, String)!}
      />,
    );
  });
  const open = () => screen.getByRole("button", { name: "キーの割り当てを開く" });
  const search = () => screen.getByRole("textbox", { name: "設定を検索" });
  act(() => search().focus());
  fireEvent.change(search(), { target: { value: "割り当て" } });
  fireEvent.keyDown(search(), { key: "Enter" });
  expect(open()).toHaveFocus();
  await act(async () => fireEvent.keyDown(open(), { key: "Enter" }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "設定" })));
  expect(open()).toHaveFocus();
  expect(search()).toHaveValue("");
  expect(screen.getByRole("tab", { name: "全体", selected: true })).toBeVisible();
  await act(async () => controller.navigate("/help"));
  await act(async () => controller.navigate("/settings"));
  expect(screen.getByRole("switch", { name: "改善" })).toHaveFocus();
  act(() => stop());
});

it("プレフィックスが / なら設定の検索案内を外し、Tab で検索、ボタンの / m でツリーを開閉する", async () => {
  const store = createSettingsStore({
    load: async () => ({ ...settingsSeed, keymap: { version: 1, leader: "/", entries: [] } }),
    replace: async (entries) => ({ version: 1, entries }),
    saveImprovement: async () => {},
    saveDefaultAgent: async () => {},
    saveBackup: async () => ({ retentionDays: 3 }),
    saveAutoUpdate: async () => {},
  });
  await store.refresh();
  const controller = new BufferController({ keymap: store.keymap });
  await act(async () => {
    render(
      <Layout
        controller={controller}
        tree={<p>ツリー</p>}
        main={<SettingsPage store={store} formatTime={(at) => `時刻${at}`} />}
      />,
    );
  });
  const press = async (key: string) => {
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key });
      fireEvent.keyUp(document.activeElement!, { key });
    });
  };
  const search = screen.getByRole("textbox", { name: "設定を検索" });
  expect(screen.getByRole("switch", { name: "改善" })).toHaveFocus();
  expect(within(settingsWindow()).queryByText("/", { selector: "kbd" })).toBeNull();
  act(() => screen.getByRole("tab", { name: "プロジェクト" }).focus());
  await press("Tab");
  expect(search).toHaveFocus();
  await press("Enter");
  expect(screen.getByRole("switch", { name: "改善" })).toHaveFocus();
  await press("/");
  expect(screen.getByRole("switch", { name: "改善" })).toHaveFocus();
  await press("m");
  expect(controller.snapshot().treeOpen).toBe(false);
  expect(screen.queryByText("ツリー")).toBeNull();
});

it("同じ設定URLを開き直して別の項目へ移っても、前の履歴では元の項目へ戻る", async () => {
  const navigation = createNavigation({ kind: "settings" }, () => {});
  history.replaceState(null, "", "/settings");
  const { controller, dispose } = createBrowserController(window, navigation.open);
  const store = createSettingsStore({
    load: async () => settingsSeed,
    replace: async (entries) => ({ version: 1, entries }),
    saveImprovement: async () => {},
    saveDefaultAgent: async () => {},
    saveBackup: async () => ({ retentionDays: 3 }),
    saveAutoUpdate: async () => {},
  });
  try {
    await act(async () => {
      render(
        <App
          controller={controller}
          navigation={navigation}
          loadScreen={(route) => loadSettingsScreen(route, controller, store, String)!}
        />,
      );
    });
    const restore = () => screen.getByRole("button", { name: "バックアップから復元する" });
    act(() => restore().focus());
    const first = history.state;
    await act(async () => controller.navigate("/help"));
    const middle = history.state;
    await act(async () => controller.navigate("/settings"));
    expect(screen.getByRole("switch", { name: "改善" })).toHaveFocus();
    act(() => screen.getByRole("button", { name: "キーの割り当てを開く" }).focus());
    const pop = async (url: string, state: unknown) =>
      act(async () => {
        history.replaceState(state, "", url);
        window.dispatchEvent(new PopStateEvent("popstate", { state }));
      });
    await pop("/help", middle);
    await pop("/settings", first);
    expect(restore()).toHaveFocus();
  } finally {
    cleanup();
    dispose();
    sessionStorage.clear();
    history.replaceState(null, "", "/");
  }
});

it("全体の設定に、ハーネスのリポジトリと版の行を出さない", async () => {
  const store = createSettingsStore({
    load: async () => settingsSeed,
    replace: async (entries) => ({ version: 1, entries }),
    saveImprovement: async () => {},
    saveDefaultAgent: async () => {},
    saveBackup: async () => ({ retentionDays: 3 }),
    saveAutoUpdate: async () => {},
  });
  await store.refresh();
  const controller = new BufferController({ keymap: store.keymap });
  await act(async () => {
    render(
      <Layout
        controller={controller}
        main={<SettingsPage store={store} formatTime={(at) => `時刻${at}`} />}
      />,
    );
  });
  expect(screen.queryByRole("heading", { name: "ハーネス" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^リポジトリ$/ })).toBeNull();
  expect(settingsRows().some((row) => row.includes("ハーネス"))).toBe(false);
});

it("全体の設定に、実装スキルの行を出さない", async () => {
  const store = createSettingsStore({
    load: async () => settingsSeed,
    replace: async (entries) => ({ version: 1, entries }),
    saveImprovement: async () => {},
    saveDefaultAgent: async () => {},
    saveBackup: async () => ({ retentionDays: 3 }),
    saveAutoUpdate: async () => {},
  });
  await store.refresh();
  const controller = new BufferController({ keymap: store.keymap });
  await act(async () => {
    render(
      <Layout
        controller={controller}
        main={<SettingsPage store={store} formatTime={(at) => `時刻${at}`} />}
      />,
    );
  });
  expect(screen.queryByRole("heading", { name: "実装スキル" })).toBeNull();
  expect(settingsRows().some((row) => row.includes("実装スキル"))).toBe(false);
});

it("「AI の実行」の説明に、改善処理でリポジトリのファイルも送ることを出す", async () => {
  const store = createSettingsStore({
    load: async () => settingsSeed,
    replace: async (entries) => ({ version: 1, entries }),
    saveImprovement: async () => {},
    saveDefaultAgent: async () => {},
    saveBackup: async () => ({ retentionDays: 3 }),
    saveAutoUpdate: async () => {},
  });
  await store.refresh();
  const controller = new BufferController({ keymap: store.keymap });
  await act(async () => {
    render(
      <Layout
        controller={controller}
        main={
          <SettingsPage
            store={store}
            formatTime={(at) => `時刻${at}`}
            projectSection={{
              schedule: () => () => {},
              fields: {},
              notes: [],
              management: [],
              loading: false,
              startAtProject: false,
              waitingForProject: false,
              applyAllAction: "settings.agent.apply-to-all",
              applyAllLabel: "すべてのプロジェクトで全体の設定を使う",
            }}
          />
        }
      />,
    );
  });
  expect(
    screen.getByText(
      "次に始める会話と改善処理が、新しい値で動きます。改善処理では、ほかの接続先の会話の内容や差分、リポジトリのファイルも、ここで選んだ接続先に送ります。",
    ),
  ).toBeTruthy();
});

describe("自動の更新の設定", () => {
  async function renderAutoUpdate(intervalMinutes = 30) {
    const saveAutoUpdate = vi.fn(async () => {});
    const notify = vi.fn();
    const store = createSettingsStore({
      load: async () => ({
        ...settingsSeed,
        autoUpdate: { intervalMinutes },
      }),
      replace: async (entries) => ({ version: 1, entries }),
      saveImprovement: async () => {},
      saveDefaultAgent: async () => {},
      saveBackup: async () => ({ retentionDays: 3 }),
      saveAutoUpdate,
    });
    await store.refresh();
    const controller = new BufferController({ keymap: store.keymap, notify });
    await act(async () => {
      render(
        <Layout
          controller={controller}
          main={<SettingsPage store={store} formatTime={(at) => `時刻${at}`} />}
        />,
      );
    });
    return { saveAutoUpdate, notify };
  }

  it("間隔を押して数値を入力すると、保存の API に送る", async () => {
    const { saveAutoUpdate } = await renderAutoUpdate();
    expect(screen.getByRole("button", { name: "間隔" }).textContent).toContain("30 分");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "間隔" }));
    });
    const input = screen.getByRole("textbox", { name: "間隔" });
    await act(async () => {
      fireEvent.change(input, { target: { value: "45" } });
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() => expect(saveAutoUpdate).toHaveBeenCalledWith({ intervalMinutes: 45 }));
  });

  it.each(["0", "1441", "abc"])("範囲外や数字でない値 %s は保存せず、理由を出す", async (value) => {
    const { saveAutoUpdate, notify } = await renderAutoUpdate();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "間隔" }));
    });
    const input = screen.getByRole("textbox", { name: "間隔" });
    await act(async () => {
      fireEvent.change(input, { target: { value } });
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(notify).toHaveBeenCalledWith("間隔に書ける値: 1〜1440 の整数", "error");
    expect(saveAutoUpdate).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "間隔" })).toHaveAttribute("aria-invalid", "true");
  });
});

describe("改善の設定", () => {
  async function renderImprovement(
    saved: Partial<Settings["improvement"]> = {},
    projectChoices?: { id: string; name: string }[],
  ) {
    const saveImprovement = vi.fn(async () => {});
    const improvement = { ...settingsSeed.improvement, ...saved };
    const store = createSettingsStore({
      load: async () => ({ ...settingsSeed, improvement }),
      replace: async (entries) => ({ version: 1, entries }),
      saveImprovement,
      saveDefaultAgent: async () => {},
      saveBackup: async () => ({ retentionDays: 3 }),
      saveAutoUpdate: async () => {},
    });
    await store.refresh();
    const controller = new BufferController({ keymap: store.keymap });
    await act(async () => {
      render(
        <Layout
          controller={controller}
          main={
            <SettingsPage
              store={store}
              formatTime={(at) => `時刻${at}`}
              projectChoices={projectChoices}
            />
          }
        />,
      );
    });
    return saveImprovement;
  }

  it("改善の切り替えを押すと、止める値とほかの改善の設定を送る", async () => {
    const save = await renderImprovement();
    await act(async () => {
      fireEvent.click(screen.getByRole("switch", { name: "改善" }));
    });
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        enabled: false,
        personalRepository: "",
        personalPaths: "",
      }),
    );
  });

  it("止めている改善の切り替えを押すと、動かす値を送る", async () => {
    const save = await renderImprovement({ enabled: false });
    await act(async () => {
      fireEvent.click(screen.getByRole("switch", { name: "改善" }));
    });
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        enabled: true,
        personalRepository: "",
        personalPaths: "",
      }),
    );
  });

  it("改善を止めたまま対象のパスを保存すると、止めた値のまま、前後の空白を除いたパスを送る", async () => {
    const save = await renderImprovement({ enabled: false });
    act(() => screen.getByRole("button", { name: "個人の指示の対象のパス" }).focus());
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    });
    const input = screen.getByRole("textbox", { name: "個人の指示の対象のパス" });
    await act(async () => {
      fireEvent.change(input, { target: { value: " agents/, docs/ " } });
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        enabled: false,
        personalRepository: "",
        personalPaths: "agents/, docs/",
      }),
    );
  });
});

describe("バックアップの保存する日数", () => {
  async function renderBackup(retentionDays = 3) {
    let current: Settings = {
      ...settingsSeed,
      backup: { ...settingsSeed.backup, retentionDays },
    };
    const saveBackup = vi.fn(async (input: { retentionDays: number }) => {
      current = { ...current, backup: { ...current.backup, retentionDays: input.retentionDays } };
      return { retentionDays: input.retentionDays };
    });
    const store = createSettingsStore({
      load: async () => current,
      replace: async (entries) => ({ version: 1, entries }),
      saveImprovement: async () => {},
      saveDefaultAgent: async () => {},
      saveBackup,
      saveAutoUpdate: async () => {},
    });
    await store.refresh();
    const controller = new BufferController({ keymap: store.keymap });
    await act(async () => {
      render(
        <Layout
          controller={controller}
          main={<SettingsPage store={store} formatTime={(at) => String(at)} />}
        />,
      );
    });
    return { saveBackup, controller };
  }

  async function editDays(text: string) {
    act(() => screen.getByRole("button", { name: "保存する日数" }).focus());
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    });
    const input = screen.getByRole("textbox", { name: "保存する日数" });
    await act(async () => {
      fireEvent.change(input, { target: { value: text } });
      fireEvent.keyDown(input, { key: "Enter" });
    });
    return input;
  }

  it("1〜365 の整数を入れて保存すると、保存した日数を送り、読み直した値を出す", async () => {
    const { saveBackup } = await renderBackup();
    await editDays("7");
    await waitFor(() => expect(saveBackup).toHaveBeenCalledExactlyOnceWith({ retentionDays: 7 }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "保存する日数" }).textContent).toContain("7"),
    );
  });

  it.each(["0", "366", "1.5", "abc"])(
    "1〜365 の整数でない値 %s を入れて保存しようとすると、エラーを出して保存しない",
    async (text) => {
      const { saveBackup, controller } = await renderBackup();
      const input = await editDays(text);
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(controller.snapshot().notice).toEqual({
        message: "保存する日数に書ける値: 1〜365 の整数",
        kind: "error",
      });
      expect(saveBackup).not.toHaveBeenCalled();
    },
  );
});
