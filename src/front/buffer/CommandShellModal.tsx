import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { signalName } from "../../shared/api/command-shell";
import { hasVisibleOutput, parseAnsiOutput, type AnsiLine } from "../lib/commands/ansi";
import type { BufferController } from "./controller";
import type { CommandShellState } from "./command-shell";

const lineHeight = 24;
const outputPaddingX = 24;
const outputPaddingY = 16;
const frameMargin = 32;
const frameBorder = 2;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function monoCharWidth(element: HTMLElement): number {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext?.("2d");
  if (!context) return 0;
  const style = getComputedStyle(element);
  context.font = `${style.fontSize} ${style.fontFamily}`;
  return context.measureText("M").width;
}

function measureOutputSize(
  dialog: HTMLElement | null,
  frame: HTMLElement | null,
  header: HTMLElement | null,
  footer: HTMLElement | null,
  body: HTMLElement | null,
): { cols: number; rows: number } {
  if (!dialog || !frame || !body || body.clientWidth <= 0 || dialog.clientHeight <= 0)
    return { cols: 80, rows: 24 };
  const charWidth = monoCharWidth(body) || 8.4;
  const contentWidth = Math.max(0, body.clientWidth - outputPaddingX);
  const fixed = (header?.offsetHeight ?? 0) + (footer?.offsetHeight ?? 0) + frameBorder;
  const maxBodyHeight = Math.max(0, dialog.clientHeight - frameMargin - fixed);
  const contentHeight = Math.max(0, maxBodyHeight - outputPaddingY);
  return {
    cols: clamp(Math.floor(contentWidth / charWidth), 2, 500),
    rows: clamp(Math.floor(contentHeight / lineHeight), 1, 200),
  };
}

function styleFromString(style: string): CSSProperties {
  const result: Record<string, string> = {};
  for (const declaration of style.split(";")) {
    const separator = declaration.indexOf(":");
    if (separator < 0) continue;
    const property = declaration.slice(0, separator).trim();
    const value = declaration.slice(separator + 1).trim();
    if (!property || !value) continue;
    const key = property.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
    result[key] = value;
  }
  return result as CSSProperties;
}

function AnsiLineView({ line }: { line: AnsiLine }) {
  if (!line.ansi.length) return <div className="min-h-6">{line.text}</div>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [index, span] of line.ansi.entries()) {
    if (span.from > at) parts.push(line.text.slice(at, span.from));
    parts.push(
      <span key={index} style={styleFromString(span.style)}>
        {line.text.slice(span.from, span.to)}
      </span>,
    );
    at = span.to;
  }
  if (at < line.text.length) parts.push(line.text.slice(at));
  return <div className="min-h-6">{parts}</div>;
}

function statusOf(state: CommandShellState): {
  text: string | null;
  tone: "doing" | "wait" | null;
} {
  if (state.phase === "starting") return { text: "起動中", tone: "doing" };
  if (state.phase === "running") return { text: "実行中", tone: "doing" };
  if (state.phase === "failure") return { text: "失敗", tone: "wait" };
  if (state.phase === "result") {
    if (state.exit?.signal != null)
      return { text: `シグナル ${signalName(state.exit.signal)}`, tone: "wait" };
    if (state.exit && state.exit.code !== 0)
      return { text: `終了コード ${state.exit.code}`, tone: "wait" };
  }
  return { text: null, tone: null };
}

function borderTone(state: CommandShellState): string {
  if (state.phase === "starting" || state.phase === "running") return "border-l-doing";
  if (
    state.phase === "failure" ||
    (state.phase === "result" && (state.exit?.signal != null || (state.exit?.code ?? 0) !== 0))
  )
    return "border-l-wait";
  return "border-l-done";
}

function hintsOf(state: CommandShellState): string {
  if (state.phase === "starting" || state.phase === "running") return "Ctrl+C 止める　Esc やめる";
  if (state.phase === "result") return "Enter 続ける　Esc 閉じる";
  return "Enter 閉じる";
}

function announceOf(state: CommandShellState): string {
  if (state.phase === "starting") return "起動中";
  if (state.phase === "running") return "実行中";
  if (state.phase === "result") return "終了";
  if (state.phase === "failure") return "失敗";
  return "";
}

