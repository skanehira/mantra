import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { validateTitle } from "./title";

const characters = ["a", "決", "😀", " ", "　", "-", "「", "」"];

test.prop([
  fc
    .array(fc.constantFrom(...characters), { minLength: 1, maxLength: 100 })
    .map((picked) => picked.join(""))
    .filter((title) => title.trim() === title),
])(
  "前後に空白が無く、改行と制御文字を含まない 1〜100 文字の題名は、そのまま受け付けられる",
  (title) => {
    expect(validateTitle(title)).toEqual({ ok: true, title });
  },
);
