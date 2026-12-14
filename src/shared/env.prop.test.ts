import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { agentEnvironment } from "./env";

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
})(
  "AI に渡す環境は、アプリの node_modules/.bin だけを PATH から外し、ほかの入口の順と、NODE_ENV と PORT 以外の変数を保つ",
  ({ path, others, nodeEnv, port }) => {
    const env = {
      ...others,
      PATH: path.join(":"),
      ...(nodeEnv === null ? {} : { NODE_ENV: nodeEnv }),
      ...(port === null ? {} : { PORT: port }),
    };
    const { NODE_ENV, PORT, PATH, ...rest } = agentEnvironment(env, appBin);
    expect(NODE_ENV).toBeUndefined();
    expect(PORT).toBeUndefined();
    expect(PATH).toBe(path.filter((item) => item !== appBin).join(":"));
    const { NODE_ENV: _node, PORT: _port, PATH: _path, ...kept } = others;
    expect(rest).toEqual(kept);
  },
);
