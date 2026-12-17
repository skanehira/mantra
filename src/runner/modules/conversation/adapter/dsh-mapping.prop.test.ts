import { fc, it } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { mapTool, toolDiff } from "./dsh-mapping";

const lines = fc.array(fc.stringMatching(/^[a-zA-Z \d]*$/), { minLength: 1, maxLength: 20 });

it.prop([lines, lines, fc.string()])(
  "edit の差分は置換前の全行と置換後の全行をそれぞれ 1 行目から順に並べる",
  (before, after, path) => {
    const tool = mapTool("edit", {
      file_path: path,
      old_string: before.join("\n"),
      new_string: after.join("\n"),
      justification: "修正",
    });
    expect(toolDiff(tool)).toEqual({
      path,
      change: "update",
      hunks: [
        {
          old_start: 1,
          old_lines: before.length,
          new_start: 1,
          new_lines: after.length,
          lines: [...before.map((line) => "-" + line), ...after.map((line) => "+" + line)],
        },
      ],
    });
  },
);
