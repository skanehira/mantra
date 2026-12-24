import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { BufferController } from "./controller";
import { commandCompletion } from "./command-completion";
import { isShellCommandLine } from "./commands";
import {
  CompletionWindow,
  candidateWindowMaxHeight,
  drawCandidateWindow,
} from "./CompletionWindow";
import {
  completionShown,
  placeCandidateWindow,
  shownCompletionItems,
  stepSelection,
  type CompletionAnswer,
  type CompletionItem,
} from "./completion-window";
import { shellCompletionWord } from "./command-shell";
import {
  acceptShellCompletion,
  createShellCompletion,
  exactShellCandidate,
  type ShellCompletion,
} from "./shell-completion";
import {
  deleteCharAt,
  deleteCharBefore,
  deleteToStart,
  deleteWordBefore,
  insertAt,
  registerValue,
} from "./command-line-edit";

const completionKeys = "Ctrl+n Ctrl+p 選ぶ　Tab 入れる　Enter 実行　Esc 閉じる";
const shellCompletionKeys = "Ctrl+n Ctrl+p 選ぶ　Tab / Enter 入れる　Esc 閉じる";

function sameAnswer(a: CompletionAnswer | null, b: CompletionAnswer | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "message" || b.kind === "message")
    return a.kind === "message" && b.kind === "message" && a.text === b.text;
  return (
    a.note === b.note &&
    a.items.length === b.items.length &&
    a.items.every((item, index) => {
      const other = b.items[index]!;
      return (
        item.insert === other.insert &&
        item.label === other.label &&
        item.description === other.description &&
        item.continues === other.continues
      );
    })
  );
}

function shownFromClosed(closedFrom: string | null, value: string): boolean {
  return closedFrom === value;
}

