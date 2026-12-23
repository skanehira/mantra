export type StatsArea = "conditions" | "table" | "side";
export type StatsMenu = {
  field: number;
  cursor: number;
  digits: string;
  picked: readonly string[] | null;
};
export type StatsKeyState = {
  area: StatsArea;
  field: number;
  row: number;
  side: number;
  menu: StatsMenu | null;
  g: boolean;
};
export type StatsField = {
  options: readonly string[];
  current: number;
  picked?: readonly string[];
};
export type StatsKeyContext = { rows: number; sides: number; fields: readonly StatsField[] };
export type StatsKeyEffect =
  | { type: "condition"; field: number; value: string }
  | { type: "workspaces"; ids: readonly string[] }
  | { type: "open"; index: number }
  | { type: "scroll"; direction: 1 | -1 }
  | { type: "reload" }
  | { type: "aggregate" };

export const initialStatsKeys: StatsKeyState = {
  area: "table",
  field: 0,
  row: 0,
  side: 0,
  menu: null,
  g: false,
};

const areas: StatsArea[] = ["conditions", "table", "side"];
const clamp = (value: number, count: number) => Math.max(0, Math.min(count - 1, value));

function moveCursor(current: number, count: number, key: string, g: boolean) {
  if (key === "j" || key === "<Down>") return { index: clamp(current + 1, count), g: false };
  if (key === "k" || key === "<Up>") return { index: clamp(current - 1, count), g: false };
  if (key === "G") return { index: Math.max(0, count - 1), g: false };
  if (key === "g") return g ? { index: 0, g: false } : { index: current, g: true };
  return null;
}

export type RowBox = { top: number; bottom: number };

export function visibleRow(current: number, rows: readonly RowBox[], view: RowBox): number {
  const inside = (box: RowBox) => box.top >= view.top && box.bottom <= view.bottom;
  const box = rows[current];
  if (!box || inside(box)) return current;
  const shown = rows.flatMap((row, index) => (inside(row) ? [index] : []));
  if (!shown.length) return current;
  return box.top < view.top ? shown[0]! : shown.at(-1)!;
}

export function toggleWorkspace(picked: readonly string[], id: string): readonly string[] {
  if (!picked.includes(id)) return [...picked, id];
  return picked.length === 1 ? picked : picked.filter((value) => value !== id);
}

type Result = { state: StatsKeyState; effects: StatsKeyEffect[]; handled: boolean };

function menuKey(state: StatsKeyState, menu: StatsMenu, key: string, field: StatsField): Result {
  const done = (effects: StatsKeyEffect[] = []) => ({
    state: { ...state, menu: null },
    effects,
    handled: true,
  });
  const keep = (next: Partial<StatsMenu>) => ({
    state: { ...state, menu: { ...menu, ...next } },
    effects: [],
    handled: true,
  });
  const count = field.options.length;
  if (key === "<Esc>") return done();
  if (/^[0-9]$/.test(key)) return keep({ digits: menu.digits + key });
  const moved = moveCursor(menu.cursor, count, key, state.g);
  if (moved)
    return {
      ...keep({ cursor: moved.index, digits: "" }),
      state: { ...state, g: moved.g, menu: { ...menu, cursor: moved.index, digits: "" } },
    };
  const numbered = menu.digits ? Number(menu.digits) - 1 : null;
  const target = numbered !== null && numbered >= 0 && numbered < count ? numbered : null;
  if (menu.picked) {
    if (key === "<Space>" || (key === "<CR>" && target !== null)) {
      const index = key === "<Space>" ? menu.cursor : target!;
      const id = field.options[index];
      if (id === undefined) return keep({ digits: "" });
      return keep({
        picked: toggleWorkspace(menu.picked, id),
        cursor: index,
        digits: "",
      });
    }
    if (key === "<CR>") {
      const before = field.picked ?? [];
      const changed =
        before.length !== menu.picked.length || before.some((id) => !menu.picked!.includes(id));
      return done(changed ? [{ type: "workspaces", ids: menu.picked }] : []);
    }
    return keep({});
  }
  if (key === "<CR>") {
    const index = target ?? menu.cursor;
    return done(
      index === field.current
        ? []
        : [{ type: "condition", field: menu.field, value: field.options[index]! }],
    );
  }
  return keep({});
}

export function statsKey(state: StatsKeyState, key: string, context: StatsKeyContext): Result {
  const next = (changes: Partial<StatsKeyState>, effects: StatsKeyEffect[] = []): Result => ({
    state: { ...state, g: false, ...changes },
    effects,
    handled: true,
  });
  if (state.menu) return menuKey(state, state.menu, key, context.fields[state.menu.field]!);
  if (key === "r") return next({}, [{ type: "reload" }]);
  if (key === "R") return next({}, [{ type: "aggregate" }]);
  if (key === "K") return next({ area: "conditions", field: 0 });
  if (key === "<C-d>" || key === "<C-u>")
    return next({}, [{ type: "scroll", direction: key === "<C-d>" ? 1 : -1 }]);
  if (key === "<Tab>" || key === "<S-Tab>") {
    const step = key === "<Tab>" ? 1 : areas.length - 1;
    return next({ area: areas[(areas.indexOf(state.area) + step) % areas.length]! });
  }
  if (state.area === "conditions") {
    const field = context.fields[state.field]!;
    if (key === "h" || key === "l")
      return next({ field: clamp(state.field + (key === "l" ? 1 : -1), context.fields.length) });
    if (key === "j" || key === "<Esc>") return next({ area: "table" });
    if (key === "<CR>" || key === "i")
      return next({
        menu: {
          field: state.field,
          cursor: field.picked ? 0 : field.current,
          digits: "",
          picked: field.picked ?? null,
        },
      });
    if ((key === "<C-a>" || key === "<C-x>") && !field.picked) {
      const index = clamp(field.current + (key === "<C-a>" ? 1 : -1), field.options.length);
      return next(
        {},
        index === field.current
          ? []
          : [{ type: "condition", field: state.field, value: field.options[index]! }],
      );
    }
    return { state, effects: [], handled: false };
  }
  if (key === "h") return next({ area: "table" });
  if (key === "l" || (key === "<CR>" && state.area === "table"))
    return next({ area: "side", side: clamp(state.side, context.sides) });
  if (state.area === "side" && key === "<CR>")
    return next({}, [{ type: "open", index: state.side }]);
  const list = state.area === "table" ? context.rows : context.sides;
  const moved = moveCursor(state.area === "table" ? state.row : state.side, list, key, state.g);
  if (moved)
    return {
      state: {
        ...state,
        g: moved.g,
        ...(state.area === "table" ? { row: moved.index } : { side: moved.index }),
      },
      effects: [],
      handled: true,
    };
  return { state, effects: [], handled: false };
}
