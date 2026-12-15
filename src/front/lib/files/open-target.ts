export const SIDE_MIN_MAIN_WIDTH = 40;

export type OpenRequest = {
  from: "conversation" | "restore" | "other";
  sideOpen: boolean;
  mainWidth: number;
};

export function openTarget({
  from,
  sideOpen,
  mainWidth,
}: OpenRequest): "side" | "narrow" | "none" | "screen" {
  if (from === "other") return "screen";
  if (sideOpen || mainWidth >= SIDE_MIN_MAIN_WIDTH) return "side";
  return from === "restore" ? "none" : "narrow";
}
