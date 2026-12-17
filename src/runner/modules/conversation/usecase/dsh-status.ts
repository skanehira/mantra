import { join } from "node:path";
import { noDsh, type DshStatus } from "../../../../shared/settings/settings-schema";
export function dshStatus(
  path: string | null,
  files: {
    directory(path: string): boolean;
    file(path: string): boolean;
    version(path: string): string | null;
  },
): DshStatus {
  if (!path) return noDsh;
  if (!files.directory(path)) return { path, status: "missing", version: null };
  const cli = join(path, "apps", "cli");
  if (!files.file(join(cli, "lib", "bin.js"))) return { path, status: "not_built", version: null };
  return { path, status: "ready", version: files.version(join(cli, "package.json")) };
}
