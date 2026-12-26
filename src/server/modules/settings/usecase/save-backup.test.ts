import { describe, expect, it } from "vite-plus/test";
import { saveBackup } from "./save-backup";

describe("保存する日数の保存", () => {
  it("保存は成功して片付けが失敗したら、保存した値を返し、失敗をログに渡す", async () => {
    const calls: unknown[] = [];
    const failure = new Error("バックアップのロックを 10 秒待っても取れませんでした");
    const result = await saveBackup(
      { retentionDays: 7 },
      {
        putBackupRetention: (days) => calls.push(["putBackupRetention", days]),
        changed: () => calls.push(["changed"]),
        cleanupBackups: async (days) => {
          calls.push(["cleanupBackups", days]);
          throw failure;
        },
        logBackupCleanupFailure: (error) => calls.push(["logBackupCleanupFailure", error]),
      },
    );
    expect(result).toEqual({ retentionDays: 7 });
    expect(calls).toEqual([
      ["putBackupRetention", 7],
      ["changed"],
      ["cleanupBackups", 7],
      ["logBackupCleanupFailure", failure],
    ]);
  });
});
