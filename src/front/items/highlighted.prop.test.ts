import { fc, test } from "@fast-check/vitest";
import { cleanup, render } from "@testing-library/react";
import { expect } from "vite-plus/test";
import { highlighted } from "./highlighted";

const letters = fc.array(fc.constantFrom("I", "i", "İ", "\u0307", "未", "😀", "𐐀"));

test.prop([letters, fc.constantFrom("i", "\u0307")])(
  "小文字にした İ の一部に一致すると、原文の İ 全体とほかの一致をずらさずに強調する",
  (prefix, query) => {
    const chars = [...prefix, "İ", "I", "\u0307"];
    const text = chars.join("");
    const { container } = render(highlighted(text, query));
    try {
      expect(container.textContent).toBe(text);
      expect([...container.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(
        chars.filter((char) => char === "İ" || char.toLowerCase() === query),
      );
    } finally {
      cleanup();
    }
  },
);

test("小文字で隣り合う一致が原文の İ を共有しても、同じ文字は一度だけ描く", () => {
  const text = "i\u0307İi  末尾";
  const { container } = render(highlighted(text, "\u0307i"));
  expect(container.textContent).toBe(text);
  expect([...container.querySelectorAll("mark")].map((mark) => mark.textContent).join("")).toBe(
    "\u0307İi",
  );
});
