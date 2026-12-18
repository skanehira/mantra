import type { BufferController } from "./controller";
import { firstKeys } from "./hints";
import { eventKey } from "./keymap/notation";
import { transition, type Phase, type ShellEvent, type ShellSpec } from "./prompt-shell";
import { ShellOutput, type ShellResult } from "./prompt-shell-output";
import type { ShellPort } from "./prompt-shell-client";
import { TerminalInput, TerminalNormal } from "./terminal";
import { lastOutputRow } from "./terminal-motions";
import { terminalText } from "../pages/terminal/terminal-lines";
import { NormalOverlay } from "../pages/terminal/terminal-page";
import {
  sendTerminalInput,
  type TerminalSurface,
  type TerminalMarker,
} from "../pages/terminal/terminal-client";
import { TERMINAL_INPUT_BYTES, type PromptShellOutput } from "../../shared/api/terminal";

type Options = {
  controller: BufferController;
  port: ShellPort;
  spec: ShellSpec;
  before: string;
  after: string;
  changed: () => void;
  accepts: (text: string) => boolean;
  finish: (focus: boolean, insert?: string) => void;
};

export class PromptSession {
  private phase: Phase = "draft";
  private readonly opts: Options;
  private readonly keyboard: TerminalInput;
  private readonly output = new ShellOutput();
  private connection?: ReturnType<ShellPort["connect"]>;
  private release?: () => void;
  private readonly stopLeave: () => void;
  private stopResize?: () => void;
  private marker?: TerminalMarker | null;
  private host?: HTMLDivElement;
  private panel?: HTMLDivElement;
  private queue = "";
  private writes = 0;
  private afterDraw?: () => void;
  private pendingSelection: KeyboardEvent[] = [];
  private count = "";
  private drawing = false;
  private command = "";
  private location = "";
  private search = "";
  private commandLine?: TerminalMarker | null;
  private initialSize?: { cols: number; rows: number };
  private size?: { cols: number; rows: number };
  surface?: TerminalSurface;
  normal?: TerminalNormal;
  result?: ShellResult;
  manual = false;
  constructor(opts: Options) {
    this.opts = opts;
    this.keyboard = new TerminalInput(opts.controller, this.input, () => this.leave());
    this.step("open");
    this.release = opts.controller.registerPromptShell(this);
    this.keyboard.enter();
    this.stopLeave = opts.port.onLeave(this.history);
  }
  private step(event: ShellEvent) {
    const { phase, effect } = transition(this.phase, event);
    this.phase = phase;
    return effect;
  }
  get starting() {
    return this.phase === "starting";
  }
  get selecting() {
    return this.phase === "select";
  }
  get title() {
    return this.result ? "実行結果" : this.selecting ? "出力を選ぶ" : "! コマンド";
  }
  get detail() {
    if (!this.result) return this.location;
    return [this.command, this.result.code ? "終了コード " + this.result.code : ""]
      .filter(Boolean)
      .join("　");
  }
  get body() {
    return this.opts;
  }
  get hints() {
    if (this.result) return "Enter 本文に挿入　Esc 結果を破棄";
    if (this.selecting)
      return this.search || "j k 移動　V 行を選ぶ　v 文字を選ぶ　Enter 結果を確認　Esc 本文に戻る";
    const back =
      firstKeys(this.opts.controller.entries(), "terminal", "terminal.normal") ??
      "Ctrl+Shift+Enter";
    return (
      (this.starting ? "" : "Tab 補完　Enter 実行　") +
      back +
      " " +
      (this.manual ? "出力を選ぶ" : "本文に戻る")
    );
  }
  attach = (panel: HTMLDivElement | null) => {
    this.panel = panel ?? undefined;
    if (!panel) return;
    panel.focus({ preventScroll: true });
    panel.scrollIntoView?.({ block: "nearest" });
  };
  mount = (host: HTMLDivElement | null) => {
    if (!host || this.host) return;
    this.host = host;
    void this.opts.port
      .load()
      .then((create) => {
        if (this.phase !== "starting") return;
        const term = (this.surface = create(host, this.keyboard.data));
        this.marker = term.marker(0);
        term.onKey((event) => {
          if (this.selecting || this.result) return false;
          if (event.type !== "keydown") return true;
          if (this.keyboard.intercept(event)) return false;
          if (event.ctrlKey && event.key === "[") {
            event.preventDefault();
            this.keyboard.data("\x1b");
            return false;
          }
          return true;
        });
        this.initialSize = this.size = term.fit();
        this.connection = this.opts.port.connect(
          { ...this.opts.spec.target, ...this.size },
          {
            frame: this.receive,
            close: () => {
              if (this.connection)
                this.fail("端末との接続が切れました。もう一度 ! で開いてください。");
            },
          },
        );
        this.stopResize = term.observe(this.fit);
        term.focus();
      })
      .catch(() => this.fail("端末を開けませんでした。もう一度 ! で開いてください。"));
  };
  private fit = () => {
    const term = this.surface;
    if (!term || this.step("resize") !== "fit") return;
    const next = term.fit();
    if (next.cols === this.size?.cols && next.rows === this.size.rows) return;
    this.size = next;
    if (this.phase === "terminal") this.connection?.send({ type: "resize", ...next });
    if (this.selecting) this.opts.changed();
  };
  focus = () => {
    if (this.step("reopen") !== "focus") return;
    if (this.selecting || this.result || !this.surface) this.panel?.focus();
    else this.surface.focus();
  };
  private history = () => this.finish("history");
  discard = () => this.finish("changed");
  private disconnect() {
    const active = this.connection;
    this.connection = undefined;
    active?.close();
  }
  private finish(event: ShellEvent) {
    const effect = this.step(event);
    if (effect === "none") return;
    this.disconnect();
    this.release?.();
    this.stopResize?.();
    this.marker?.dispose();
    this.commandLine?.dispose();
    this.keyboard.flush();
    this.surface?.dispose();
    this.stopLeave();
    this.opts.finish(effect !== "discard", effect === "insert" ? this.result?.text : undefined);
  }
  private fail(message: string) {
    if (this.phase === "draft") return;
    this.finish(this.selecting || this.result ? "cancel" : "failure");
    this.opts.controller.notify(message, "error");
  }
  private input = (data: string) => {
    const effect = this.step("input");
    if (effect === "hold") {
      if (/[\r\n]/.test(data)) {
        this.opts.controller.notify("端末が開くまで実行を待ってください", "error");
        return;
      }
      this.queue += data;
      if (new TextEncoder().encode(this.queue).length > TERMINAL_INPUT_BYTES)
        this.fail("起動中の入力は 64 KiB までです。もう一度 ! で開いて打ち直してください。");
    } else if (effect === "send") {
      if (data === "\r" && !this.output.started && this.surface) {
        this.manual = true;
        this.commandLine?.dispose();
        this.commandLine = this.surface.marker(this.surface.cursor().row);
        this.opts.changed();
      }
      sendTerminalInput((frame) => this.connection?.send(frame), data);
    }
  };
  private receive = (frame: PromptShellOutput) => {
    if (!this.connection) return;
    if (frame.type === "error") return this.fail(frame.message + " もう一度 ! で開いてください。");
    if (frame.type === "exit")
      return this.fail(
        "実行の終了を確認できないままシェルが終了しました。もう一度 ! で開いてください。",
      );
    if (frame.type === "opened") {
      if (this.step("opened") !== "flush") return;
      this.location = frame.shell + " " + frame.cwd;
      if (
        this.size &&
        (this.size.cols !== this.initialSize?.cols || this.size.rows !== this.initialSize.rows)
      )
        this.connection.send({ type: "resize", ...this.size });
      if (this.queue) this.input(this.queue);
      this.queue = "";
      this.opts.changed();
      return;
    }
    if (this.step("output") !== "draw") return;
    this.output.write(frame.data);
    if (this.output.error) return this.fail(this.output.error);
    if (this.output.started && this.manual) {
      this.manual = false;
      this.opts.changed();
    }
    const result = this.output.result;
    if (result) {
      this.disconnect();
      this.whenDrawn(() => {
        if (this.phase === "terminal") this.review(result);
      });
      return;
    }
    this.writes++;
    this.surface?.write(frame.data, () => {
      this.writes--;
      if (this.phase === "draft") return;
      this.fit();
      if (!this.writes) {
        const run = this.afterDraw;
        this.afterDraw = undefined;
        run?.();
      }
    });
  };
  private whenDrawn(run: () => void) {
    if (this.writes) this.afterDraw = run;
    else run();
  }
  private review(result: ShellResult) {
    if (!this.opts.accepts(result.text)) return this.finish("cancel");
    if (this.step(this.selecting ? "selected" : "finished") !== "show") return;
    this.disconnect();
    this.stopResize?.();
    if (this.surface && this.commandLine && !this.commandLine.disposed()) {
      const point = { row: this.commandLine.line(), col: 0 };
      this.command = terminalText(this.surface.rows(), { mode: "line", from: point, to: point });
    }
    this.result = result;
    this.opts.controller.update({ mode: "TERMINAL" });
    this.opts.changed();
  }
  private leave() {
    const term = this.surface;
    if (!this.manual || !term) return this.finish("cancel");
    if (this.step("pick") !== "freeze") return;
    this.disconnect();
    term.setNormal(true);
    this.panel?.focus();
    this.whenDrawn(() => {
      if (!this.selecting) return;
      if (this.marker?.disposed())
        return this.fail("出力の先頭が失われました。出力を絞って実行してください");
      const draw = (fn: () => void) => {
        this.drawing = true;
        try {
          fn();
        } finally {
          this.drawing = false;
        }
      };
      const normal = (this.normal = new TerminalNormal(
        this.opts.controller,
        {
          ...term,
          select: (col, row, length) => draw(() => term.select(col, row, length)),
          selectLines: (from, to) => draw(() => term.selectLines(from, to)),
          clearSelection: () => draw(() => term.clearSelection()),
        },
        { side: "prompt", text: terminalText, changed: this.opts.changed },
      ));
      normal.enter();
      normal.place(lastOutputRow(term.rows(), 0));
      for (const event of this.pendingSelection) {
        if (!this.selecting) break;
        this.selectionKey(event);
      }
      this.pendingSelection = [];
      if (!this.selecting) return;
      term.onSelectionChange(() => {
        if (!this.selecting || this.drawing) return;
        const range = term.selectionRange();
        if (range) normal.dragged(range.start, range.end);
      });
      term.onChange((change) => {
        if (!this.selecting) return;
        if (change === "scroll") this.opts.changed();
        else normal.reset();
      });
    });
    this.opts.changed();
  }
  paste = (event: React.ClipboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (this.selecting || this.result) return;
    const text = event.clipboardData.getData("text/plain");
    if (/[\r\n]/.test(text)) {
      this.opts.controller.notify(
        this.starting ? "端末が開くまで実行を待ってください" : "複数行の貼り付けはできません",
        "error",
      );
      return;
    }
    this.keyboard.data(text);
  };
  mouseDown = (event: React.MouseEvent) => {
    if (!this.selecting || !this.normal || !this.host) return;
    const geometry = this.surface?.geometry();
    if (!geometry || !this.surface) return;
    const box = this.host.getBoundingClientRect();
    this.normal.click({
      row:
        this.surface.viewport().top +
        Math.floor((event.clientY - box.top - geometry.top) / geometry.height),
      col: Math.floor((event.clientX - box.left - geometry.left) / geometry.width),
    });
  };
  mouseUp = () => {
    if (this.selecting) this.panel?.focus();
  };
  key = (event: React.KeyboardEvent) => {
    const native = event.nativeEvent;
    if (!this.selecting && !this.result) {
      if (event.target !== this.host && event.target !== this.panel) return;
      if (!native.metaKey && !native.isComposing) {
        event.preventDefault();
        this.keyboard.receive(native);
      }
      return;
    }
    const key = eventKey(native);
    if (!key || native.isComposing) return;
    if (
      this.result &&
      ["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End"].includes(event.key)
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "<Esc>") return this.finish("cancel");
    if (native.repeat && native.key === "Enter") return;
    if (this.result) {
      if (key === "<CR>") this.finish(this.opts.accepts(this.result.text) ? "confirm" : "cancel");
      return;
    }
    this.selectionKey(native);
  };
  private selectionKey(native: KeyboardEvent) {
    if (!this.normal) {
      this.pendingSelection.push(native);
      return;
    }
    const key = eventKey(native);
    if (!key) return;
    if (this.search) {
      if (key === "<CR>") {
        if (this.search.startsWith(":"))
          this.normal.place(Math.max(0, Number(this.search.slice(1)) - 1));
        else {
          const query = this.search.slice(1);
          const direction = this.search.startsWith("/") ? 1 : -1;
          this.opts.controller.lastSearch = { query, direction };
          this.normal.search(query, direction, false);
        }
        this.search = "";
      } else if (key === "<BS>") this.search = this.search.slice(0, -1);
      else if (native.key.length === 1 && (!this.search.startsWith(":") || /^\d$/.test(native.key)))
        this.search += native.key;
      this.opts.changed();
    } else if (key === "<CR>") {
      const selected = this.normal.selectedQuote();
      if (!selected?.text) return this.opts.controller.notify("出力を選んでください", "error");
      this.review({ text: selected.text });
    } else if (key === "/" || key === "?" || key === ":") {
      this.search = key;
      this.opts.changed();
    } else if (/^\d$/.test(key) && (key !== "0" || this.count)) {
      this.count = (this.count + key).slice(0, 5);
    } else {
      this.normal.builtin(key, this.count ? Number(this.count) : undefined);
      this.count = "";
    }
  }
}

export function PromptShell({ session }: { session: PromptSession }) {
  return (
    <div className="max-h-[45vh] overflow-y-auto px-3 py-2 whitespace-pre-wrap break-all">
      {session.body.before}
      <div className="my-1 rounded-r-md border-l-2 border-doing bg-surface px-2 py-1 font-mono text-[14px] leading-6">
        {session.starting ? <span>起動中</span> : null}
        <div
          key={session.result ? "review" : "terminal"}
          role="region"
          aria-label={session.title}
          tabIndex={-1}
          ref={session.attach}
          className="relative max-h-40 overflow-auto outline-none"
          onKeyDownCapture={session.key}
          onPasteCapture={session.paste}
        >
          {session.result ? (
            session.result.text
          ) : (
            <>
              <div
                className="relative"
                tabIndex={-1}
                ref={session.mount}
                onMouseDown={session.mouseDown}
                onMouseUp={session.mouseUp}
              />
              {session.selecting && session.normal && session.surface ? (
                <NormalOverlay prompt normal={session.normal} surface={session.surface} />
              ) : null}
            </>
          )}
        </div>
      </div>
      {session.body.after}
    </div>
  );
}
