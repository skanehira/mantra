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

const noHarness: Settings["harness"] = {
  repository: null,
  status: "none",
  current: null,
  error: null,
};
const settingsSeed: Settings = {
  keymap: { version: 1, entries: [] },
  flowPaused: false,
  runningAiCount: 0,
  backup: { schedule: "03:00", lastAt: null, lastError: null, items: [] },
  lastRestore: null,
  push: { vapidPublicKey: null },
  dsh: { path: null, status: "none" as const, version: null },
  harness: noHarness,
  improvement: {
    enabled: true,
    agent: "claude",
    agentSaved: false,
    personalRepository: "",
    personalPaths: "",
    sukunaProject: null,
    state: {
      lastStartedAt: null,
      lastFinishedAt: null,
      lastKind: null,
      lastFullStartedAt: null,
      running: false,
      lastError: null,
      progress: null,
    },
  },
};

afterEach(() => cleanup());

const ready = {
  repository: "skanehira/harness",
  status: "ready",
  current: { name: "harness", version: "0.1.0", commit: "40c3e04f".padEnd(40, "0"), preparedAt: 1 },
  error: null,
} satisfies Settings["harness"];

async function renderHarness(
  saveHarness: (repository: string | null) => Promise<void>,
  initial = noHarness,
  refreshHarness = vi.fn(async (_repository: string): Promise<Settings["harness"]> => initial),
  keymap: KeymapConfig = settingsSeed.keymap,
  dsh: Settings["dsh"] = settingsSeed.dsh,
) {
  let harness = initial;
  const load = vi.fn(async () => ({ ...settingsSeed, harness, keymap, dsh }));
  const store = createSettingsStore({
    load,
    replace: async (entries) => ({ version: 1, entries }),
    refreshHarness,
    saveDsh: async () => {},
    saveHarness: async (repository) => {
      await saveHarness(repository);
      harness = repository ? { ...ready, repository } : noHarness;
    },
    saveImprovement: async () => {},
  });
  await store.refresh();
  const notify = vi.fn();
  const controller = new BufferController({ keymap: store.keymap, notify });
  await act(async () => {
    render(
      <Layout
        controller={controller}
        tree={<p>ツリー</p>}
        main={<SettingsPage store={store} formatTime={(at) => `時刻${at}`} />}
      />,
    );
  });
  const buffer = settingsWindow;
  const press = async (key: string) => {
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key });
      fireEvent.keyUp(document.activeElement!, { key });
    });
  };
  return {
    controller,
    store,
    load,
    notify,
    buffer,
    press,
    refreshHarness,
    async received(view: Settings["harness"]) {
      harness = view;
      await act(async () => {
        await store.refresh();
      });
    },
    async select(name: string) {
      act(() => screen.getByRole("button", { name }).focus());
    },
    async write(value: string) {
      act(() => screen.getByRole("button", { name: "リポジトリ" }).focus());
      await press("Enter");
      const input = screen.getByRole("textbox", { name: "リポジトリ" });
      await act(async () => {
        fireEvent.change(input, { target: { value } });
        fireEvent.keyDown(input, { key: "Enter" });
      });
    },
  };
}

