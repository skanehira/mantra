import { firstKeys } from "../buffer/hints";
import type { KeymapEntry } from "../buffer/keymap/registry";
import type { ImeEngine } from "./engine";
import { ImeSession, type CandidateWindowModel, type PreeditPart } from "./session";

export type ImeStatus = "off" | "on" | "ascii";
export type ImePhase = "idle" | "reading" | "conversion" | "completion" | "selected";

export function imeKeyAction(status: ImeStatus, phase: ImePhase, action: string | undefined) {
  if (action === "prompt.ime.toggle") return action;
  if (status === "off" || !action) return;
  if (action === "prompt.ime.ascii") return action;
  if (phase === "idle") return;
  switch (action) {
    case "prompt.ime.next":
    case "prompt.ime.prev":
      return phase !== "reading" ? action : undefined;
    case "prompt.ime.completion.cancel":
      return phase === "selected" ? action : undefined;
    case "prompt.ime.segment.next":
    case "prompt.ime.segment.prev":
    case "prompt.ime.expand":
    case "prompt.ime.shrink":
      return phase === "conversion" ? action : undefined;
    default:
      return action;
  }
}

export type ImeBinding = {
  engine: ImeEngine;
  action: (keys: string) => string | undefined;
  entries: () => KeymapEntry[];
  notify: (message: string, kind: "error" | "info") => void;
};

export type ImeEditorHandle = {
  focus: () => void;
  receiveKey: (event: KeyboardEvent) => boolean;
  editKey: (event: KeyboardEvent) => boolean;
  flush: () => void;
  cancel: () => void;
  empty: () => boolean;
};

export type ImeRenderState = {
  status: ImeStatus;
  phase: ImePhase;
  window: CandidateWindowModel | null;
  preedit: PreeditPart[];
};

export type InputImeHost = {
  engine: ImeEngine;
  action: (keys: string) => string | undefined;
  notify: (message: string, kind: "error" | "info") => void;
  canReceive: () => boolean;
  insert: (text: string) => void;
  render: (state: ImeRenderState) => void;
  handlePrintable?: (char: string, state: { status: ImeStatus; empty: boolean }) => boolean;
};

export type InputIme = {
  status: () => ImeStatus;
  phase: () => ImePhase;
  empty: () => boolean;
  receive: (event: KeyboardEvent, token: string | null) => boolean;
  flush: () => void;
  discard: () => void;
  select: (index: number) => void;
  dispose: () => void;
};

function printable(event: KeyboardEvent): boolean {
  return (
    event.key.length === 1 &&
    event.key >= "!" &&
    event.key <= "~" &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey
  );
}

export function createInputIme(host: InputImeHost): InputIme {
  const { engine } = host;
  const session = new ImeSession(() => engine.port());
  const status = (): ImeStatus => (engine.enabled() ? (session.ascii() ? "ascii" : "on") : "off");
  const phase = (): ImePhase => {
    if (session.empty()) return "idle";
    if (session.converting()) return "conversion";
    if (session.completionSelected()) return "selected";
    return session.completionShown() ? "completion" : "reading";
  };
  const render = () => {
    const parts = session.preedit().filter(({ text }) => text !== "");
    host.render({ status: status(), phase: phase(), window: session.window(), preedit: parts });
  };
  const flush = () => {
    if (session.empty()) return;
    host.insert(session.commitAll());
    render();
  };
  const discard = () => {
    session.clear();
    render();
  };
  const actions: Record<string, () => boolean> = {
    "prompt.ime.convert": () => {
      if (session.convert() === "loading")
        host.notify("日本語入力の辞書を読み込んでいます", "info");
      return true;
    },
    "prompt.ime.commit": () => {
      host.insert(session.commit() ?? "");
      return true;
    },
    "prompt.ime.cancel": () => {
      session.cancel();
      return true;
    },
    "prompt.ime.next": () => {
      session.nextCandidate();
      return true;
    },
    "prompt.ime.prev": () => {
      session.prevCandidate();
      return true;
    },
    "prompt.ime.completion.cancel": () => {
      session.cancelCompletion();
      return true;
    },
    "prompt.ime.segment.next": () => (session.nextSegment(), true),
    "prompt.ime.segment.prev": () => (session.prevSegment(), true),
    "prompt.ime.expand": () => (session.expand(), true),
    "prompt.ime.shrink": () => (session.shrink(), true),
    "prompt.ime.katakana": () => {
      host.insert(session.katakana());
      return true;
    },
    "prompt.ime.alphabet": () => {
      host.insert(session.alphabet());
      return true;
    },
    "prompt.ime.backspace": () => {
      session.backspace();
      return true;
    },
    "prompt.ime.clear": () => {
      session.clear();
      return true;
    },
  };
  const toggle = () => {
    if (engine.enabled()) flush();
    engine.toggle();
  };
  const unsubscribe = engine.subscribe(() => {
    if (engine.enabled()) {
      session.refresh();
    } else {
      flush();
      session.cancel();
    }
    render();
  });
  render();
  return {
    status,
    phase,
    empty: () => session.empty(),
    receive(event, token) {
      if (!host.canReceive() || token === null) return false;
      const current = status();
      const action = imeKeyAction(current, phase(), host.action(token));
      if (action === "prompt.ime.toggle") {
        toggle();
        return true;
      }
      if (!engine.enabled()) return false;
      if (action === "prompt.ime.ascii") {
        host.insert(session.toggleAscii());
        render();
        return true;
      }
      if (action && actions[action]?.()) {
        render();
        return true;
      }
      if (printable(event)) {
        if (host.handlePrintable?.(event.key, { status: current, empty: session.empty() })) {
          render();
          return true;
        }
        if (!(/^[0-9]$/.test(event.key) && session.selectByNumber(event.key)))
          host.insert(session.type(event.key));
        render();
        return true;
      }
      flush();
      return false;
    },
    flush,
    discard,
    select(index) {
      session.select(index);
      render();
    },
    dispose() {
      unsubscribe();
      session.dispose();
    },
  };
}

export function imeWindowHints(entries: KeymapEntry[], model: CandidateWindowModel): string {
  const keys = (...actions: string[]) =>
    actions
      .map((action) => firstKeys(entries, "prompt-ime", `prompt.ime.${action}`))
      .filter((key) => key !== null)
      .join(" ");
  const hints: [string, string][] =
    model.kind === "conversion"
      ? [
          [keys("convert", "next"), "次"],
          [keys("prev"), "前"],
          [keys("commit"), "確定"],
        ]
      : [
          [keys("next", "prev"), "選ぶ"],
          [keys("commit"), "確定"],
        ];
  return hints
    .filter(([key]) => key)
    .map(([key, label]) => `${key} ${label}`)
    .join("　");
}

export function imeToggleKey(entries: KeymapEntry[]): string | null {
  return firstKeys(entries, "prompt-ime", "prompt.ime.toggle");
}
