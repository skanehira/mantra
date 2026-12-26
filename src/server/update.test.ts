import { describe, expect, it } from "vite-plus/test";
import { resolveUpdateRepository } from "./update";

describe("更新の切り替えの処理のリポジトリのルート", () => {
  it("process.argv[2] が絶対パスならその値を使う", () => {
    expect(
      resolveUpdateRepository("/repo/.mantra-prod/dist/server/update.js", [
        "node",
        "/repo/.mantra-prod/dist/server/update.js",
        "/app",
      ])._unsafeUnwrap(),
    ).toBe("/app");
  });

  it.each([
    ["引数が無い", ["node", "/repo/dist/server/update.js"]],
    ["絶対パスでない", ["node", "/repo/dist/server/update.js", "relative/app"]],
  ] as const)(
    "既定の dist の配置で process.argv[2] が%sときは起動に使うファイルの 2 つ上のディレクトリを使う",
    (_, argv) => {
      expect(resolveUpdateRepository("/repo/dist/server/update.js", argv)._unsafeUnwrap()).toBe(
        "/repo",
      );
    },
  );

  it.each([
    ["引数が無い", ["node", "/repo/.mantra-prod/dist/server/update.js"]],
    ["絶対パスでない", ["node", "/repo/.mantra-prod/dist/server/update.js", "relative/app"]],
  ] as const)(
    ".mantra-prod の配置で process.argv[2] が%sときはリポジトリのルートを求められない理由を返す",
    (_, argv) => {
      expect(
        resolveUpdateRepository(
          "/repo/.mantra-prod/dist/server/update.js",
          argv,
        )._unsafeUnwrapErr(),
      ).toEqual({
        message:
          "リポジトリのルートを求められません。起動の引数でリポジトリのルートを指定してください。",
      });
    },
  );
});