export function CommandShellModal({
  controller,
  state,
}: {
  controller: BufferController;
  state: CommandShellState;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLElement | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const footerRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const follow = useRef(true);
  const [announce, setAnnounce] = useState("");

  const updateFollow = () => {
    const body = bodyRef.current;
    if (!body) return;
    follow.current = body.scrollTop + body.clientHeight >= body.scrollHeight - 1;
  };

  useLayoutEffect(() => {
    const measure = () =>
      measureOutputSize(
        dialogRef.current,
        frameRef.current,
        headerRef.current,
        footerRef.current,
        bodyRef.current,
      );
    const refreshFollow = () => {
      const body = bodyRef.current;
      if (!body) return;
      follow.current = body.scrollTop + body.clientHeight >= body.scrollHeight - 1;
    };
    dialogRef.current?.focus();
    controller.measureCommandShell(measure());
    const onResize = () => controller.resizeCommandShell(measure());
    window.addEventListener("resize", onResize);
    const scrollTo = (next: (body: HTMLDivElement) => number) => {
      const body = bodyRef.current;
      if (!body) return;
      body.scrollTop = next(body);
      refreshFollow();
    };
    controller.setCommandShellScroller({
      line: (delta) => scrollTo((body) => body.scrollTop + delta * lineHeight),
      page: (delta) => scrollTo((body) => body.scrollTop + delta * body.clientHeight),
      edge: (which) =>
        scrollTo((body) => {
          if (which === "end") follow.current = true;
          return which === "home" ? 0 : body.scrollHeight;
        }),
    });
    return () => {
      window.removeEventListener("resize", onResize);
      controller.setCommandShellScroller(null);
    };
  }, [controller]);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body && follow.current) body.scrollTop = body.scrollHeight;
  }, [state.output]);

  useLayoutEffect(() => {
    setAnnounce(announceOf(state));
  }, [state.phase]);

  const status = statusOf(state);
  const toneClass =
    status.tone === "doing" ? "text-doing" : status.tone === "wait" ? "text-wait" : "";
  let body: ReactNode = null;
  if (state.phase === "failure") {
    body = state.error ? <span className="text-wait">{state.error}</span> : null;
  } else if (state.phase === "result") {
    const lines = parseAnsiOutput(state.output);
    body = hasVisibleOutput(lines) ? (
      lines.map((line, index) => <AnsiLineView key={index} line={line} />)
    ) : (
      <span className="text-[13px] text-muted">出力がありません</span>
    );
  } else if (state.output !== "") {
    body = parseAnsiOutput(state.output).map((line, index) => (
      <AnsiLineView key={index} line={line} />
    ));
  }

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="コマンドの実行結果"
      data-state={state.phase}
      tabIndex={-1}
      className="absolute inset-x-0 top-0 bottom-7 z-20 flex items-center justify-center bg-ink/60 outline-none"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) controller.closeCommandShellFromGround();
      }}
    >
      <span role="status" className="sr-only">
        {announce}
      </span>
      <section
        ref={frameRef}
        className={`flex max-w-full flex-col overflow-hidden rounded-lg border border-line border-l-2 bg-surface shadow-float ${borderTone(state)}`}
        style={{ width: "min(72rem, calc(100% - 2rem))", maxHeight: "calc(100% - 2rem)" }}
      >
        <header ref={headerRef} className="shrink-0 border-b border-line px-3 pt-2 pb-1.5">
          <div className="flex items-baseline gap-3">
            <span className="min-w-0 truncate font-mono text-[13px] font-bold text-ink">
              {state.read ? "r!" : "!"}
              {state.command}
            </span>
            <span className={`ml-auto shrink-0 text-[13px] font-bold ${toneClass}`}>
              {status.text}
            </span>
          </div>
          {state.shell !== null && state.cwd !== null ? (
            <div className="mt-0.5 break-all font-mono text-[12px] text-muted">
              {state.shell}　{state.cwd}
            </div>
          ) : null}
        </header>
        <div
          ref={bodyRef}
          role="region"
          aria-label="出力"
          onScroll={updateFollow}
          className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-all px-3 py-2 font-mono text-[14px] leading-6"
        >
          {body}
        </div>
        <footer
          ref={footerRef}
          className="shrink-0 border-t border-line px-3 py-1.5 text-[12px] text-muted"
        >
          <span>{hintsOf(state)}</span>
        </footer>
      </section>
    </div>
  );
}
