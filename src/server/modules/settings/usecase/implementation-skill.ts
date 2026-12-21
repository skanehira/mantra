import type { SettingsDependencies } from "../domain/ports";

export function saveImplementationSkill(
  skill: string | null,
  deps: Pick<SettingsDependencies, "putImplementationSkill" | "changed">,
): { implementationSkill: string | null } {
  deps.putImplementationSkill(skill);
  deps.changed();
  return { implementationSkill: skill };
}
