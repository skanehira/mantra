import { expect, it } from "vite-plus/test";
import { applyImprovementsSchema } from "./improvements";

const items = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ id: `i${index}`, headCommit: "c" }));

it.each([
  ["100 件", items(100), true],
  ["0 件", [], false],
  ["101 件", items(101), false],
  ["同じ改善案が 2 回現れる", [...items(2), { id: "i0", headCommit: "c" }], false],
  ["コミットが空", [{ id: "i0", headCommit: "" }], false],
])("まとめた反映の本文は、%s なら受け付けるかが表のとおりになる", (_name, input, accepted) => {
  expect(applyImprovementsSchema.safeParse({ items: input }).success).toBe(accepted);
});
