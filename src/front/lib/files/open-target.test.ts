import { expect, test } from "vite-plus/test";
import { openTarget, type OpenRequest } from "./open-target";

const justShort = 40 - 1 / 16;

test.each<[string, OpenRequest, ReturnType<typeof openTarget>]>([
  [
    "会話の画面で横のファイルを出しているときは、幅に関わらず横のファイルを差し替える",
    { from: "conversation", sideOpen: true, mainWidth: 10 },
    "side",
  ],
  [
    "会話の画面で主のウィンドウがちょうど 40rem なら横に開く",
    { from: "conversation", sideOpen: false, mainWidth: 40 },
    "side",
  ],
  [
    "会話の画面で主のウィンドウが 1px 足りなければ、画面いっぱいに開いて幅が足りないことを知らせる",
    { from: "conversation", sideOpen: false, mainWidth: justShort },
    "narrow",
  ],
  [
    "会話の画面を開いたときに覚えた横のファイルは、40rem あれば横に開き直す",
    { from: "restore", sideOpen: false, mainWidth: 40 },
    "side",
  ],
  [
    "会話の画面を開いたときに 40rem に満たなければ、覚えた横のファイルを開かない",
    { from: "restore", sideOpen: false, mainWidth: justShort },
    "none",
  ],
  [
    "会話の画面の外 (ファイル・検索・差分・プロジェクトの画面) からは、幅があってもファイルの画面で開く",
    { from: "other", sideOpen: false, mainWidth: 80 },
    "screen",
  ],
])("%s", (_name, request, expected) => {
  expect(openTarget(request)).toBe(expected);
});
