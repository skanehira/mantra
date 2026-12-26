import type { AutoUpdateInput } from "../../../../shared/settings/auto-update";
import type { SettingsDependencies } from "../domain/ports";

export function saveAutoUpdate(input: AutoUpdateInput, deps: SettingsDependencies) {
  deps.putAutoUpdateInterval(input.intervalMinutes);
  deps.changed();
  return { autoUpdate: { intervalMinutes: input.intervalMinutes } };
}
