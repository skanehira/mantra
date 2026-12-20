import type { RefObject } from "react";
import { modeLabelText, type ModeLabelStatus } from "./mode-label";

export function ModeLabel({
  status,
  elementRef,
}: {
  status: ModeLabelStatus;
  elementRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <div
      ref={elementRef}
      role="status"
      aria-label="入力モード"
      className={`invisible pointer-events-none absolute z-10 rounded px-2 font-mono text-xs leading-4 font-bold text-ground shadow-lg whitespace-nowrap select-none ${status === "off" ? "bg-muted" : "bg-done"}`}
    >
      {modeLabelText(status)}
    </div>
  );
}
