import { focusBindingAvailable } from "./focus-keys";
import { withSavedActions } from "../lib/keymap-actions";
import type { ActionInfo, ActionRegistry, HelpGroup, KeymapEntry } from "./keymap/registry";
import { displayKeys } from "./keymap/notation";
import { defaultKeymap } from "./keymap/defaults";
import { contextNames } from "../components/settings/keymap-fields";
import { vimKeys } from "./keymap/vim-builtins";
import type { LineInfo } from "./line";
import type { CommandInfo, CommandRegistry } from "./commands";
const bufferOnlyKeys = new Set([
  "h",
  "l",
  "w",
  "b",
  "e",
  "0",
  "^",
  "$",
  "f",
  "t",
  ";",
  ",",
  "*",
  "iw",
  "aw",
  'i"',
  'a"',
  "i(",
  "a(",
  "<Left>",
  "<Right>",
]);
const pagingAndArrowKeys = ["<C-f>", "<C-b>", "<Left>", "<Right>", "<Down>", "<Up>"];
const terminalKeys = new Set([
  "h",
  "j",
  "k",
  "l",
  "w",
  "b",
  "e",
  "0",
  "^",
  "$",
  "gg",
  "G",
  "<C-d>",
  "<C-u>",
  "/",
  "?",
  "n",
  "N",
  "v",
  "V",
  "y",
  ...pagingAndArrowKeys,
]);
function availableKey(keys: string): string {
  const shown = displayKeys(keys);
  if (bufferOnlyKeys.has(keys))
    return terminalKeys.has(keys)
      ? `${shown} (バッファ・ターミナルの Normal モード)`
      : `${shown} (バッファだけ)`;
  return terminalKeys.has(keys) ? `${shown} (ターミナルの Normal モードも)` : shown;
}
export const helpGroups: HelpGroup[] = [
  "開く・戻る",
  "ウィンドウ",
  "会話",
  "質問と指示",
  "そのほか",
];
const actionOrder = new Map(
  [
    "open",
    "back",
    "view.prev",
    "view.next",
    "jump.back",
    "home",
    "conversation.new",
    "conversation.close",
    "files.open-path",
    "link.open",
    "notifications.open",
    "switcher.open",
    "win.left",
    "win.right",
    "win.down",
    "win.up",
    "win.close",
    "win.only",
    "right.close",
    "workspace.select",
    "tree.toggle",
    "prompt.open",
    "prompt.submit",
    "prompt.interrupt",
    "prompt.prev",
    "prompt.next",
    "prompt.completion.next",
    "prompt.completion.prev",
    "prompt.completion.accept",
    "prompt.completion.close",
    "prompt.image.focus",
    "prompt.image.prev",
    "prompt.image.next",
    "prompt.image.delete",
    "prompt.image.open",
    "prompt.image.leave",
    "prompt.image.insert",
    "image.row.prev",
    "image.row.next",
    "image.prev",
    "image.next",
    "image.down",
    "image.up",
    "image.left",
    "image.right",
    "image.close",
    "agent.stop",
    "diff.expand",
    "diff.collapse",
    "stock.question",
    "stock.instruct",
    "stock.list",
    "item.edit",
    "item.delete",
    "item.undo",
    "stock.quote.expand",
    "stock.quote.collapse",
    "mark.next",
    "mark.prev",
    "stock.send.all",
    "stock.send.questions",
    "stock.send.instructions",
    "thread.list",
    "subagent.list",
    "menu.prev",
    "menu.next",
    "cmdline",
    "timeline.open",
    "timeline.next",
    "timeline.prev",
    "command.list",
    "command.stop",
    "files.tree",
    "files.folder-open",
    "files.folder-close",
    "files.system-open",
    "files.grep",
    "search.open",
    "worktree.list",
    "terminal.open",
    "terminal.normal",
  ].map((name, index) => [name, index]),
);

