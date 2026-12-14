import { expect, it } from "vite-plus/test";
import { tabVisibility, watchVisibility } from "./visibility";

it("タブの見え方が変わるたびに、会話と通知の領域へ伝える", () => {
  const reported: [string, boolean][] = [];
  const tab: EventTarget & { visibilityState: DocumentVisibilityState } = Object.assign(
    new EventTarget(),
    { visibilityState: "hidden" as const },
  );
  const stop = watchVisibility(tab, {
    conversations: { visibility: (visible) => reported.push(["conversations", visible]) },
    notifications: { visibility: (visible) => reported.push(["notifications", visible]) },
  });
  tab.visibilityState = "visible";
  tab.dispatchEvent(new Event("visibilitychange"));
  stop();
  tab.dispatchEvent(new Event("visibilitychange"));
  expect(reported).toEqual([
    ["conversations", false],
    ["notifications", false],
    ["conversations", true],
    ["notifications", true],
  ]);
});

it("一覧の取得に渡すタブの見え方は、今の見え方を返し、購読を解くまで変わるたびに見え方を届ける", () => {
  const tab: EventTarget & { visibilityState: DocumentVisibilityState } = Object.assign(
    new EventTarget(),
    { visibilityState: "visible" as const },
  );
  const visibility = tabVisibility(tab);
  const reported: boolean[] = [];
  const stop = visibility.subscribe((visible) => reported.push(visible));
  tab.visibilityState = "hidden";
  tab.dispatchEvent(new Event("visibilitychange"));
  const whileHidden = visibility.visible();
  tab.visibilityState = "visible";
  tab.dispatchEvent(new Event("visibilitychange"));
  stop();
  tab.visibilityState = "hidden";
  tab.dispatchEvent(new Event("visibilitychange"));
  expect({ whileHidden, reported }).toEqual({ whileHidden: false, reported: [false, true] });
});
