import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vite-plus/test";
import { registerStatusCommand } from "../lib/conversation/status-command";
import { BufferController } from "./controller";
import { CommandLine } from "./CommandLine";

describe("コマンドの履歴", () => {
  it.each(
    [false, true].flatMap((history) => ["ArrowUp", "ArrowDown"].map((key) => ({ history, key }))),
  )("履歴 $history の最初の $key と履歴往復で打ちかけを保つ", ({ history, key }) => {
    const controller = new BufferController();
    if (history) controller.positions.addCommand("home");
    render(<CommandLine controller={controller} initial="" />);
    const input = screen.getByRole("textbox", { name: "コマンド" });
    fireEvent.change(input, { target: { value: "project new" } });
    fireEvent.keyDown(input, { key });
    expect(input).toHaveValue(history && key === "ArrowUp" ? "home" : "project new");
    if (history) {
      fireEvent.keyDown(input, { key: "ArrowUp" });
      fireEvent.keyDown(input, { key: "ArrowUp" });
      expect(input).toHaveValue("home");
      fireEvent.keyDown(input, { key: "ArrowDown" });
      expect(input).toHaveValue("project new");
      fireEvent.change(input, { target: { value: "project other" } });
      fireEvent.keyDown(input, { key: "ArrowUp" });
      expect(input).toHaveValue("home");
      fireEvent.keyDown(input, { key: "ArrowDown" });
      expect(input).toHaveValue("project other");
    }
  });
});

function statusCommandLine() {
  const notices: string[] = [];
  const controller = new BufferController({
    url: "/conversations/c",
    notify: (message) => notices.push(message),
  });
  controller.registerWindow("main", {
    view: "conversation",
    name: "会話",
    posKey: "c",
    url: "/conversations/c",
    lines: () => [],
    position: () => ({ line: 0, column: 0, topLine: 0 }),
    place: () => {},
    focus: () => {},
    scrollCursor: () => {},
  });
  controller.update({ active: "main" });
  const setStatus = vi.fn(async (_id: string, status: string) => ({ status }));
  registerStatusCommand({
    controller,
    setStatus,
    lookup: { card: () => undefined, treeItem: () => undefined },
  });
  controller.openCommand();
  render(<CommandLine controller={controller} initial="" />);
  const input = screen.getByRole("textbox", { name: "コマンド" });
  return { controller, input, setStatus, notices };
}

const candidates = () => screen.queryByRole("listbox", { name: "補完の候補の一覧" });
const selectedOption = () => screen.getByRole("option", { selected: true });

describe(":status の引数の補完", () => {
  it("`:status ` のあとに文字を打つと、候補のウィンドウに値とカラムの名前が表の順に並ぶ", () => {
    const { input } = statusCommandLine();
    fireEvent.change(input, { target: { value: "status " } });
    expect(
      within(candidates()!)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "reply応答",
      "design設計",
      "design_review設計",
      "implement実装",
      "impl_review実装",
      "pendingペンディング",
      "done完了",
    ]);
    expect(screen.getByText(/Ctrl\+n Ctrl\+p 選ぶ/).textContent).toBe(
      "Ctrl+n Ctrl+p 選ぶ　Tab 入れる　Enter 実行　Esc 閉じる",
    );
    expect(screen.queryByText(/Esc やめる/)).toBeNull();
  });

  it("打つた文字で候補を絞り、当てはまる候補が 0 件ならウィンドウを出さない", () => {
    const { input } = statusCommandLine();
    fireEvent.change(input, { target: { value: "status rev" } });
    expect(
      within(candidates()!)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["design_review設計", "impl_review実装"]);
    fireEvent.change(input, { target: { value: "status zzz" } });
    expect(candidates()).toBeNull();
    expect(screen.getByText(/Esc やめる/).textContent).toBe("Enter 実行　Esc やめる　:h ヘルプ");
  });

  it("Ctrl+n / Ctrl+p で候補を選び、Tab で値を引数に入れてウィンドウを閉じる", () => {
    const { controller, input } = statusCommandLine();
    fireEvent.change(input, { target: { value: "status " } });
    expect(selectedOption().textContent).toBe("reply応答");
    fireEvent.keyDown(input, { key: "n", ctrlKey: true });
    expect(selectedOption().textContent).toBe("design設計");
    fireEvent.keyDown(input, { key: "p", ctrlKey: true });
    fireEvent.keyDown(input, { key: "p", ctrlKey: true });
    expect(selectedOption().textContent).toBe("done完了");

    fireEvent.keyDown(input, { key: "n", ctrlKey: true });
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveValue("status reply");
    expect(candidates()).toBeNull();
    expect(controller.snapshot().command).not.toBeNull();
  });

  it("候補を選んで Enter を押すと、選んだ値を引数に入れてコマンドを実行する", async () => {
    const { controller, input, setStatus, notices } = statusCommandLine();
    fireEvent.change(input, { target: { value: "status " } });
    fireEvent.keyDown(input, { key: "n", ctrlKey: true });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(setStatus).toHaveBeenCalledWith("c", "design"));
    expect(controller.snapshot().command).toBeNull();
    expect(notices).toEqual(["ステータスを設計にしました"]);
  });

  it("Esc でまずウィンドウを閉じ、もう一度 Esc でコマンド行をやめる", () => {
    const { controller, input } = statusCommandLine();
    fireEvent.change(input, { target: { value: "status p" } });
    expect(candidates()).not.toBeNull();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(candidates()).toBeNull();
    expect(controller.snapshot().command).not.toBeNull();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(controller.snapshot().command).toBeNull();
  });

  it("Ctrl+e で値を入れずにウィンドウを閉じ、入力が変わるまで出し直さない", () => {
    const { input } = statusCommandLine();
    fireEvent.change(input, { target: { value: "status p" } });
    fireEvent.keyDown(input, { key: "e", ctrlKey: true });
    expect(candidates()).toBeNull();
    expect(input).toHaveValue("status p");
    fireEvent.change(input, { target: { value: "status pe" } });
    expect(candidates()).not.toBeNull();
  });
});
