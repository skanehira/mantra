import type { KeymapEntry } from "./keymap/registry";
import { displayKeys } from "./keymap/notation";
import type { CandidateWindowPlacement, CompletionAnswer } from "./completion-window";
import { shownCompletionItems } from "./completion-window";

const rowHeight = 24;
const visibleRows = 10;
const footerHeight = 24 * 3;
const borders = 2;
export const candidateWindowMaxHeight = rowHeight * visibleRows + footerHeight + borders;

export function drawCandidateWindow(
  element: HTMLElement,
  placement: CandidateWindowPlacement,
  frameBorder: { top: number; left: number },
): void {
  const { style } = element;
  style.top = placement.side === "below" ? `${placement.top - frameBorder.top}px` : "";
  style.bottom = placement.side === "above" ? `${placement.bottom - frameBorder.top}px` : "";
  style.left = `${placement.left - frameBorder.left}px`;
  style.width = `${placement.width}px`;
  style.visibility = "visible";
}

function reveal(row: HTMLElement, index: number): void {
  const list = row.parentElement;
  if (!list) return;
  const top = index * rowHeight;
  if (top < list.scrollTop) list.scrollTop = top;
  else if (top + rowHeight > list.scrollTop + rowHeight * visibleRows)
    list.scrollTop = top + rowHeight - rowHeight * visibleRows;
}

export function CompletionWindow({
  answer,
  selected,
  keys,
  place,
  pick,
}: {
  answer: CompletionAnswer;
  selected: number;
  keys: string;
  place: (element: HTMLDivElement | null) => void;
  pick: (index: number) => void;
}) {
  const shown = answer.kind === "items" ? shownCompletionItems(answer.items) : null;
  return (
    <div
      ref={place}
      aria-label="補完の候補"
      className="invisible absolute z-40 rounded-lg border border-line bg-raised shadow-lg"
    >
      {answer.kind === "message" || !shown ? (
        <div className="px-3 py-1 text-[13px] text-muted">
          {answer.kind === "message" ? answer.text : null}
        </div>
      ) : (
        <>
          <div
            role="listbox"
            aria-label="補完の候補の一覧"
            className="overflow-y-auto"
            style={{ maxHeight: rowHeight * visibleRows }}
          >
            {shown.items.map((item, index) => (
              <div
                key={`${index}:${item.insert}`}
                role="option"
                aria-selected={index === selected}
                ref={
                  index === selected
                    ? (row) => {
                        if (row) reveal(row, index);
                      }
                    : undefined
                }
                className={`flex h-6 cursor-pointer items-center gap-3 px-3 ${index === selected ? "bg-sel" : ""}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(index);
                }}
              >
                <span
                  className={`shrink-0 font-mono text-[13px] ${index === selected ? "text-accent" : "text-ink"}`}
                >
                  {item.label}
                </span>
                <span className="min-w-0 truncate text-[13px] text-muted">
                  {item.description.split("\n")[0]}
                </span>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap justify-between gap-x-4 px-3 py-1 text-xs text-muted">
            <span>{shown.count}</span>
            <span className="shrink-0">{keys}</span>
            {answer.note ? <div className="w-full truncate">{answer.note}</div> : null}
          </div>
        </>
      )}
    </div>
  );
}

export function completionKeyHints(entries: KeymapEntry[]): string {
  const first = (action: string) => {
    const entry = entries.find(
      ({ context, to }) =>
        context === "prompt-completion" && to !== null && "action" in to && to.action === action,
    );
    return entry ? displayKeys(entry.keys) : null;
  };
  const select = [first("prompt.completion.next"), first("prompt.completion.prev")].filter(
    (keys) => keys !== null,
  );
  return [
    select.length ? `${select.join(" ")} 選ぶ` : null,
    first("prompt.completion.accept") && `${first("prompt.completion.accept")} 入れる`,
    first("prompt.completion.close") && `${first("prompt.completion.close")} 閉じる`,
  ]
    .filter(Boolean)
    .join("　");
}
