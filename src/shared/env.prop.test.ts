import { fc, test } from "@fast-check/vitest";
import { dirname, isAbsolute } from "node:path";
import { expect } from "vite-plus/test";
import { agentEnvironment, resolveRepositoryRoot } from "./env";

const appBin = "/app/node_modules/.bin";
const entry = fc.oneof(
  fc.constant(appBin),
  fc.constantFrom("/usr/bin", "/bin", "/other/node_modules/.bin", "/app/node_modules/.bin/"),
  fc.stringMatching(/^\/[a-z]{1,6}(\/[a-z.]{1,6}){0,2}$/),
);
const name = fc.stringMatching(/^[A-Z][A-Z_]{0,8}$/);

test.prop({
  path: fc.array(entry, { maxLength: 8 }),
  others: fc.dictionary(name, fc.string()),
  nodeEnv: fc.option(fc.constantFrom("production", "development")),
  port: fc.option(fc.constantFrom("5173", "4580")),
  buildOutDir: fc.option(fc.constantFrom(".mantra-prod/dist", "/tmp/out")),
})(
  "AI に渡す環境は、アプリの node_modules/.bin だけを PATH から外し、ほかの入口の順と、NODE_ENV と PORT と MANTRA_BUILD_OUT_DIR 以外の変数を保つ",
  ({ path, others, nodeEnv, port, buildOutDir }) => {
    const env = {
      ...others,
      PATH: path.join(":"),
      ...(nodeEnv === null ? {} : { NODE_ENV: nodeEnv }),
      ...(port === null ? {} : { PORT: port }),
      ...(buildOutDir === null ? {} : { MANTRA_BUILD_OUT_DIR: buildOutDir }),
    };
    const { NODE_ENV, PORT, MANTRA_BUILD_OUT_DIR, PATH, ...rest } = agentEnvironment(env, appBin);
    expect(NODE_ENV).toBeUndefined();
    expect(PORT).toBeUndefined();
    expect(MANTRA_BUILD_OUT_DIR).toBeUndefined();
    expect(PATH).toBe(path.filter((item) => item !== appBin).join(":"));
    const { NODE_ENV: _node, PORT: _port, PATH: _path, ...kept } = others;
    expect(rest).toEqual(kept);
  },
);

const segment = fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/);
const absolutePath = fc
  .array(segment, { minLength: 1, maxLength: 4 })
  .map((parts) => `/${parts.join("/")}`);
const entryPath = fc.oneof(
  absolutePath.map((base) => `${base}/dist/server/update.js`),
  absolutePath.map((base) => `${base}/.mantra-prod/dist/server/update.js`),
);
const relativeArgument = fc.stringMatching(/^[a-z][a-z0-9./-]{0,12}$/);

test.prop({
  entryPath,
  absoluteArgument: fc.option(absolutePath),
  relativeArgument: fc.option(relativeArgument),
})(
  "リポジトリのルートは絶対パスの引数を優先し、引数が無いか相対パスのときは .mantra-prod の下の配置なら失敗し、そうでなければ起動に使うファイルの 2 つ上のディレクトリになる",
  ({ entryPath, absoluteArgument, relativeArgument }) => {
    const argument = absoluteArgument ?? relativeArgument ?? undefined;
    const result = resolveRepositoryRoot(entryPath, argument);
    if (argument !== undefined && isAbsolute(argument)) {
      expect(result._unsafeUnwrap()).toBe(argument);
    } else if (entryPath.split("/").includes(".mantra-prod")) {
      expect(result.isErr()).toBe(true);
    } else {
      expect(result._unsafeUnwrap()).toBe(dirname(dirname(dirname(entryPath))));
    }
  },
);
