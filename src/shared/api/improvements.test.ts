import { expect, it } from "vite-plus/test";
import { applyImprovementsSchema } from "./improvements";

it("反映の要求は、変更の単位と改善案の commit の配列を受け付け、空の配列と形の違う項目を断る", () => {
  expect(
    applyImprovementsSchema.safeParse({
      items: [{ itemId: "i0", headCommit: "c" }],
      retryRunId: "r",
    }).success,
  ).toBe(true);
  expect(applyImprovementsSchema.safeParse({ items: [] }).success).toBe(false);
  expect(applyImprovementsSchema.safeParse({ items: [{ id: "i", headCommit: "c" }] }).success).toBe(
    false,
  );
  expect(
    applyImprovementsSchema.safeParse({ items: [{ itemId: "i", headCommit: "" }] }).success,
  ).toBe(false);
});