describe("ハーネスの 2 行", () => {
  it("（US-086）ハーネスの行にリポジトリを書いて Enter を押すと保存し、読み直したハーネスの版の行に版とコミットが出る", async () => {
    const saved: (string | null)[] = [];
    const view = await renderHarness(async (repository) => {
      saved.push(repository);
    });
    const rows = (harness: string, version: string) => [
      `リポジトリ  ${harness}✎`,
      `ハーネスの版  ${version}`,
      "置き場所  未設定✎未設定 (DeepSeek Harness を選べません)",
      "改善  動かす毎日 04:00 (最終: まだありません)",
      "改善の AI  Claude Code⌄",
      "個人の指示のリポジトリ  未設定✎",
      "個人の指示の対象のパス  リポジトリ全体✎",
      "sukuna のプロジェクト  選ばない⌄",
      "自動バックアップ  毎日 03:00",
      "前回の保存  まだありません",
      "バックアップから復元する",
      "プレフィックス  Space",
      "変更した項目  0 件",
      "キーの割り当てを開く",
    ];
    expect(settingsRows()).toEqual(
      rows("未設定", "未設定 (端末の Claude Code と同じスキルを使う)"),
    );

    await view.write("skanehira/harness");

    expect(saved).toEqual(["skanehira/harness"]);
    await waitFor(() =>
      expect(settingsRows()).toEqual(
        rows("skanehira/harness", "0.1.0 (40c3e04、時刻1 から使用)  更新する"),
      ),
    );
  });

  it("ハーネスの行を空にして Enter を押すと、null を送って設定を外す", async () => {
    const saved: (string | null)[] = [];
    const view = await renderHarness(async (repository) => {
      saved.push(repository);
    });

    await view.write("");

    expect(saved).toEqual([null]);
  });

  it("書ける形に合わない値を送ると、応答のメッセージをエラーに出し、欄を書いているままにする", async () => {
    const message =
      "ハーネスのリポジトリは、owner/repo、git の URL、/ か ~/ で始まる絶対パスのどれかで書いてください。";
    const view = await renderHarness(() => Promise.reject(new Error(message)));

    await view.write("./harness");

    expect(view.notify).toHaveBeenCalledWith(message, "error");
    expect(screen.getByRole("textbox", { name: "リポジトリ" })).toHaveValue("./harness");
  });
});

