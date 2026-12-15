import {
  improvementView,
  type ImprovementInput,
  type ImprovementView,
} from "../../../../shared/settings/improvement";
import type { SettingsDependencies } from "../domain/ports";

export function readImprovement(
  deps: Pick<SettingsDependencies, "readValues" | "activeProviders">,
): ImprovementView {
  return improvementView(deps.readValues(), deps.activeProviders());
}

export function saveImprovement(
  input: ImprovementInput,
  deps: Pick<
    SettingsDependencies,
    "putImprovement" | "changed" | "readValues" | "activeProviders" | "projectRegistered"
  >,
): { improvement: ImprovementView } | null {
  const chosen = input.sukunaProject;
  if (
    chosen !== null &&
    chosen !== readImprovement(deps).sukunaProject &&
    !deps.projectRegistered(chosen)
  )
    return null;
  deps.putImprovement(input);
  deps.changed();
  return { improvement: readImprovement(deps) };
}
