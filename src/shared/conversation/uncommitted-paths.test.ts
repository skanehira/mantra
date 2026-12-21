import { expect, it } from "vite-plus/test";
import { parseUncommittedPaths } from "./uncommitted-paths";

it("Git の NUL 区切りのパスを読み、改名先と空白を含むファイル名を返す", () => {
  const porcelain = "R  新しい 名前.txt\0旧名.txt\0?? src/a\nb.txt\0 M z.txt\0";
  expect(parseUncommittedPaths(porcelain)).toEqual(["src/a\nb.txt", "z.txt", "新しい 名前.txt"]);
  expect(parseUncommittedPaths("")).toEqual([]);
});
