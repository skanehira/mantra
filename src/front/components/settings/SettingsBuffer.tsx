import type { ColumnDef, LineInfo } from "../../buffer/line";
import { ItemWindow } from "../../items/ItemWindow";

export function SettingsBuffer({
  view,
  lines,
  columns,
  side = "main",
}: {
  view: "help" | "backups";
  side?: "main" | "right";
  lines: LineInfo[];
  columns: ColumnDef[];
}) {
  return (
    <ItemWindow side={side} viewName={view} lines={lines} columns={columns} onReady={() => {}} />
  );
}
