import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { StatusRow, StatusSheet } from "./StatusRow";

afterEach(() => cleanup());

it("サーバーにつながらないときは、出す値が無くても、状況の行に「つながりません」を出す", () => {
  render(<StatusRow connected={false} text="" />);

  expect(screen.getByRole("status", { name: "状況の行" }).textContent).toBe("つながりません");
});

it.each([
  {
    state: "値の行がある",
    elements: [{ name: "コンテキスト", value: "ctx:15%" }],
    text: "状況閉じるコンテキストctx:15%会話の設定",
  },
  {
    state: "値が 1 つも無い",
    elements: [],
    text: "状況閉じる出す値はまだありません会話の設定",
  },
])(
  "「状況」のシートは$stateときも末尾に「会話の設定」のボタンを置き、押すと開くよう知らせる",
  ({ elements, text }) => {
    const onOpenSettings = vi.fn();
    render(<StatusSheet elements={elements} onClose={() => {}} onOpenSettings={onOpenSettings} />);
    const dialog = screen.getByRole("dialog", { name: "状況" });

    fireEvent.click(within(dialog).getByRole("button", { name: "会話の設定" }));

    expect({ text: dialog.textContent, opened: onOpenSettings.mock.calls.length }).toEqual({
      text,
      opened: 1,
    });
  },
);
