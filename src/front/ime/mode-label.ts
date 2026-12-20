export type ModeLabelStatus = "off" | "on" | "ascii";
export type ModeLabelRect = { left: number; top: number; right: number; bottom: number };
export type ModeLabelSize = { width: number; height: number };

const texts: Record<ModeLabelStatus, string> = { off: "直", on: "あ", ascii: "A" };
const gap = 4;
const margin = 4;

export function modeLabelText(status: ModeLabelStatus): string {
  return texts[status];
}

export function placeModeLabel(
  cursor: ModeLabelRect,
  frame: ModeLabelRect,
  label: ModeLabelSize,
): { left: number; top: number } {
  const left =
    cursor.right + gap + label.width <= frame.right - margin
      ? cursor.right + gap
      : cursor.left - gap - label.width >= frame.left + margin
        ? cursor.left - gap - label.width
        : frame.left + margin;
  const top =
    cursor.top - gap - label.height >= frame.top + margin
      ? cursor.top - gap - label.height
      : cursor.bottom + gap + label.height <= frame.bottom - margin
        ? cursor.bottom + gap
        : frame.top + margin;
  return { left, top };
}
