import { expect, it } from "vite-plus/test";
import { openTarget } from "./open-target";

it.each([
  { reason: "thread", url: "/conversations/c1", sheet: "threads" },
  { reason: "working", url: "/conversations/c1?tail=1", sheet: null },
  { reason: "question", url: "/conversations/c1", sheet: null },
] as const)("理由 $reason の行を押すと $url を開く", ({ reason, url, sheet }) => {
  expect(openTarget({ id: "c1", reason })).toEqual({ url, sheet });
});
