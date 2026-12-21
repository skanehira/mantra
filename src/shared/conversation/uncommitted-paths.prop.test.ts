import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { parseUncommittedPaths } from "./uncommitted-paths";

const path = fc.stringMatching(/^[a-zA-Z\d/_ .-]{1,20}$/);
const changed = fc
  .record({
    path,
    status: fc.constantFrom(" M", "??", "R ", " C"),
  })
  .chain((current) => fc.record({ source: path }).map(({ source }) => ({ ...current, source })));

test.prop([fc.array(changed, { minLength: 1, maxLength: 20 })])(
  "Git の状態ごとに報告されたパスを保ち、改名前のパスを別の変更に数えない",
  (changes) => {
    const tokens = changes.flatMap(({ path, status, source }) =>
      status.includes("R") || status.includes("C")
        ? [`${status} ${path}`, source]
        : [`${status} ${path}`],
    );
    expect(parseUncommittedPaths(tokens.join("\0") + "\0")).toEqual(
      [...new Set(changes.map(({ path }) => path))].sort(),
    );
  },
);
