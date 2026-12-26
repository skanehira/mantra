import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { compactToolInput } from "./tool-input";

const bash = fc.record({
  command: fc.string({ maxLength: 200 }),
  description: fc.option(fc.string({ maxLength: 100 }), { nil: undefined }),
  run_in_background: fc.option(fc.boolean(), { nil: undefined }),
  timeout: fc.option(fc.integer({ min: 0, max: 600000 }), { nil: undefined }),
});

test.prop([bash])("Bash の入力を縮めた結果はもう一度縮めても変わらない", (input) => {
  const compact = compactToolInput("Bash", input);
  expect(compactToolInput("Bash", compact)).toEqual(compact);
  const value = compact as { command: string; description?: string; run_in_background?: boolean };
  if (input.run_in_background === true) expect(value.command).toBe(input.command);
  else expect(value.command).toBe(input.command.split(/\r?\n/)[0] ?? "");
  expect(value.description).toBe(input.description);
  expect("timeout" in value).toBe(false);
});

const path = fc.string({ minLength: 1, maxLength: 80 });

test.prop([fc.constantFrom("Edit", "Write"), path, fc.string({ maxLength: 200 })])(
  "Edit と Write の入力を縮めると file_path だけが残る",
  (name, filePath, text) => {
    const compact = compactToolInput(name, {
      file_path: filePath,
      old_string: text,
      new_string: text,
      content: text,
    });
    expect(compact).toEqual({ file_path: filePath });
  },
);