export function CommandLine({
  controller,
  initial,
}: {
  controller: BufferController;
  initial: string;
}) {
  const [value, setValue] = useState(initial);
  const [cursor, setCursor] = useState(initial.length);
  const [index, setIndex] = useState(-1);
  const [draft, setDraft] = useState(initial);
  const [selected, setSelected] = useState(0);
  const [closedFrom, setClosedFrom] = useState<string | null>(null);
  const [shellAnswer, setShellAnswer] = useState<{ key: string; answer: CompletionAnswer | null }>({
    key: "",
    answer: null,
  });
  useSyncExternalStore(controller.commands.subscribe, controller.commands.snapshot);
  const prefix = controller.snapshot().commandPrefix;
  const shellMode = isShellCommandLine(value, prefix);
  const [shellCompletion] = useState<ShellCompletion | null>(() =>
    controller.options.shell
      ? createShellCompletion(controller.options.shell, { timers: controller.options.shellTimers })
      : null,
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingCursor = useRef<number | null>(null);
  const valueRef = useRef(value);
  const cursorRef = useRef(cursor);
  const prefixRef = useRef(prefix);
  prefixRef.current = prefix;
  const lastDeleted = useRef("");
  const pendingRegister = useRef(false);
  const pendingLiteral = useRef(false);
  const alive = useRef(true);
  const refreshRef = useRef<() => void>(() => {});
  const frameRef = useRef<HTMLDivElement>(null);
  const windowRef = useRef<HTMLDivElement | null>(null);
  const place = useCallback((element: HTMLDivElement | null) => {
    windowRef.current = element;
  }, []);

  const refreshShell = (text: string, at: number) => {
    if (!shellCompletion) return;
    const word = shellCompletionWord(text, at, prefixRef.current);
    if (word) shellCompletion.ensure(word);
    else shellCompletion.clear();
    const answer = word ? shellCompletion.query(word) : null;
    const key = `${text}\u0000${at}`;
    setShellAnswer((previous) =>
      previous.key === key && sameAnswer(previous.answer, answer) ? previous : { key, answer },
    );
  };
  refreshRef.current = () => refreshShell(valueRef.current, cursorRef.current);

  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useLayoutEffect(
    () =>
      controller.registerCommandFocus(() => {
        const input = inputRef.current;
        if (!input) return;
        const at = input.selectionStart ?? cursorRef.current;
        cursorRef.current = at;
        input.focus();
        input.setSelectionRange(at, at);
      }),
    [controller],
  );

  useLayoutEffect(() => {
    if (!shellCompletion) return;
    const unsubscribe = shellCompletion.subscribe(() => refreshRef.current());
    refreshRef.current();
    return () => {
      unsubscribe();
      shellCompletion.dispose();
    };
  }, [shellCompletion]);

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input || pendingCursor.current === null) return;
    const at = pendingCursor.current;
    pendingCursor.current = null;
    input.setSelectionRange(at, at);
  }, [value, cursor]);

  const commandAnswer = shellMode
    ? null
    : commandCompletion(value, prefix, (name) => {
        const command = controller.commands.get(name);
        return command?.complete ? (arg) => command.complete!(arg) : undefined;
      });
  const shellCompletionAnswer =
    shellMode && shellAnswer.key === `${value}\u0000${cursor}` ? shellAnswer.answer : null;
  const answer: CompletionAnswer | null =
    closedFrom === value
      ? null
      : shellMode
        ? shellCompletionAnswer
        : commandAnswer
          ? { kind: "items", items: commandAnswer.items }
          : null;
  const shellWord = shellMode ? shellCompletionWord(value, cursor, prefix) : null;
  const exact =
    shellMode && !shownFromClosed(closedFrom, value) && shellWord
      ? exactShellCandidate(answer, shellWord)
      : null;
  const shown = exact ? null : answer && completionShown(answer) ? answer : null;
  const shownItems = shown && shown.kind === "items" ? shownCompletionItems(shown.items).items : [];
  const selectedIndex = shownItems.length > 0 ? Math.min(selected, shownItems.length - 1) : 0;

  useLayoutEffect(() => {
    const measure = () => {
      const frame = frameRef.current;
      const input = inputRef.current;
      const element = windowRef.current;
      if (!shown || !frame || !input || !element) return;
      const box = frame.getBoundingClientRect();
      const placement = placeCandidateWindow({
        line: { top: box.top, bottom: box.top },
        visible: { top: box.top, bottom: box.top },
        anchor: input.getBoundingClientRect().left,
        frame: { left: box.left, width: box.width, top: box.top, bottom: box.bottom },
        maxHeight: candidateWindowMaxHeight,
        viewportBottom: box.top,
      });
      drawCandidateWindow(element, placement, { top: frame.clientTop, left: frame.clientLeft });
      const container = frame.parentElement?.getBoundingClientRect();
      if (container && container.height > 0) {
        element.style.maxHeight = `${Math.max(0, box.top - container.top)}px`;
        element.style.overflowY = "auto";
      } else {
        element.style.maxHeight = "";
        element.style.overflowY = "";
      }
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [shown, value, cursor]);

  const applyEdit = (next: { value: string; cursor: number }) => {
    const changed = next.value !== valueRef.current || next.cursor !== cursorRef.current;
    if (next.value !== valueRef.current) shellCompletion?.resetCommands();
    valueRef.current = next.value;
    cursorRef.current = next.cursor;
    pendingCursor.current = changed ? next.cursor : null;
    setValue(next.value);
    setCursor(next.cursor);
    controller.commandInput(next.value);
    refreshShell(next.value, next.cursor);
  };

  const moveCursor = (at: number) => {
    const next = Math.max(0, Math.min(value.length, at));
    cursorRef.current = next;
    pendingCursor.current = null;
    setCursor(next);
    inputRef.current?.setSelectionRange(next, next);
    refreshShell(value, next);
  };

  const insertText = (text: string) => {
    if (text === "") return;
    applyEdit(insertAt(valueRef.current, cursorRef.current, text));
  };

  const changeValue = (next: string, at: number) => {
    valueRef.current = next;
    cursorRef.current = at;
    pendingCursor.current = null;
    setValue(next);
    setCursor(at);
    setIndex(-1);
    setSelected(0);
    setClosedFrom(null);
    shellCompletion?.resetCommands();
    controller.commandInput(next);
    refreshShell(next, at);
  };

  const commandName = () => {
    const space = value.indexOf(" ");
    return space < 0 ? value : value.slice(0, space);
  };

  const insert = (choice: string) => {
    const next = `${commandName()} ${choice}`;
    const changed = next !== valueRef.current || next.length !== cursorRef.current;
    valueRef.current = next;
    cursorRef.current = next.length;
    pendingCursor.current = changed ? next.length : null;
    setValue(next);
    setCursor(next.length);
    setClosedFrom(next);
    setSelected(0);
    controller.commandInput(next);
    refreshShell(next, next.length);
    inputRef.current?.focus();
  };

  const acceptShellItem = (item: CompletionItem) => {
    const word = shellCompletionWord(valueRef.current, cursorRef.current, prefixRef.current);
    if (!word) return;
    const continues = item.continues === true;
    const next = acceptShellCompletion(valueRef.current, word, item.insert, continues);
    const changed = next.value !== valueRef.current || next.cursor !== cursorRef.current;
    valueRef.current = next.value;
    cursorRef.current = next.cursor;
    pendingCursor.current = changed ? next.cursor : null;
    setValue(next.value);
    setCursor(next.cursor);
    setSelected(0);
    controller.commandInput(next.value);
    if (continues) {
      setClosedFrom(null);
      refreshShell(next.value, next.cursor);
    } else {
      setClosedFrom(next.value);
      setShellAnswer({ key: `${next.value}\u0000${next.cursor}`, answer: null });
    }
  };

  const acceptShellCandidate = (current: CompletionAnswer | null, at: number) => {
    if (!current || current.kind !== "items") return;
    const items = shownCompletionItems(current.items).items;
    const item = items[Math.min(at, items.length - 1)];
    if (item) acceptShellItem(item);
  };

  const pick = (at: number, current: CompletionAnswer | null) => {
    if (!current || current.kind !== "items") return;
    if (shellMode) {
      acceptShellCandidate(current, at);
      return;
    }
    const items = shownCompletionItems(current.items).items;
    const item = items[Math.min(at, items.length - 1)];
    if (item) insert(item.insert);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const key = event.key;
    const ctrl = event.ctrlKey;
    const at = inputRef.current?.selectionStart ?? cursorRef.current;
    if (pendingLiteral.current) {
      event.preventDefault();
      pendingLiteral.current = false;
      let literal = "";
      if (key.length === 1) literal = key;
      else if (key === "Tab") literal = "\t";
      else if (key === "Enter") literal = "\n";
      if (literal) insertText(literal);
      return;
    }
    if (pendingRegister.current) {
      event.preventDefault();
      pendingRegister.current = false;
      const name = key.length === 1 ? key : "";
      if (name === "+" || name === "*") {
        const read = controller.options.clipboard?.read;
        if (read) {
          void read().then((text) => {
            if (alive.current && text) insertText(text);
          });
        }
      } else if (name !== "") {
        const text = registerValue(name, {
          deleted: lastDeleted.current,
          lastCommand: controller.positions.commands()[0],
          clipboard: null,
        });
        if (text) insertText(text);
      }
      return;
    }
    if (ctrl && key === "r") {
      event.preventDefault();
      pendingRegister.current = true;
      return;
    }
    if (ctrl && key === "v") {
      const mac = controller.options.clipboard?.mac ?? /Mac/.test(navigator.platform);
      if (mac) {
        event.preventDefault();
        pendingLiteral.current = true;
      }
      return;
    }
    if (key === "Tab" && exact && !shown) {
      event.preventDefault();
      acceptShellItem(exact);
      return;
    }
    if (shown) {
      if (ctrl && key === "n") {
        event.preventDefault();
        if (shownItems.length > 0) setSelected(stepSelection(selectedIndex, shownItems.length, 1));
        return;
      }
      if (ctrl && key === "p") {
        event.preventDefault();
        if (shownItems.length > 0) setSelected(stepSelection(selectedIndex, shownItems.length, -1));
        return;
      }
      if ((key === "ArrowDown" || key === "ArrowUp") && shownItems.length > 0) {
        event.preventDefault();
        setSelected(stepSelection(selectedIndex, shownItems.length, key === "ArrowDown" ? 1 : -1));
        return;
      }
      if (ctrl && key === "e") {
        event.preventDefault();
        setClosedFrom(value);
        return;
      }
      if (key === "Tab") {
        event.preventDefault();
        if (shown.kind === "items") {
          if (shellMode) acceptShellCandidate(shown, selectedIndex);
          else pick(selectedIndex, shown);
        }
        return;
      }
      if (key === "Enter") {
        if (shown.kind === "items") {
          event.preventDefault();
          if (shellMode) {
            acceptShellCandidate(shown, selectedIndex);
          } else {
            const chosen = shownItems[selectedIndex]!;
            void controller.command(`${commandName()} ${chosen.insert}`);
          }
          return;
        }
      }
      if (key === "Escape" || (ctrl && key === "[")) {
        event.preventDefault();
        setClosedFrom(value);
        return;
      }
    }
    if (key === "Escape" || (ctrl && key === "[")) {
      event.preventDefault();
      controller.closeCommand();
      return;
    }
    if (key === "Enter") {
      event.preventDefault();
      void controller.command(value);
      return;
    }
    if ((ctrl && key === "b") || key === "Home") {
      event.preventDefault();
      moveCursor(0);
      return;
    }
    if ((ctrl && key === "e") || key === "End") {
      event.preventDefault();
      moveCursor(value.length);
      return;
    }
    if ((ctrl && key === "h") || key === "Backspace") {
      event.preventDefault();
      const result = deleteCharBefore(value, at);
      lastDeleted.current = result.deleted;
      applyEdit(result);
      return;
    }
    if (key === "Delete") {
      event.preventDefault();
      const result = deleteCharAt(value, at);
      lastDeleted.current = result.deleted;
      applyEdit(result);
      return;
    }
    if (ctrl && key === "w") {
      event.preventDefault();
      const result = deleteWordBefore(value, at);
      lastDeleted.current = result.deleted;
      applyEdit(result);
      return;
    }
    if (ctrl && key === "u") {
      event.preventDefault();
      const result = deleteToStart(value, at);
      lastDeleted.current = result.deleted;
      applyEdit(result);
      return;
    }
    if (key === "ArrowUp" || key === "ArrowDown") {
      event.preventDefault();
      const commands = controller.positions.commands();
      const next = Math.max(
        -1,
        Math.min(commands.length - 1, index + (key === "ArrowUp" ? 1 : -1)),
      );
      if (next === index) return;
      if (index === -1) setDraft(value);
      setIndex(next);
      const text = next < 0 ? draft : (commands[next] ?? draft);
      const changed = text !== valueRef.current || text.length !== cursorRef.current;
      if (text !== valueRef.current) shellCompletion?.resetCommands();
      valueRef.current = text;
      cursorRef.current = text.length;
      pendingCursor.current = changed ? text.length : null;
      setValue(text);
      setCursor(text.length);
      setClosedFrom(null);
      setSelected(0);
      controller.commandInput(text);
      refreshShell(text, text.length);
    }
  };

  return (
    <div
      ref={frameRef}
      data-command-line=""
      className="relative flex h-10 shrink-0 items-center border-t border-line bg-ground px-3 py-2 font-sans text-[15px] leading-6"
    >
      <span className="flex min-w-0 flex-1 items-center">
        <span aria-hidden="true" className="shrink-0">
          {prefix ?? ":"}
        </span>
        <input
          data-1p-ignore=""
          ref={inputRef}
          aria-label={(prefix ?? ":") === ":" ? "コマンド" : "検索"}
          className="min-w-0 flex-1 bg-transparent caret-accent selection:bg-sel focus:outline-none"
          value={value}
          autoFocus
          onChange={(event) => {
            const next = event.target.value;
            const at = event.target.selectionStart ?? next.length;
            changeValue(next, at);
          }}
          onSelect={(event) => {
            if (document.activeElement !== event.currentTarget) return;
            pendingCursor.current = null;
            const next = event.currentTarget.selectionStart ?? 0;
            if (next === cursorRef.current) return;
            cursorRef.current = next;
            setCursor(next);
            refreshShell(valueRef.current, next);
          }}
          onKeyDown={onKeyDown}
        />
      </span>
      {shown ? (
        <CompletionWindow
          answer={shown}
          selected={selectedIndex}
          keys={shellMode ? shellCompletionKeys : completionKeys}
          place={place}
          pick={(at) => pick(at, shown)}
        />
      ) : null}
    </div>
  );
}
