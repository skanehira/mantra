import { isAbsolute, join } from "node:path";
import type { SettingsDependencies } from "../domain/ports";

export async function saveDsh(path: string | null, deps: SettingsDependencies) {
  const input = path?.trim();
  const expanded =
    input === "~" || input?.startsWith("~/") ? join(deps.home(), input.slice(1)) : input;
  if (expanded && !isAbsolute(expanded)) return null;
  const finish = deps.stageDshPath(expanded || null);
  const result = await deps.dshStatus();
  finish(result.isOk());
  if (result.isOk()) deps.changed();
  return result;
}
