import type { ColumnName } from "../../../../shared/inbox/schema";
import type { SettingsDependencies } from "../domain/ports";

export function saveBoardColumns(
  columns: ColumnName[],
  deps: Pick<SettingsDependencies, "putBoardColumns" | "registeredProjectIds" | "inboxChanged">,
): { columns: ColumnName[] } {
  deps.putBoardColumns(columns);
  deps.inboxChanged(deps.registeredProjectIds());
  return { columns };
}
