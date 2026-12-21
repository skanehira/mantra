import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { SkillCandidates } from "../../shared/api/skill-candidates";
import type { Settings } from "../../shared/settings/settings-schema";
import { BufferController } from "../buffer/controller";
import { Layout } from "../buffer/Layout";
import type { ProjectSection } from "../components/settings/project-section";
import { placeSkillCandidates } from "../components/settings/SettingsForm";
import type { ProjectSettingsApi } from "../lib/project-settings-api";
import { createSettingsStore } from "../lib/settings-store";
import { SettingsPage } from "./settings";

afterEach(() => cleanup());

const noHarness: Settings["harness"] = {
  repository: null,
  status: "none",
  current: null,
  error: null,
};

const baseSettings: Settings = {
  keymap: { version: 1, entries: [] },
  runningAiCount: 0,
  backup: { schedule: "03:00", lastAt: null, lastError: null, items: [] },
  lastRestore: null,
  push: { vapidPublicKey: null },
  defaultAgent: { agent: "claude", apiProvider: "default", model: null },
  implementationSkill: null,
  harness: noHarness,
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
      running: false,
      lastError: null,
      progress: null,
    },
  },
};

const allCandidates: SkillCandidates = {
  skills: [
    { name: "api-build", sources: ["project"] },
    { name: "dev-impl", sources: ["harness", "global"] },
    { name: "dev-spec", sources: ["harness", "project", "global"] },
  ],
  truncated: false,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function setup(
  options: {
    candidates?: () => Promise<SkillCandidates>;
    save?: (skill: string | null) => Promise<void>;
    initialSkill?: string | null;
    projectId?: string;
  } = {},
) {
  let currentSkill = options.initialSkill ?? null;
  const attempts: (string | null)[] = [];
  const skillCandidates = vi.fn(options.candidates ?? (async () => allCandidates));
  const models = vi.fn(async () => ({ models: [], apiProviders: [] }));
  const api = { skillCandidates, models } as unknown as ProjectSettingsApi;
  const section = {
    schedule: (callback: () => void, ms: number) => setTimeout(callback, ms),
    fields: Object.fromEntries(
      [
        "agent",
        "apiProvider",
        "model",
        "permissionMode",
        "name",
        "workspace",
        "path",
        "defaultBranch",
      ].map((id) => [
        id,
        { label: id, name: id, type: "text" as const, value: "", editable: false },
      ]),
    ),
    notes: [],
    management: [],
    loading: false,
    startAtProject: false,
    waitingForProject: false,
    applyAllAction: "",
    applyAllLabel: "",
    api,
    ...(options.projectId ? { project: { id: options.projectId } as never } : {}),
  } as unknown as ProjectSection;
  const store = createSettingsStore({
    load: async () => ({ ...baseSettings, implementationSkill: currentSkill }),
    replace: async (entries) => ({ version: 1, entries }),
    saveHarness: async () => {},
    refreshHarness: async () => noHarness,
    saveImprovement: async () => {},
    saveDefaultAgent: async () => {},
    saveImplementationSkill: async (skill) => {
      attempts.push(skill);
      if (options.save) await options.save(skill);
      else currentSkill = skill;
    },
  });
  await store.refresh();
  const notify = vi.fn();
  const controller = new BufferController({ keymap: store.keymap, notify });
  await act(async () => {
    render(
      <Layout
        controller={controller}
        tree={<p>ツリー</p>}
        main={
          <SettingsPage store={store} formatTime={(at) => `時刻${at}`} projectSection={section} />
        }
      />,
    );
  });
  return { store, attempts, skillCandidates, notify };
}

function openField(): HTMLInputElement {
  const button = screen.getByRole("button", { name: "実装スキル" });
  act(() => button.focus());
  fireEvent.keyDown(button, { key: "Enter" });
  fireEvent.keyUp(button, { key: "Enter" });
  return screen.getByRole("textbox", { name: "実装スキル" }) as HTMLInputElement;
}

function candidates() {
  return within(screen.getByRole("listbox", { name: "補完の候補の一覧" }))
    .getAllByRole("option")
    .map((option) => [...option.children].map((child) => child.textContent));
}

describe("実装スキル欄の補完の置き場所", () => {
  const overlay = { left: 0, top: 0, bottom: 900 };
  const visible = { top: 80, bottom: 860 };
  const field = { left: 655, top: 500, bottom: 533, width: 517 };

  it("幅は入力欄の幅に収め、左端を欄の左端に合わせ、下に収まるときは欄のすぐ下に出す", () => {
    expect(placeSkillCandidates({ field, visible, overlay })).toEqual({
      side: "below",
      top: 533,
      left: 655,
      width: 517,
    });
  });

  it("下に収まらないときは上に出し、欄の幅より広いときは 640px に抑える", () => {
    expect(
      placeSkillCandidates({
        field,
        visible: { top: 80, bottom: 800 },
        overlay,
      }),
    ).toEqual({ side: "above", bottom: 400, left: 655, width: 517 });
    expect(
      placeSkillCandidates({
        field: { ...field, left: 100, width: 800 },
        visible,
        overlay,
      }),
    ).toEqual({ side: "below", top: 533, left: 100, width: 640 });
  });

  it("欄が見える範囲より上にあるときは見える範囲の上端を欄の行とみなす", () => {
    expect(
      placeSkillCandidates({
        field: { ...field, top: 20, bottom: 53 },
        visible,
        overlay,
      }),
    ).toEqual({ side: "below", top: 80, left: 655, width: 517 });
  });
});

describe("設定の全体の実装スキル", () => {
  it("見出しと説明と行を並べ、値が未設定なら未設定と出す", async () => {
    await setup();
    expect(screen.getByRole("heading", { name: "設計から実装へ" })).toBeVisible();
    expect(
      screen.getByText("設計が終わったあと、別の会話で実装を始めるときに使うスキルです。"),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "実装スキル" }).textContent).toBe("未設定✎");
  });

  it("開いているプロジェクトの ID を渡して候補を取りに行き、読み込み中は案内を出す", async () => {
    const pending = deferred<SkillCandidates>();
    const f = await setup({ candidates: () => pending.promise, projectId: "p1" });
    const input = openField();
    expect(input).toHaveFocus();
    expect(f.skillCandidates).toHaveBeenCalledExactlyOnceWith("p1");
    expect(screen.getByLabelText("補完の候補").textContent).toBe("スキルを読み込んでいます…");
    await act(async () => pending.resolve(allCandidates));
    expect(candidates()).toEqual([
      ["api-build", "プロジェクト"],
      ["dev-impl", "ハーネス・グローバル"],
      ["dev-spec", "ハーネス・プロジェクト・グローバル"],
    ]);
  });

  it("プロジェクトが無いときはプロジェクトの ID を渡さない", async () => {
    const f = await setup();
    openField();
    expect(f.skillCandidates).toHaveBeenCalledExactlyOnceWith(undefined);
    await act(async () => {});
  });

  it("打った文字を含む候補に絞り、選んで Enter を押すとスキル名を入れてそのまま保存する", async () => {
    const f = await setup();
    const input = openField();
    await act(async () => {});
    fireEvent.change(input, { target: { value: "dev" } });
    await act(async () => {});
    expect(candidates()).toEqual([
      ["dev-impl", "ハーネス・グローバル"],
      ["dev-spec", "ハーネス・プロジェクト・グローバル"],
    ]);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await act(async () => {});
    const selected = screen
      .getByRole("listbox", { name: "補完の候補の一覧" })
      .querySelector('[aria-selected="true"]');
    expect(selected?.textContent).toContain("dev-spec");
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "実装スキル" })).toBeNull());
    expect(f.attempts).toEqual(["dev-spec"]);
    expect(screen.getByRole("button", { name: "実装スキル" }).textContent).toBe("dev-spec✎");
  });

  it("候補の行をクリックすると、そのスキル名を入れてそのまま保存する", async () => {
    const f = await setup();
    openField();
    await act(async () => {});
    const option = within(screen.getByRole("listbox", { name: "補完の候補の一覧" })).getAllByRole(
      "option",
    )[1]!;
    await act(async () => {
      fireEvent.mouseDown(option);
    });
    await waitFor(() => expect(f.attempts).toEqual(["dev-impl"]));
    expect(screen.getByRole("button", { name: "実装スキル" }).textContent).toBe("dev-impl✎");
  });

  it("候補が並んでいるときは Enter で候補を入れ、Esc で閉じてから Enter で手で書いた名前を保存する", async () => {
    const f = await setup();
    const input = openField();
    await act(async () => {});
    fireEvent.change(input, { target: { value: "dev" } });
    expect(f.attempts).toEqual([]);
    fireEvent.keyDown(input, { key: "Escape" });
    await act(async () => {});
    expect(screen.queryByLabelText("補完の候補")).toBeNull();
    expect(input).toHaveFocus();
    await act(async () => {
      input.setSelectionRange(0, 1);
      fireEvent.mouseUp(input);
    });
    expect(screen.queryByLabelText("補完の候補")).toBeNull();
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() => expect(f.attempts).toEqual(["dev"]));
  });

  it("Ctrl+e でも候補を閉じ、候補を入れずに打ち込んだ名前を Enter で保存できる。Esc を続けて押すと編集を取り消す", async () => {
    const f = await setup();
    const input = openField();
    await act(async () => {});
    fireEvent.change(input, { target: { value: "dev" } });
    fireEvent.keyDown(input, { key: "e", ctrlKey: true });
    await act(async () => {});
    expect(screen.queryByLabelText("補完の候補")).toBeNull();
    fireEvent.keyDown(input, { key: "Escape" });
    await act(async () => {});
    expect(screen.queryByRole("textbox", { name: "実装スキル" })).toBeNull();
    expect(f.attempts).toEqual([]);
    expect(screen.getByRole("button", { name: "実装スキル" })).toHaveFocus();
  });

  it("候補を入れて保存に失敗したら、入れた名前と入力欄を残してメッセージを出し、次に本文が変わるまで候補を出し直さない", async () => {
    const f = await setup({
      save: () =>
        Promise.reject(new Error("実装スキルには空白を含まない 1〜200 文字で指定してください。")),
    });
    const input = openField();
    await act(async () => {});
    fireEvent.change(input, { target: { value: "dev" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(f.attempts).toEqual(["dev-impl"]);
    expect(f.notify).toHaveBeenCalledWith(
      "実装スキルには空白を含まない 1〜200 文字で指定してください。",
      "error",
    );
    expect(input).toHaveValue("dev-impl");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByLabelText("補完の候補")).toBeNull();
    await act(async () => {
      input.setSelectionRange(0, 1);
      fireEvent.mouseUp(input);
    });
    expect(screen.queryByLabelText("補完の候補")).toBeNull();
    fireEvent.change(input, { target: { value: "dev-impl2" } });
    await act(async () => {});
    expect(screen.queryByLabelText("補完の候補")).toBeNull();
    fireEvent.change(input, { target: { value: "dev-imp" } });
    await act(async () => {});
    expect(candidates()).toEqual([["dev-impl", "ハーネス・グローバル"]]);
  });

  it("候補を読み込めないときは理由を出し、手で書いたスキル名を Enter で保存できる", async () => {
    const f = await setup({
      candidates: () => Promise.reject(new Error("サーバーにつながりません")),
    });
    const input = openField();
    await act(async () => {});
    expect(screen.getByLabelText("補完の候補").textContent).toBe(
      "スキルの一覧を読み込めませんでした: サーバーにつながりません",
    );
    fireEvent.change(input, { target: { value: "my-skill" } });
    await act(async () => {});
    expect(screen.getByLabelText("補完の候補").textContent).toBe(
      "スキルの一覧を読み込めませんでした: サーバーにつながりません",
    );
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() => expect(f.attempts).toEqual(["my-skill"]));
  });

  it("空にして保存すると null を送って未設定に戻す", async () => {
    const f = await setup({ initialSkill: "dev-impl" });
    const input = openField();
    expect(input).toHaveValue("dev-impl");
    await act(async () => {});
    fireEvent.change(input, { target: { value: "" } });
    await act(async () => {});
    fireEvent.keyDown(input, { key: "Escape" });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() => expect(f.attempts).toEqual([null]));
    expect(screen.getByRole("button", { name: "実装スキル" }).textContent).toBe("未設定✎");
  });

  it("候補が多いときは下の段に絞ったことを出す", async () => {
    await setup({
      candidates: async () => ({ ...allCandidates, truncated: true }),
    });
    openField();
    await act(async () => {});
    const window = screen.getByLabelText("補完の候補");
    expect(within(window).getByText("候補が多いため、先頭 1,000 件に絞りました")).toBeVisible();
  });

  it("候補が並んでいるときは Tab でも選んだ候補を入れて保存する", async () => {
    const f = await setup();
    const input = openField();
    await act(async () => {});
    fireEvent.change(input, { target: { value: "dev" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Tab" });
    });
    await waitFor(() => expect(f.attempts).toEqual(["dev-impl"]));
    expect(screen.getByRole("button", { name: "実装スキル" }).textContent).toBe("dev-impl✎");
  });

  it("かな漢字変換の確定の Enter では、保存も候補の挿入もしない", async () => {
    const f = await setup();
    const input = openField();
    await act(async () => {});
    fireEvent.change(input, { target: { value: "dev" } });
    fireEvent.compositionStart(input);
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(f.attempts).toEqual([]);
    expect(input).toHaveValue("dev");
    expect(screen.queryByLabelText("補完の候補")).toBeNull();
    fireEvent.compositionEnd(input);
    await act(async () => {});
    expect(candidates()).toEqual([
      ["dev-impl", "ハーネス・グローバル"],
      ["dev-spec", "ハーネス・プロジェクト・グローバル"],
    ]);
  });
});