describe("ハーネスの手動更新", () => {
  const button = () => screen.getByRole("button", { name: "ハーネスを更新する" });
  const updated = {
    ...ready,
    current: { ...ready.current, commit: "40c3e04f".padEnd(40, "1"), preparedAt: 2 },
  };

  it("（US-086）未設定の版の行では操作できず、設定すると Enter で同じ版を確認できる", async () => {
    const view = await renderHarness(async () => {});
    fireEvent.click(screen.getByText("ハーネスの版"));
    expect(screen.queryByRole("button", { name: "ハーネスを更新する" })).toBeNull();
    expect(view.refreshHarness).not.toHaveBeenCalled();
    await view.write(ready.repository);
    view.refreshHarness.mockResolvedValue(ready);
    await view.select("ハーネスを更新する");
    await view.press("Enter");

    expect(view.refreshHarness).toHaveBeenCalledExactlyOnceWith(ready.repository);
    expect(within(view.buffer()).getByRole("status").textContent).toBe("✓ すでに最新版です");
    expect(settingsRows().slice(1)).toEqual([
      "ハーネスの版  0.1.0 (40c3e04、時刻1 から使用)  更新する  ✓ すでに最新版です",
      "置き場所  未設定✎未設定 (DeepSeek Harness を選べません)",
      "改善  動かす毎日 04:00 (最終: まだありません)",
      "改善の AI  Claude Code⌄",
      "個人の指示のリポジトリ  未設定✎",
      "個人の指示の対象のパス  リポジトリ全体✎",
      "sukuna のプロジェクト  選ばない⌄",
      "自動バックアップ  毎日 03:00",
      "前回の保存  まだありません",
      "バックアップから復元する",
      "プレフィックス  Space",
      "変更した項目  0 件",
      "キーの割り当てを開く",
    ]);
  });

  it("（US-086）クリック後は更新ボタンにフォーカスを残し、配信だけでは完了にせず連打と Enter を抑える", async () => {
    let finish!: (value: Settings["harness"]) => void;
    const pending = new Promise<Settings["harness"]>((resolve) => {
      finish = resolve;
    });
    const view = await renderHarness(
      async () => {},
      ready,
      vi.fn(async () => pending),
    );
    const refresh = button();
    act(() => refresh.focus());
    fireEvent.click(refresh);
    expect(refresh).toHaveFocus();
    expect(screen.getByRole("button", { name: "ハーネスを更新中" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(settingsRows()[1]).toBe("ハーネスの版  0.1.0 (40c3e04、時刻1 から使用)  更新中…");
    fireEvent.click(refresh);
    await view.press("Enter");
    await view.received(updated);
    expect(within(view.buffer()).queryByRole("status")).toBeNull();
    expect(view.refreshHarness).toHaveBeenCalledTimes(1);

    await act(async () => finish(updated));
    expect(within(view.buffer()).getByRole("status").textContent).toBe("✓ 更新しました");
    await act(async () => {
      fireEvent.click(button(), { detail: 2 });
      fireEvent.doubleClick(button());
    });
    expect(view.refreshHarness).toHaveBeenCalledTimes(1);
  });

  it("ハーネスの編集中と保存中は取り直せず、保存後に操作できる", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const view = await renderHarness(async () => pending, ready);
    await view.select("リポジトリ");
    await view.press("Enter");
    const input = screen.getByRole("textbox", { name: "リポジトリ" });
    fireEvent.change(input, { target: { value: "/different" } });
    expect(button()).toBeDisabled();
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(button()).toBeDisabled();

    await act(async () => finish());
    expect(button()).toBeEnabled();
    expect(view.refreshHarness).not.toHaveBeenCalled();
  });

  function pendingSettings() {
    let resolve!: (value: Settings) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<Settings>((finish, fail) => {
      resolve = finish;
      reject = fail;
    });
    return { promise, resolve, reject };
  }

  it("保存後の読み直しが配信で置き換わったら、配信の設定が届くまでクリックと Enter を受け付けない", async () => {
    const view = await renderHarness(async () => {}, ready);
    const saved = pendingSettings();
    const broadcast = pendingSettings();
    view.load.mockReturnValueOnce(saved.promise).mockReturnValueOnce(broadcast.promise);
    await view.write("/other");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "リポジトリ" }), { key: "Escape" });
    view.store.refreshInBackground();
    await act(async () => saved.resolve({ ...settingsSeed, harness: ready }));

    expect(button()).toBeDisabled();
    fireEvent.click(button());
    await view.select("ハーネスを更新する");
    await view.press("Enter");
    expect(view.refreshHarness).not.toHaveBeenCalled();

    await act(async () => {
      broadcast.resolve({ ...settingsSeed, harness: { ...ready, repository: "/other" } });
    });
    expect(button()).toBeEnabled();
    await view.select("ハーネスを更新する");
    await view.press("Enter");
    expect(view.refreshHarness).toHaveBeenCalledExactlyOnceWith("/other");
  });

  it("（US-086）失敗したら前の版と理由を残し、取り直して初めて成功を表示する", async () => {
    const failed: Settings["harness"] = {
      ...ready,
      status: "failed",
      error: { message: "接続できません", at: 3 },
    };
    const view = await renderHarness(async () => {}, ready);
    view.refreshHarness.mockResolvedValueOnce(failed);
    await act(async () => {
      fireEvent.click(button());
      await view.received(failed);
    });
    expect(settingsRows()[1]).toBe(
      "ハーネスの版  0.1.0 (40c3e04)  更新する  取得に失敗: 接続できません (時刻3)",
    );
    await act(async () => {
      fireEvent.click(button());
      await view.received(ready);
    });
    expect(within(view.buffer()).getByRole("status").textContent).toBe("✓ すでに最新版です");
  });

  async function renderUpdatingApp(connected: boolean) {
    let finish!: (value: Settings["harness"]) => void;
    const pending = new Promise<Settings["harness"]>((resolve) => {
      finish = resolve;
    });
    const load = vi.fn(async (): Promise<Settings> => ({ ...settingsSeed, harness: ready }));
    const notify = vi.fn();
    const replace = vi.fn(async () => settingsSeed.keymap);
    const store = createSettingsStore(
      {
        load,
        replace,
        refreshHarness: async () => pending,
        saveDsh: async () => {},
        saveHarness: async () => {},
        saveImprovement: async () => {},
      },
      notify,
    );
    const navigation = createNavigation({ kind: "settings" }, () => {});
    const controller = new BufferController({
      navigate: navigation.navigate,
      keymap: store.keymap,
      notify: (message) => notify(new Error(message)),
    });
    const listeners = new Set<() => void>();
    const connection = {
      snapshot: () => connected,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const reconnect = () => {
      connected = true;
      listeners.forEach((listener) => listener());
      store.refreshInBackground();
    };
    await act(async () => {
      render(
        <App
          controller={controller}
          navigation={navigation}
          connection={connection}
          loadScreen={(route) =>
            loadSettingsScreen(route, controller, store, (time) => String(time))!
          }
        />,
      );
    });
    fireEvent.click(button());
    return { controller, load, finish, store, notify, replace, reconnect };
  }

  it("（US-086）手動更新の結果を確認する間にヘルプへ移ったら、確認の失敗を通知しない", async () => {
    const { controller, load, finish, notify } = await renderUpdatingApp(true);
    const confirmation = pendingSettings();
    load.mockClear().mockReturnValueOnce(confirmation.promise);
    await act(async () => finish(updated));
    expect(load).toHaveBeenCalledOnce();

    await act(async () => controller.navigate("/help"));
    expect(screen.getByRole("region", { name: "ヘルプ" })).toBeVisible();
    await act(async () => confirmation.reject(new Error("設定を読み込めませんでした。")));

    expect(notify).not.toHaveBeenCalled();
  });

  it("確認の途中で配信を受けてから設定を離れたら、配信の読み直しの失敗だけを一度通知する", async () => {
    const { controller, load, finish, store, notify } = await renderUpdatingApp(true);
    const confirmation = pendingSettings();
    const broadcast = pendingSettings();
    load.mockReturnValueOnce(confirmation.promise).mockReturnValueOnce(broadcast.promise);
    await act(async () => finish(updated));
    store.refreshInBackground();
    await act(async () => controller.navigate("/help"));

    const error = new Error("配信された設定を読み込めませんでした。");
    await act(async () => {
      broadcast.reject(error);
      confirmation.reject(new Error("古い確認の失敗"));
    });

    expect(notify).toHaveBeenCalledExactlyOnceWith(error);
  });

  it.each(["保存", "配信"])(
    "%sの読み直しを手動確認が引き継いでから設定を離れても、設定の失敗を一度だけ知らせる",
    async (source) => {
      const { controller, load, finish, store, notify } = await renderUpdatingApp(true);
      const earlier = pendingSettings();
      const latest = pendingSettings();
      load.mockClear().mockReturnValueOnce(earlier.promise).mockReturnValueOnce(latest.promise);
      await act(async () => {
        if (source === "保存") void store.saveHarness(ready.repository);
        else store.refreshInBackground();
      });
      await act(async () => finish(updated));
      await act(async () => controller.navigate("/help"));
      expect(load).toHaveBeenCalledTimes(2);
      expect(store.savingHarness()).toBe(source === "保存");

      const error = new Error("最新の設定を読み込めませんでした。");
      await act(async () => latest.reject(error));
      expect(store.savingHarness()).toBe(false);
      await act(async () => earlier.reject(new Error("古い失敗")));

      expect(notify).toHaveBeenCalledExactlyOnceWith(error);
    },
  );

  it.each(["配信", "手動確認"])(
    ":map の事前確認を%sが引き継いで失敗したら、割り当てを保存せず、操作ごとに一度だけ失敗を知らせる",
    async (source) => {
      const { controller, load, finish, store, notify, replace } = await renderUpdatingApp(true);
      const earlier = pendingSettings();
      const latest = pendingSettings();
      load.mockClear().mockReturnValueOnce(earlier.promise).mockReturnValueOnce(latest.promise);
      await act(async () => {
        void controller.command(":map zo open");
      });
      expect(load).toHaveBeenCalledOnce();
      if (source === "配信") store.refreshInBackground();
      else await act(async () => finish(updated));

      const error = new Error("設定を読み込めませんでした。");
      await act(async () => latest.reject(error));
      await act(async () => earlier.resolve(settingsSeed));

      expect(replace).not.toHaveBeenCalled();
      const manualFailure = new Error(
        "ハーネスの更新結果を確認できませんでした。設定を開き直してください。",
      );
      expect(notify.mock.calls).toEqual(source === "配信" ? [[error]] : [[manualFailure], [error]]);
    },
  );

  it("開き直しと配信の読み込みが残っていても、キー割り当て保存後の最新の設定をすぐ表示する", async () => {
    const { controller, load, finish, store, notify } = await renderUpdatingApp(true);
    const opening = pendingSettings();
    const broadcast = pendingSettings();
    load
      .mockReturnValueOnce(opening.promise)
      .mockReturnValueOnce(broadcast.promise)
      .mockResolvedValueOnce({ ...settingsSeed, harness: updated });
    await act(async () => controller.navigate("/settings"));
    store.refreshInBackground();
    await act(async () => {
      await store.keymap.replace([]);
      finish(updated);
    });
    expect(settingsRows()[1]).toBe("ハーネスの版  0.1.0 (40c3e04、2 から使用)  更新する");
    expect(button()).toBeEnabled();
    await act(async () => {
      opening.resolve({ ...settingsSeed, harness: ready });
      broadcast.reject(new Error("破棄した配信の失敗"));
    });
    expect(notify).not.toHaveBeenCalled();
  });

  it("切断中に設定を開き直すと前の版と失敗理由が見え、再接続で最新版だけが残る", async () => {
    const { controller, load, finish, reconnect } = await renderUpdatingApp(false);
    await act(async () => controller.navigate("/help"));
    load.mockRejectedValueOnce(new Error("通信失敗"));
    await act(async () => controller.navigate("/settings"));
    expect(screen.getByRole("alert").textContent).toBe("通信失敗");
    expect(settingsRows()[1]).toBe("ハーネスの版  0.1.0 (40c3e04、1 から使用)  更新する");

    load.mockResolvedValue({ ...settingsSeed, harness: updated });
    await act(async () => reconnect());
    await act(async () => finish(updated));

    expect(settingsRows()[1]).toBe("ハーネスの版  0.1.0 (40c3e04、2 から使用)  更新する");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("再読み込みの失敗後に手動更新を始めたら、再接続で読み込みエラーだけを消す", async () => {
    const { load, finish, reconnect } = await renderUpdatingApp(false);
    load.mockRejectedValueOnce(new Error("再読み込み失敗"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    });
    expect(screen.getByRole("alert").textContent).toBe("再読み込み失敗");
    fireEvent.click(button());
    load.mockResolvedValue({ ...settingsSeed, harness: updated });
    await act(async () => reconnect());

    expect(screen.getByRole("button", { name: "ハーネスを更新中" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.queryByRole("alert")).toBeNull();
    await act(async () => finish(updated));
    expect(within(settingsWindow()).getByRole("status").textContent).toBe("✓ 更新しました");
  });

  it("切断時の再読み込みで設定が取れなくても更新中の表示を消し、古い応答を無視する", async () => {
    const { load, finish } = await renderUpdatingApp(false);
    expect(screen.getByRole("button", { name: "ハーネスを更新中" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    load.mockRejectedValueOnce(new Error("再読み込み失敗"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "再読み込み" }));
    });

    expect(screen.getByText("再読み込み失敗")).toBeVisible();
    expect(button()).toBeEnabled();
    await act(async () => finish(ready));
    expect(settingsRows()[1]).toBe("ハーネスの版  0.1.0 (40c3e04、1 から使用)  更新する");
  });

  it("（US-086）手動更新中に設定を開き直したら、最新の版を読み、前の応答で完了を表示しない", async () => {
    const { controller, load, finish } = await renderUpdatingApp(true);
    load.mockResolvedValue({ ...settingsSeed, harness: updated });
    await act(async () => controller.navigate("/settings"));
    await act(async () => finish(updated));

    expect(button()).toBeEnabled();
    expect(settingsRows()[1]).toBe("ハーネスの版  0.1.0 (40c3e04、2 から使用)  更新する");
  });
});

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
        saveDsh: async () => {},
        saveHarness: async () => {},
        refreshHarness: async () => noHarness,
        saveImprovement: async () => {},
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
        flowPaused: false,
        runningAiCount: 0,
        lastRestore: null,
        push: { vapidPublicKey: null },
        dsh: { path: null, status: "none" as const, version: null },
        harness: noHarness,
        improvement: {
          enabled: true,
          agent: "claude",
          agentSaved: false,
          personalRepository: "",
          personalPaths: "",
          sukunaProject: null,
          state: {
            lastStartedAt: null,
            lastFinishedAt: null,
            lastKind: null,
            lastFullStartedAt: null,
            running: false,
            lastError: null,
            progress: null,
          },
        },
        backup: {
          schedule: "03:00",
          items: [],
          lastError: null,
          lastAt: Date.UTC(2026, 10, 26, 3),
        },
      }),
      replace: async (entries) => ({ version: 1, entries }),
      saveDsh: async () => {},
      saveHarness: async () => {},
      refreshHarness: async () => noHarness,
      saveImprovement: async () => {},
    });
    const controller = new BufferController({ keymap: store.keymap });
    const { container } = render(
      <Layout
        controller={controller}
        main={<SettingsPage store={store} formatTime={() => "11/26 03:00"} />}
      />,
    );
    await waitFor(() =>
      expect(settingsRows().slice(8, 10)).toEqual([
        "自動バックアップ  毎日 03:00",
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
        flowPaused: false,
        runningAiCount: 0,
        lastRestore: null,
        push: { vapidPublicKey: null },
        dsh: { path: null, status: "none" as const, version: null },
        harness: noHarness,
        improvement: {
          enabled: true,
          agent: "claude" as const,
          agentSaved: false,
          personalRepository: "",
          personalPaths: "",
          sukunaProject: null,
          state: {
            lastStartedAt: null,
            lastFinishedAt: null,
            lastKind: null,
            lastFullStartedAt: null,
            running: false,
            lastError: null,
            progress: null,
          },
        },
      }));
      const replace = vi.fn(async (entries: KeymapEntry[]) => {
        keymap = { version: 1, entries };
        return keymap;
      });
      const store = createSettingsStore({
        load,
        replace,
        saveDsh: async () => {},
        saveHarness: async () => {},
        refreshHarness: async () => noHarness,
        saveImprovement: async () => {},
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
        expect(settingsRows().slice(8, 10)).toEqual([
          "自動バックアップ  毎日 03:00",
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

it("キーの割り当てから設定に戻ると検索を終えて全体の呼び出しボタンに戻り、新しく設定を開くとリポジトリから始まる", async () => {
  const navigation = createNavigation({ kind: "settings" }, () => {});
  const controller = new BufferController({ url: "/settings", navigate: navigation.navigate });
  const store = createSettingsStore({
    load: async () => settingsSeed,
    replace: async (entries) => ({ version: 1, entries }),
    saveDsh: async () => {},
    saveHarness: async () => {},
    refreshHarness: async () => noHarness,
    saveImprovement: async () => {},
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
  expect(screen.getByRole("button", { name: "リポジトリ" })).toHaveFocus();
  act(() => stop());
});

it("プレフィックスが / なら設定の検索案内を外し、Tab で検索、ボタンの / m でツリーを開閉する", async () => {
  const view = await renderHarness(async () => {}, noHarness, undefined, {
    version: 1,
    leader: "/",
    entries: [],
  });
  const search = screen.getByRole("textbox", { name: "設定を検索" });
  const repository = screen.getByRole("button", { name: "リポジトリ" });
  expect(repository).toHaveFocus();
  expect(within(view.buffer()).queryByText("/", { selector: "kbd" })).toBeNull();
  act(() => screen.getByRole("tab", { name: "プロジェクト" }).focus());
  await view.press("Tab");
  expect(search).toHaveFocus();
  await view.press("Enter");
  expect(repository).toHaveFocus();
  await view.press("/");
  expect(repository).toHaveFocus();
  await view.press("m");
  expect(view.controller.snapshot().treeOpen).toBe(false);
  expect(screen.queryByText("ツリー")).toBeNull();
});

it("更新するボタンの名前は、ハーネス設定の有無と更新中の表示に応じて検索できる", async () => {
  let finish!: (view: Settings["harness"]) => void;
  const result = new Promise<Settings["harness"]>((resolve) => {
    finish = resolve;
  });
  const view = await renderHarness(
    async () => {},
    noHarness,
    vi.fn(async () => result),
  );
  await view.press("/");
  const search = screen.getByRole("textbox", { name: "設定を検索" });
  fireEvent.change(search, { target: { value: "ハーネスを更新する" } });
  expect(screen.getByText("一致する設定がありません。")).toBeVisible();
  await view.received(ready);
  fireEvent.click(screen.getByRole("button", { name: "ハーネスを更新する" }));
  expect(screen.getByText("一致する設定がありません。")).toBeVisible();
  fireEvent.change(search, { target: { value: "ハーネスを更新中" } });
  expect(screen.getByRole("button", { name: "ハーネスを更新中" })).toBeVisible();
  await act(async () => finish(ready));
});

it("同じ設定URLを開き直して別の項目へ移っても、前の履歴では元の項目へ戻る", async () => {
  const navigation = createNavigation({ kind: "settings" }, () => {});
  history.replaceState(null, "", "/settings");
  const { controller, dispose } = createBrowserController(window, navigation.open);
  const store = createSettingsStore({
    load: async () => settingsSeed,
    replace: async (entries) => ({ version: 1, entries }),
    saveDsh: async () => {},
    saveHarness: async () => {},
    refreshHarness: async () => noHarness,
    saveImprovement: async () => {},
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
    expect(screen.getByRole("button", { name: "リポジトリ" })).toHaveFocus();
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

it("リポジトリの保存中に別タブへ移っても、成功後に戻れば j で更新を選べる", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const view = await renderHarness(() => pending, ready);
  await view.write("testing/repo");
  const tab = screen.getByRole("tab", { name: "プロジェクト" });
  act(() => tab.focus());
  fireEvent.click(tab);
  await act(async () => finish());
  fireEvent.click(screen.getByRole("tab", { name: "全体" }));
  expect(screen.getByRole("button", { name: "リポジトリ" })).toHaveFocus();
  await view.press("j");
  expect(screen.getByRole("button", { name: "ハーネスを更新する" })).toHaveFocus();
});

it("操作名で絞った更新を Enter で実行しても同じボタンに留まり、検索語を変えると更新中の名前で絞る", async () => {
  let finish!: (value: Settings["harness"]) => void;
  const pending = new Promise<Settings["harness"]>((resolve) => {
    finish = resolve;
  });
  const view = await renderHarness(
    async () => {},
    ready,
    vi.fn(async () => pending),
  );
  await view.press("/");
  const search = screen.getByRole("textbox", { name: "設定を検索" });
  fireEvent.change(search, { target: { value: "更新する" } });
  await view.press("Enter");
  const button = screen.getByRole("button", { name: "ハーネスを更新する" });
  expect(button).toHaveFocus();
  await view.press("Enter");
  expect(button).toHaveFocus();
  expect(button).toHaveAccessibleName("ハーネスを更新中");
  expect(settingsRows()).toEqual(["ハーネスの版  0.1.0 (40c3e04、時刻1 から使用)  更新中…"]);
  await view.press("/");
  fireEvent.change(search, { target: { value: "ハーネスを更新する" } });
  expect(screen.getByText("一致する設定がありません。")).toBeVisible();
  await act(async () => finish(ready));
  expect(search).toHaveFocus();
  expect(screen.getByRole("button", { name: "ハーネスを更新する" })).toBeEnabled();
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
      refreshHarness: async () => noHarness,
      saveDsh: async () => {},
      saveHarness: async () => {},
      saveImprovement,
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

  it("改善の切り替えを押すと、止める値と、保存していない改善の AI の null を送る", async () => {
    const save = await renderImprovement();
    await act(async () => {
      fireEvent.click(screen.getByRole("switch", { name: "改善" }));
    });
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        enabled: false,
        agent: null,
        personalRepository: "",
        personalPaths: "",
        sukunaProject: null,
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
        agent: null,
        personalRepository: "",
        personalPaths: "",
        sukunaProject: null,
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
        agent: null,
        personalRepository: "",
        personalPaths: "agents/, docs/",
        sukunaProject: null,
      }),
    );
  });

  it("sukuna のプロジェクトで登録したプロジェクトを選ぶと、その ID を送る", async () => {
    const save = await renderImprovement({}, [{ id: "p-sukuna", name: "sukuna" }]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "sukuna のプロジェクト" }));
    });
    await act(async () => fireEvent.click(screen.getByRole("menuitemradio", { name: "sukuna" })));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        enabled: true,
        agent: null,
        personalRepository: "",
        personalPaths: "",
        sukunaProject: "p-sukuna",
      }),
    );
  });

  it("sukuna のプロジェクトで選ばないを選ぶと、null を送る", async () => {
    const save = await renderImprovement({ sukunaProject: "p-sukuna" }, [
      { id: "p-sukuna", name: "sukuna" },
    ]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "sukuna のプロジェクト" }));
    });
    await act(async () => fireEvent.click(screen.getByRole("menuitemradio", { name: "選ばない" })));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        enabled: true,
        agent: null,
        personalRepository: "",
        personalPaths: "",
        sukunaProject: null,
      }),
    );
  });

  it("sukuna のプロジェクトに選んだプロジェクトの登録を解除していれば、欄に選ばないと出る", async () => {
    await renderImprovement({ sukunaProject: "p-removed" }, [{ id: "p-sukuna", name: "sukuna" }]);
    expect(screen.getByRole("button", { name: "sukuna のプロジェクト" }).textContent).toBe(
      "選ばない⌄",
    );
  });

  it("sukuna のプロジェクトを選んであれば、ほかの行を保存するときもその値を送る", async () => {
    const save = await renderImprovement({ sukunaProject: "p-sukuna" });
    await act(async () => {
      fireEvent.click(screen.getByRole("switch", { name: "改善" }));
    });
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        enabled: false,
        agent: null,
        personalRepository: "",
        personalPaths: "",
        sukunaProject: "p-sukuna",
      }),
    );
  });

  it("改善の AI で Codex を選ぶと、Codex を送る", async () => {
    const save = await renderImprovement();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "改善の AI" }));
    });
    await act(async () => fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" })));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        enabled: true,
        agent: "codex",
        personalRepository: "",
        personalPaths: "",
        sukunaProject: null,
      }),
    );
  });

  it("改善の AI を保存してあれば、ほかの行を保存するときもその値を送る", async () => {
    const save = await renderImprovement({ agent: "codex", agentSaved: true });
    act(() => screen.getByRole("button", { name: "個人の指示のリポジトリ" }).focus());
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    });
    const input = screen.getByRole("textbox", { name: "個人の指示のリポジトリ" });
    await act(async () => {
      fireEvent.change(input, { target: { value: " ~/dotfiles " } });
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        enabled: true,
        agent: "codex",
        personalRepository: "~/dotfiles",
        personalPaths: "",
        sukunaProject: null,
      }),
    );
  });
});

it.each([
  { status: "ready", version: "1.2.3", text: "使える (1.2.3)" },
  {
    status: "not_built",
    version: null,
    text: "ビルドされていません。/dsh で pnpm run build を実行してください。",
  },
  { status: "missing", version: null, text: "見つかりません: /dsh" },
] as const)(
  "全体タブで DeepSeek Harness が $status のとき、置き場所と状態を示す",
  async ({ status, version, text }) => {
    await renderHarness(async () => {}, undefined, undefined, undefined, {
      path: "/dsh",
      status,
      version,
    });
    expect(screen.getByText(text).closest(".pr-row")?.textContent).toBe("置き場所  /dsh✎" + text);
  },
);
