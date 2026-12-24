import { expect, it } from "vite-plus/test";
import { sectionDisplay, type SectionKind } from "./list-sections";

const hidden = { heading: false, rows: false, emptyNote: false, more: 0, count: 0 };
const shown = (count: number) => ({
  heading: true,
  rows: true,
  emptyNote: false,
  more: 0,
  count,
});
const collapsed = (count: number) => ({
  heading: true,
  rows: false,
  emptyNote: false,
  more: 0,
  count,
});

const cases: {
  kind: SectionKind;
  count: number;
  total?: number;
  collapsed: boolean;
  expected: ReturnType<typeof sectionDisplay>;
}[] = [
  {
    kind: "urgent",
    count: 0,
    collapsed: false,
    expected: { ...hidden, emptyNote: true },
  },
  { kind: "working", count: 0, collapsed: false, expected: hidden },
  { kind: "working", count: 2, collapsed: false, expected: shown(2) },
  { kind: "working", count: 2, collapsed: true, expected: collapsed(2) },
  { kind: "done", count: 0, total: 0, collapsed: false, expected: hidden },
  {
    kind: "done",
    count: 10,
    total: 13,
    collapsed: false,
    expected: { ...shown(13), more: 3 },
  },
  {
    kind: "done",
    count: 13,
    total: 13,
    collapsed: false,
    expected: shown(13),
  },
  {
    kind: "done",
    count: 10,
    total: 13,
    collapsed: true,
    expected: collapsed(13),
  },
];

it.each(cases)(
  "$kind のセクションは $count 件 (全体 $total 件)・畳み $collapsed のとき $expected を出す",
  ({ kind, count, total, collapsed: folded, expected }) => {
    expect(
      sectionDisplay(kind, {
        count,
        ...(total === undefined ? {} : { total }),
        collapsed: folded,
      }),
    ).toEqual(expected);
  },
);
