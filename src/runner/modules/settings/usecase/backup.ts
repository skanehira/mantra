import { backupDay } from "../../../../shared/settings/backup-paths";
import type { Clock } from "../../conversation/domain/clock";

type BackupFiles = {
  prepare(): void;
  newest(): { id: string; name: string; writtenAt: number } | undefined;
  write(day: string): Promise<void>;
  prune(retentionDays: number): Promise<void>;
  retentionDays(): number;
  record(at: number, error: string | null): void;
};

const dayMs = 86_400_000;

function nextBackupAt(at: number, includeCurrent: boolean): number {
  const next = new Date(at);
  next.setHours(3, 0, 0, 0);
  if (next.getTime() < at || (!includeCurrent && next.getTime() === at))
    next.setDate(next.getDate() + 1);
  return next.getTime();
}

export function startBackup(
  files: BackupFiles,
  clock: Clock,
  {
    startedAt = clock.now(),
    failure = () => {},
    cleanupFailure = failure,
  }: {
    startedAt?: number;
    failure?: (error: unknown) => void;
    cleanupFailure?: (error: unknown) => void;
  } = {},
) {
  let cancel = () => {};
  let stopped = false;
  let active = false;
  let pending: Promise<void>;
  const firstDueAt = nextBackupAt(startedAt, true);
  const take = async (at = clock.now()) => {
    let message: string | null = null;
    active = true;
    try {
      await files.write(backupDay(new Date(at)));
    } catch (error) {
      message = error instanceof Error ? error.message : "バックアップを保存できませんでした。";
      failure(error);
    } finally {
      active = false;
    }
    files.record(at, message);
  };
  const schedule = (due?: number) => {
    if (stopped) return;
    const now = clock.now();
    const next = due ?? nextBackupAt(now, false);
    cancel = clock.setTimeout(
      () => {
        pending = take().catch(failure).finally(schedule);
        return pending;
      },
      Math.max(0, next - now),
    );
  };
  let firstTimer: number | undefined;
  pending = Promise.resolve()
    .then(async () => {
      if (stopped) return;
      files.prepare();
      const latest = files.newest();
      const at = clock.now();
      if (at < firstDueAt) firstTimer = firstDueAt;
      const today = backupDay(new Date(at));
      const takeNow =
        !latest ||
        at - latest.writtenAt > dayMs ||
        (firstDueAt <= at && (latest.id !== today || latest.writtenAt < firstDueAt));
      if (takeNow) await take(at);
      else
        try {
          await files.prune(files.retentionDays());
        } catch (error) {
          cleanupFailure(error);
        }
    })
    .catch(failure)
    .finally(() => schedule(firstTimer));
  return {
    ready: pending,
    busy: () => active,
    async stop() {
      stopped = true;
      cancel();
      await pending;
    },
  };
}