export function helpLines(
  entries: KeymapEntry[],
  actions: ActionRegistry | ActionInfo[],
  commands: CommandRegistry | CommandInfo[],
  column?: string,
  leader?: string,
  savedEntries: readonly KeymapEntry[] = entries,
): LineInfo[] {
  const lines: LineInfo[] = [
    { kind: "note", text: "Ctrl を使うキーは macOS のブラウザを前提にしています。" },
    {
      kind: "note",
      text: "名前の列の値を :map <キー> <動作> の <動作> に書くと、その動作にキーを割り当てられます。",
    },
  ];
  if (leader)
    lines.push({
      kind: "note",
      text: `プレフィックスは「${displayKeys(leader)}」です。:set の「キーの割り当てを開く」で変更できます。`,
    });
  const allActions = withSavedActions(
    Array.isArray(actions) ? actions : actions.snapshot(),
    savedEntries,
  );
  for (const group of helpGroups) {
    lines.push({ kind: "heading", text: group });
    const groupActions = allActions
      .filter((value) => value.group === group)
      .sort(
        (a, b) => (actionOrder.get(a.name) ?? Infinity) - (actionOrder.get(b.name) ?? Infinity),
      );
    for (const action of groupActions) {
      const forAction = (entry: KeymapEntry) =>
        entry.to && "action" in entry.to && entry.to.action === action.name;
      const settingsOnly = action.views?.length === 1 && action.views[0] === "settings";
      const bound = entries
        .filter(forAction)
        .filter(
          (entry) =>
            !settingsOnly ||
            entry.context !== "normal" ||
            focusBindingAvailable(entry.keys, leader ?? "<Space>"),
        );
      const contexts = new Set(
        (column ? [...defaultKeymap.filter(forAction), ...bound] : bound).map(
          (entry) => entry.context,
        ),
      );
      const groups = new Map<string, { keys: string; where: string; places: string[] }>();
      for (const context of contexts) {
        const byPlace = new Map<string, string[]>();
        for (const entry of bound) {
          if (entry.context !== context) continue;
          let where = action.where;
          if (context === "normal" && !focusBindingAvailable(entry.keys, leader ?? "<Space>")) {
            if (action.views?.includes("tree")) where = where.replace("ツリー・", "");
            else if (action.name.startsWith("field.")) where = "部品のウィンドウの値の欄";
            else if (!action.views && !action.lines) where += "（設定と左のツリーを除く）";
          }
          byPlace.set(where, [...(byPlace.get(where) ?? []), displayKeys(entry.keys)]);
        }
        if (!byPlace.size) byPlace.set(action.where, ["—"]);
        for (const [where, labels] of byPlace) {
          const keys = labels.join("、");
          const key = JSON.stringify([where, keys]);
          const group = groups.get(key) ?? { keys, where, places: [] };
          group.places.push(contextNames[context]);
          groups.set(key, group);
        }
      }
      if (!groups.size) groups.set("", { keys: "—", where: action.where, places: [] });
      let first = true;
      for (const { keys, places, where: location } of groups.values()) {
        const where =
          contexts.size === 1 || groups.size === 1
            ? location
            : `${location}（${places.join("、")}）`;
        const cols = [keys, action.label, action.name, where];
        lines.push({
          kind: "pair",
          text: cols.join("  "),
          cols,
          ...(column
            ? {
                id: first ? action.name : `${action.name}:${places[0]}:${location}`,
                colDef: column,
              }
            : {}),
        });
        first = false;
      }
    }
  }
  if (column) {
    lines.push({ kind: "heading", text: "設定と左のツリー" });
    const both = "設定と左のツリー";
    for (const [keys, label, where] of [
      [["<Tab>", "<S-Tab>"], "次 / 前の操作先へ", both],
      [["j", "k", "<Down>", "<Up>"], "次 / 前の項目へ", both],
      [["h", "l", "<Left>", "<Right>"], "全体 / プロジェクトのタブへ", "設定"],
      [["h", "l", "<Left>", "<Right>"], "畳む・親へ / 展開する", "左のツリー"],
      [["/"], "絞り込む", both],
      [["<CR>"], "決定・実行する", both],
      [["<C-v>", "<C-x>"], "会話の行を左右 (左) / 上下 (下) に分割して開く", "左のツリー"],
      [["<Esc>"], "手前の操作を取り消す", both],
    ] as const) {
      const available = keys.filter(
        (key) => key !== leader || ["<Tab>", "<S-Tab>", "<CR>", "<Esc>"].includes(key),
      );
      if (!available.length) continue;
      const cols = [available.map(displayKeys).join(" / "), label, "—", where];
      lines.push({
        kind: "pair",
        id: "focus:" + label,
        colDef: column,
        cols,
        text: cols.join("  "),
      });
    }
  }
  const bang = entries.filter(({ keys, to }) => keys === "!" && to && "action" in to);
  const unavailable = bang.some(
    ({ context, to }) =>
      context === "prompt" ||
      (context === "prompt-ime" && to && "action" in to && to.action === "prompt.ime.toggle"),
  );
  const hint = unavailable
    ? "! はほかの操作に割り当てられているためコマンドを開けません"
    : bang.some(({ context }) => context === "prompt-completion")
      ? "! コマンド (補完の候補が出ていないとき)"
      : "! コマンド";
  const back =
    entries
      .filter(
        (entry) =>
          entry.context === "terminal" &&
          entry.to &&
          "action" in entry.to &&
          entry.to.action === "terminal.normal",
      )
      .map((entry) => displayKeys(entry.keys))
      .join(" / ") || "Ctrl+Shift+Enter";
  lines.push({
    kind: "text",
    text:
      "入力欄の空行 (Insert・日本語入力オフ)  " +
      hint +
      "　" +
      back +
      " 本文に戻る・出力を選ぶ　Enter 本文に挿入　Esc 結果を破棄",
  });
  lines.push({ kind: "heading", text: "コマンド" });
  const allCommands = Array.isArray(commands) ? commands : commands.all();
  for (const command of allCommands) {
    const cols = [`:${command.name}`, command.label, "—", command.where ?? "共通"];
    lines.push(
      column
        ? { kind: "pair", id: `:${command.name}`, colDef: column, text: cols.join("  "), cols }
        : { kind: "text", text: `:${command.name}  ${command.label}` },
    );
  }
  if (column) {
    for (const [keys, label] of [
      [":! <コマンド>", "シェルコマンドを実行して結果を表示する"],
      [":q", "操作中の分割ウィンドウを閉じる (1 つなら右を閉じる・前の画面へ戻る)"],
      [":map <キー> <動作>", "Normal のキーを割り当てる"],
      [":unmap <キー>", "Normal の割り当てを外す"],
      [":tmap <キー> <動作>", "ターミナルのキーを割り当てる"],
      [":tunmap <キー>", "ターミナルの割り当てを外す"],
    ]) {
      const cols = [keys, label, "—", "共通"];
      lines.push({ kind: "pair", id: keys, colDef: column, text: cols.join("  "), cols });
    }
  }
  lines.push({ kind: "heading", text: "移動と選択 (Vim と同じ)" });
  const labels: Record<KeymapEntry["context"], string> = {
    normal: "Normal",
    visual: "Visual",
    prompt: "入力欄",
    "prompt-images": "入力欄の画像の段",
    "prompt-completion": "入力欄の補完のウィンドウ",
    "prompt-ime": "入力欄の日本語入力",
    "image-modal": "画像のモーダル",
    terminal: "ターミナル",
  };
  for (const entry of entries) {
    if (!entry.to || !("keys" in entry.to)) continue;
    const cols = [
      displayKeys(entry.keys),
      `Vim: ${displayKeys(entry.to.keys)}`,
      "—",
      labels[entry.context],
    ];
    lines.push({
      kind: "pair",
      text: cols.join("  "),
      cols,
      ...(column ? { id: `vim:${entry.context}:${entry.keys}`, colDef: column } : {}),
    });
  }
  const globalMappings = entries.filter(({ context, to }) => {
    if (context !== "normal" || to === null) return false;
    return (
      "keys" in to ||
      allActions.some((action) => action.name === to.action && !action.views && !action.lines)
    );
  });
  const available = [...vimKeys, ...pagingAndArrowKeys].filter(
    (keys) =>
      (!leader || !keys.startsWith(leader)) &&
      !globalMappings.some((entry) => keys.startsWith(entry.keys)),
  );
  lines.push({
    kind: "text",
    text: available.map(availableKey).join("、"),
  });
  return lines;
}
