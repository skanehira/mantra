const dailyFile = /^mantra-(\d{4}-\d{2}-\d{2})\.db(?:\.idx|\.zst)?$/;
const beforeRestoreFile = /^(before-restore-\d{8}-\d{6})\.db(?:\.zst)?$/;

export function backupFileId(name: string) {
  const daily = dailyFile.exec(name);
  if (daily) return { kind: "daily" as const, id: daily[1]! };
  const before = beforeRestoreFile.exec(name);
  if (before) return { kind: "before_restore" as const, id: before[1]! };
}

export function backupFileName(id: string): string | undefined {
  const name = id.startsWith("before-restore-") ? `${id}.db.zst` : `mantra-${id}.db.idx`;
  return backupFileId(name) ? name : undefined;
}

export function backupFileNames(id: string): string[] {
  if (backupFileName(id) === undefined) return [];
  if (id.startsWith("before-restore-")) return [`${id}.db.zst`, `${id}.db`];
  return [`mantra-${id}.db.idx`, `mantra-${id}.db.zst`, `mantra-${id}.db`];
}

const two = (n: number) => String(n).padStart(2, "0");

export function backupDay(date: Date): string {
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export function beforeRestoreName(date: Date): string {
  return `before-restore-${backupDay(date).replaceAll("-", "")}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}.db.zst`;
}
