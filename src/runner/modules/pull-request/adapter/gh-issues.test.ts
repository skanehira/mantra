import { describe, expect, it } from "vite-plus/test";
import { ScriptedGh } from "../../../../shared/gh/scripted-gh";
import { createGhIssues } from "./gh-issues";

describe("issue を閉じる", () => {
  it("番号ごとに閉じる直前に知らせ、閉じられた番号と閉じられなかった番号を分けて返す", async () => {
    const gh = new ScriptedGh({
      responses: [
        { match: "^issue close 12$", stdout: "", exit_code: 0 },
        { match: "^issue close 13$", stdout: "", stderr: "not found", exit_code: 1 },
      ],
      fallback: { stdout: "", stderr: "unexpected", exit_code: 1 },
    });
    const notifiedAt: number[] = [];
    const closed = await createGhIssues(gh).close([12, 13], "/repo", () => {
      notifiedAt.push(gh.calls.length);
    });
    expect({
      closed,
      notifiedAt,
      calls: gh.calls.map((call) => call.args.join(" ")),
    }).toEqual({
      closed: { closed: [12], failed: [13] },
      notifiedAt: [0, 1],
      calls: ["issue close 12", "issue close 13"],
    });
  });
});
