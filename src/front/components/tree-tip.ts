const MARGIN = 8;
const GAP = 12;
const ARROW_INSET = 12;
const MIN_WIDTH_REM = 8;
const MAX_WIDTH_REM = 18;

export type TreeTipSpot = { left: number; top: number; arrow: number; width: number };

export function placeTreeTip({
  treeRight,
  buttonTop,
  buttonHeight,
  cardHeight,
  screenWidth,
  screenHeight,
  rem,
}: {
  treeRight: number;
  buttonTop: number;
  buttonHeight: number;
  cardHeight: number;
  screenWidth: number;
  screenHeight: number;
  rem: number;
}): TreeTipSpot {
  const left = treeRight + GAP;
  const width = Math.max(
    MIN_WIDTH_REM * rem,
    Math.min(MAX_WIDTH_REM * rem, screenWidth - MARGIN - left),
  );
  const center = buttonTop + buttonHeight / 2;
  const top = Math.max(
    MARGIN,
    Math.min(center - cardHeight / 2, screenHeight - MARGIN - cardHeight),
  );
  const offset = center - top;
  const arrow =
    offset < ARROW_INSET
      ? ARROW_INSET
      : offset > cardHeight - ARROW_INSET
        ? cardHeight - ARROW_INSET
        : offset;
  return { left, top, arrow, width };
}
