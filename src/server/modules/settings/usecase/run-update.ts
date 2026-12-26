import type { UpdateResult } from "../../../../shared/settings/update-result";

export type UpdateFiles = {
  trackedChanges(): boolean;
  headIsAncestorOf(commit: string): boolean;
  mergeFastForward(target: string): boolean;
  resetHard(commit: string): boolean;
  installDist(): boolean;
  installNodeModules(): boolean;
  restoreOld(): void;
  removeNew(): void;
  removeOld(): void;
  writeFailure(result: UpdateResult): void;
};

export type RunUpdateDependencies = {
  files: UpdateFiles;
  from: string;
  target: string;
  now(): number;
};

export type RunUpdateResult = { ok: true } | { ok: false; reason: string };

export function runUpdate(deps: RunUpdateDependencies): RunUpdateResult {
  const { files, from, target } = deps;
  const failure = (reason: string, rollback: boolean): RunUpdateResult => {
    if (rollback) {
      files.resetHard(from);
      files.restoreOld();
      files.removeOld();
    }
    files.removeNew();
    files.writeFailure({ target, from, at: deps.now(), reason });
    return { ok: false, reason };
  };
  if (files.trackedChanges())
    return failure("追跡しているファイルに変更があるので、更新しません。", false);
  if (!files.headIsAncestorOf(target))
    return failure("HEAD が対象のコミットの祖先ではないので、更新しません。", false);
  if (!files.mergeFastForward(target))
    return failure("対象のコミットを fast-forward で取り込めませんでした。", true);
  if (!files.installDist()) return failure("新しい版の dist を入れ替えられませんでした。", true);
  if (!files.installNodeModules())
    return failure("新しい版の node_modules を入れ替えられませんでした。", true);
  files.removeNew();
  return { ok: true };
}
