import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { BufferController } from "./controller";
import { commandCompletion } from "./command-completion";
import {
  CompletionWindow,
  candidateWindowMaxHeight,
  drawCandidateWindow,
} from "./CompletionWindow";
import { placeCandidateWindow, stepSelection } from "./completion-window";

const completionKeys = "Ctrl+n Ctrl+p 選ぶ　Tab 入れる　Enter 実行　Esc 閉じる";

export function CommandLine({
  controller,
  initial,
}: {
  controller: BufferController;
  initial: string;
}) {
  const [value, setValue] = useState(initial);
  const [index, setIndex] = useState(-1);
  const [draft, setDraft] = useState(initial);
  const [selected, setSelected] = useState(0);
  const [closedFrom, setClosedFrom] = useState<string | null>(null);
  useSyncExternalStore(controller.commands.subscribe, controller.commands.snapshot);
  const prefix = controller.snapshot().commandPrefix;
  const completion =
    closedFrom === value
      ? null
      : commandCompletion(value, prefix, (name) => {
          const command = controller.commands.get(name);
          return command?.complete ? (arg) => command.complete!(arg) : undefined;
        });
  const selectedIndex = completion ? Math.min(selected, completion.items.length - 1) : 0;
  const frameRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const windowRef = useRef<HTMLDivElement | null>(null);
  const place = useCallback((element: HTMLDivElement | null) => {
    windowRef.current = element;
  }, []);
  useLayoutEffect(() => {
    const measure = () => {
      const frame = frameRef.current;
      const input = inputRef.current;
      const element = windowRef.current;
      if (!completion || !frame || !input || !element) return;
      const box = frame.getBoundingClientRect();
      const placement = placeCandidateWindow({
        line: { top: box.top, bottom: box.top },
        visible: { top: 0, bottom: window.innerHeight },
        anchor: input.getBoundingClientRect().left,
        frame: { left: box.left, width: box.width, top: box.top, bottom: box.bottom },
        maxHeight: candidateWindowMaxHeight,
        viewportBottom: window.innerHeight,
      });
      drawCandidateWindow(element, placement, { top: frame.clientTop, left: frame.clientLeft });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [completion, value]);

  const commandName = () => {
    const space = value.indexOf(" ");
    return space < 0 ? value : value.slice(0, space);
  };
  const insert = (choice: string) => {
    const next = `${commandName()} ${choice}`;
    setValue(next);
    setClosedFrom(next);
    setSelected(0);
    controller.commandInput(next);
    inputRef.current?.focus();
  };
  const pick = (at: number) => {
    if (!completion) return;
    const item = completion.items[Math.min(at, completion.items.length - 1)];
    if (item) insert(item.insert);
  };

  return (
    <div
      ref={frameRef}
      className="relative flex h-7 shrink-0 items-center gap-2 border-t border-line bg-surface px-4 font-mono text-[13px]"
    >
      <span>{prefix ?? ":"}</span>
      <input
        ref={inputRef}
        aria-label={(prefix ?? ":") === ":" ? "コマンド" : "検索"}
        className="min-w-0 flex-1 outline-none"
        value={value}
        autoFocus
        onChange={(event) => {
          setValue(event.target.value);
          setIndex(-1);
          setSelected(0);
          setClosedFrom(null);
          controller.commandInput(event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" || (event.ctrlKey && event.key === "[")) {
            event.preventDefault();
            if (completion) setClosedFrom(value);
            else controller.closeCommand();
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (completion) {
              const chosen = completion.items[selectedIndex]!;
              void controller.command(`${commandName()} ${chosen.insert}`);
            } else void controller.command(value);
          } else if (completion && event.ctrlKey && event.key === "n") {
            event.preventDefault();
            setSelected(stepSelection(selectedIndex, completion.items.length, 1));
          } else if (completion && event.ctrlKey && event.key === "p") {
            event.preventDefault();
            setSelected(stepSelection(selectedIndex, completion.items.length, -1));
          } else if (completion && event.key === "Tab") {
            event.preventDefault();
            pick(selectedIndex);
          } else if (completion && event.ctrlKey && event.key === "e") {
            event.preventDefault();
            setClosedFrom(value);
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const commands = controller.positions.commands();
            const next = Math.max(
              -1,
              Math.min(commands.length - 1, index + (event.key === "ArrowUp" ? 1 : -1)),
            );
            if (next === index) return;
            if (index === -1) setDraft(value);
            setIndex(next);
            const text = next < 0 ? draft : (commands[next] ?? draft);
            setValue(text);
            setClosedFrom(null);
            setSelected(0);
            controller.commandInput(text);
          }
        }}
      />
      {completion ? (
        <CompletionWindow
          answer={{ kind: "items", items: completion.items }}
          selected={selectedIndex}
          keys={completionKeys}
          place={place}
          pick={pick}
        />
      ) : (
        <span className="shrink-0 text-xs text-muted">Enter 実行　Esc やめる　:h ヘルプ</span>
      )}
    </div>
  );
}
