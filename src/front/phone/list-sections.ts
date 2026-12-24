export type SectionKind = "urgent" | "working" | "merge" | "done";

export type SectionDisplay = {
  heading: boolean;
  rows: boolean;
  emptyNote: boolean;
  more: number;
  count: number;
};

function closedRemaining(total: number, shown: number): number {
  return Math.max(0, total - shown);
}

export function sectionDisplay(
  kind: SectionKind,
  { count, total = count, collapsed }: { count: number; total?: number; collapsed: boolean },
): SectionDisplay {
  if (kind === "done") {
    if (total === 0) return { heading: false, rows: false, emptyNote: false, more: 0, count: 0 };
    return {
      heading: true,
      rows: !collapsed,
      emptyNote: false,
      more: collapsed ? 0 : closedRemaining(total, count),
      count: total,
    };
  }
  if (count === 0) {
    return { heading: false, rows: false, emptyNote: kind === "urgent", more: 0, count: 0 };
  }
  return { heading: true, rows: !collapsed, emptyNote: false, more: 0, count };
}
