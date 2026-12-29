import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { limitRemainingItems } from "./remaining-summary";

test.prop([
  fc.array(fc.integer(), { minLength: 1, maxLength: 100 }),
  fc.integer({ min: 1, max: 30 }),
])("上限内の項目は元の順で返し、続きの件数を返す", (items, limit) => {
  expect(limitRemainingItems(items, limit)).toEqual({
    items: items.slice(0, limit),
    more: items.slice(limit).length,
  });
});
