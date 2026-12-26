import { describe, expect, it } from "vite-plus/test";
import { act, render, screen } from "@testing-library/react";
import { App } from "./App";
import { BufferController } from "./buffer/controller";
import { parseRoute, type Route } from "./lib/routes";
import { SWRConfig } from "swr";
import { itemTexts } from "./items/item-window.test-support";

function routeNavigation(initial: Route) {
  let current = initial;
  const listeners = new Set<() => void>();
  const set = (url: string) => {
    current = parseRoute(url);
    listeners.forEach((listener) => listener());
  };
  return {
    snapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reload: () => undefined,
    navigate: set,
    set,
  };
}

describe("App", () => {
  it("独自の見出しを持つ会話でも、切断時は表示済みの会話と再読み込みの案内を出す", async () => {
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <App
          connection={{ snapshot: () => false, subscribe: () => () => {} }}
          loadScreen={async () => ({
            kind: "ready",
            title: "会話",
            fullWindow: true,
            content: (
              <section aria-label="会話">
                <p>保存済みの会話</p>
              </section>
            ),
          })}
        />
      </SWRConfig>,
    );
    expect(await screen.findByText("保存済みの会話", { exact: true })).toBeInTheDocument();
    expect(screen.getByRole("alert").textContent).toBe(
      "サーバーにつながりません。最後に取得した内容を表示しています。",
    );
    expect(screen.getByRole("button", { name: "再読み込み" })).toBeEnabled();
  });
  it("会話を開いていない初期状態には、架空の会話や末尾の区画を足さない", () => {
    const { container } = render(<App />);

    expect(
      [...container.querySelectorAll<HTMLElement>('[role="listbox"]')].map((window) =>
        itemTexts(window).join("\n"),
      ),
    ).toEqual(["", "表示する項目はありません。"]);
    expect(container.querySelectorAll(".cm-editor")).toHaveLength(0);
  });

  it("分割が 2 つのとき、左のツリーの描画に操作中の分割ウィンドウの画面と開いているすべての分割ウィンドウの画面を渡す", async () => {
    const navigation = routeNavigation({ kind: "home" });
    const calls: { route: Route; routes?: readonly Route[] }[] = [];
    const controller = new BufferController({
      url: "/",
      navigate: navigation.navigate,
      replaceViewUrl: navigation.set,
    });
    render(
      <App
        controller={controller}
        navigation={navigation}
        renderTree={(route, routes) => {
          calls.push({ route, routes });
          return <div />;
        }}
      />,
    );
    await act(async () => {
      await controller.openInNewSplit("vertical", "/conversations/c2", "none");
    });
    const afterOpen = calls.at(-1);
    await act(async () => {
      controller.focusSplit("w1");
    });
    const afterFocusLeft = calls.at(-1);
    expect({ afterOpen, afterFocusLeft }).toEqual({
      afterOpen: {
        route: { kind: "conversation", id: "c2" },
        routes: [{ kind: "home" }, { kind: "conversation", id: "c2" }],
      },
      afterFocusLeft: {
        route: { kind: "home" },
        routes: [{ kind: "home" }, { kind: "conversation", id: "c2" }],
      },
    });
  });

  it("所属確認待ちの分割ウィンドウも URL の画面の項目に印を付け、確認の結果で画面が一覧に替われば印も移る", async () => {
    const navigation = routeNavigation({ kind: "conversation", id: "c1" });
    const calls: { route: Route; routes?: readonly Route[] }[] = [];
    let finish = () => {};
    const waiting = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const controller = new BufferController({
      url: "/conversations/c1",
      navigate: () => waiting,
      replaceViewUrl: navigation.set,
    });
    render(
      <App
        controller={controller}
        navigation={navigation}
        renderTree={(route, routes) => {
          calls.push({ route, routes });
          return <div />;
        }}
      />,
    );
    await act(async () => {
      void controller.openInNewSplit("vertical", "/conversations/c2", "none");
    });
    const during = calls.at(-1);
    await act(async () => {
      controller.setSplitUrlForConfirmation(controller.snapshot().splitId, "/");
      navigation.set("/");
    });
    await act(async () => {
      finish();
    });
    const after = calls.at(-1);
    expect({ during, after }).toEqual({
      during: {
        route: { kind: "conversation", id: "c2" },
        routes: [
          { kind: "conversation", id: "c1" },
          { kind: "conversation", id: "c2" },
        ],
      },
      after: {
        route: { kind: "home" },
        routes: [{ kind: "conversation", id: "c1" }, { kind: "home" }],
      },
    });
  });
});
