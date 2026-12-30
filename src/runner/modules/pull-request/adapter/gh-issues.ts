import type { GhRunner } from "../../../../shared/gh/gh-runner";
import type { GhIssues } from "../../../../shared/conversation/merge-approval";

export type { GhIssues };

export function createGhIssues(gh: GhRunner): GhIssues {
  return {
    async close(numbers, cwd, beforeClose) {
      const closed: number[] = [];
      const failed: number[] = [];
      for (const number of numbers) {
        beforeClose?.(number);
        try {
          const result = await gh.run(["issue", "close", String(number)], { cwd });
          if (result.exitCode === 0) closed.push(number);
          else failed.push(number);
        } catch {
          failed.push(number);
        }
      }
      return { closed, failed };
    },
  };
}
