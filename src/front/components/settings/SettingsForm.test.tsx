import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { BufferController } from "../../buffer/controller";
import { Frame } from "../../buffer/Frame";
import { Layout } from "../../buffer/Layout";
import type { ProjectSection } from "./project-section";
import { SettingsForm, settingsPositionKey, type Group } from "./SettingsForm";

afterEach(cleanup);

const globalGroups: Group[] = [
  {
    heading: "ハーネス",
    description: "ハーネスの説明",
    rows: [
      {
        label: "更新",
        content: (
          <button type="button" data-focus="settings.harness">
            更新
          </button>
        ),
      },
    ],
  },
];
const projectGroups: Group[] = [
  {
    heading: "プロジェクト",
    description: "プロジェクトの説明",
    rows: [
      {
        label: "登録",
        content: (
          <button type="button" data-focus="settings.project.register">
            登録
          </button>
        ),
      },
    ],
  },
];
const section = (loading: boolean): ProjectSection => ({
  schedule: () => () => {},
  fields: {},
  notes: [],
  management: [],
  loading,
  startAtProject: false,
  waitingForProject: false,
  applyAllAction: "settings.agent.apply-to-all",
  applyAllLabel: "すべてのプロジェクトで全体の設定を使う",
});

it("背景の分割ウィンドウの設定画面は、マウント・タブの読み込み完了・欄へのフォーカスでもフォーカスを取らず、操作中の分割の active と mode を変えない", async () => {
  const controller = new BufferController({ url: "/" });
  await controller.openInNewSplit("vertical", "/settings?section=keymap", "none", "e2");
  controller.focusSplit("w1");
  controller.update({ active: "main", mode: "VISUAL" });
  const view = (loading: boolean) => (
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) =>
        id === "w1" ? (
          <Frame title="操作中" side="main">
            <div data-focus="other">操作中の画面</div>
          </Frame>
        ) : (
          <SettingsForm
            controller={controller}
            section={section(loading)}
            global={globalGroups}
            project={projectGroups}
            save={vi.fn()}
          />
        )
      }
    />
  );
  const { rerender } = render(view(true));
  const background = screen.getByRole("button", { name: "更新" }).closest<HTMLElement>(".pref")!;
  const state = () => ({
    split: controller.snapshot().splitId,
    active: controller.snapshot().active,
    mode: controller.snapshot().mode,
    inSettings: background.contains(document.activeElement),
  });
  const afterMount = state();
  fireEvent.click(screen.getByRole("tab", { name: "プロジェクト" }));
  rerender(view(false));
  const afterReady = state();
  const projectButton = screen.getByRole("button", { name: "登録" });
  act(() => projectButton.focus());
  const afterFocus = { ...state(), focused: document.activeElement === projectButton };
  expect({
    afterMount,
    afterReady,
    afterFocus,
    saved: controller.positions.position(settingsPositionKey("/settings?section=keymap", "e2"))?.id,
    otherKey: controller.positions.position("/:main:settings"),
  }).toEqual({
    afterMount: { split: "w1", active: "main", mode: "VISUAL", inSettings: false },
    afterReady: { split: "w1", active: "main", mode: "VISUAL", inSettings: false },
    afterFocus: {
      split: "w1",
      active: "main",
      mode: "VISUAL",
      inSettings: true,
      focused: true,
    },
    saved: "settings.project.register",
    otherKey: null,
  });
});

it("背景の分割ウィンドウの設定画面は、その分割の URL と entry でウィンドウを登録するので Ctrl+o の復元先に一致し、ジャンプ先の欄へフォーカスする", async () => {
  const controller = new BufferController({ url: "/" });
  await controller.openInNewSplit("vertical", "/settings?section=keymap", "none", "e2");
  controller.focusSplit("w1");
  render(
    <Layout
      controller={controller}
      main={null}
      renderSplit={(id) =>
        id === "w1" ? (
          <Frame title="操作中" side="main">
            <div data-focus="other">操作中の画面</div>
          </Frame>
        ) : (
          <SettingsForm
            controller={controller}
            section={section(false)}
            global={globalGroups}
            project={projectGroups}
            save={vi.fn()}
          />
        )
      }
    />,
  );
  controller.jumps.push({
    url: "/settings?section=keymap",
    entry: "e2",
    window: "main",
    id: "tab:project",
    line: 0,
    splitId: "w2",
  });
  act(() => {
    controller.focusSplit("w2");
  });
  await act(async () => {
    await controller.jumpBack();
  });
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "プロジェクト" }));
});
