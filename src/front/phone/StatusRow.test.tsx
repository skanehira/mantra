import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vite-plus/test";
import { StatusRow } from "./StatusRow";

afterEach(() => cleanup());

it("サーバーにつながらないときは、出す値が無くても、状況の行に「つながりません」を出す", () => {
  render(<StatusRow connected={false} text="" />);

  expect(screen.getByRole("status", { name: "状況の行" }).textContent).toBe("つながりません");
});
