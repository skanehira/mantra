import {
  commandShellOutputTooLong,
  commandShellUnreadable,
  maxCommandShellOutput,
} from "../../shared/api/command-shell";
import { maxResultLength, tooLong } from "./prompt-shell";

const maxCsiParameters = 32;
const unreadable = "テキストで出力するコマンドを使ってください";
export function switchesAlternateScreen(values: readonly number[]): boolean {
  return values.some((mode) => mode === 47 || mode === 1047 || mode === 1049);
}
export type ShellResult = { text: string; code?: number };
export class ShellOutput {
  started = false;
  result?: ShellResult;
  error?: string;
  private sequence: "text" | "escape" | "osc" | "string" | "csi" | "charset" = "text";
  private control = "";
  private escape = false;
  private modes?: { values: number[]; skipDigits: boolean };
  private lines = "";
  private line = "";
  private carriage = false;
  write(data: string) {
    for (const char of data) {
      if (this.error || this.result) return;
      if (this.sequence === "csi" || this.sequence === "escape") {
        if (
          char === "\x1b" ||
          char === "\x18" ||
          char === "\x1a" ||
          (char >= "\x80" && char <= "\x9f")
        ) {
          this.modes = undefined;
          this.sequence = char === "\x1b" ? "escape" : "text";
        }
        if (char < " " || char === "\x7f") continue;
      }
      if (char >= "\x80" && char <= "\x9f") {
        if (char === "\x9c") {
          if (this.sequence === "osc") this.marker(this.control);
          this.sequence = "text";
        } else if (char === "\x9b" || char === "\x9d" || "\x90\x98\x9e\x9f".includes(char)) {
          this.control = "";
          this.sequence = char === "\x9b" ? "csi" : char === "\x9d" ? "osc" : "string";
        }
        this.escape = false;
        continue;
      }
      switch (this.sequence) {
        case "text":
          if (char === "\x1b") this.sequence = "escape";
          else if (char === "\0" || char === "\ufffd") this.error = unreadable;
          else if (this.started) this.append(char);
          break;
        case "escape":
          this.control = "";
          if (char === "[") this.sequence = "csi";
          else if (char === "]") this.sequence = "osc";
          else if ("P^_X".includes(char)) this.sequence = "string";
          else this.sequence = char < "0" ? "charset" : "text";
          break;
        case "charset":
          if (char >= "/") this.sequence = "text";
          break;
        case "csi":
          this.csi(char);
          break;
        case "osc":
        case "string":
          if ((this.escape && char === "\\") || char === "\x07") {
            if (this.sequence === "osc") this.marker(this.control);
            this.sequence = "text";
            this.escape = false;
          } else {
            this.escape = char === "\x1b";
            if (!this.escape && this.control.length < 80) this.control += char;
          }
      }
    }
  }
  private csi(char: string) {
    const modes = this.modes;
    if (char >= "@" && char <= "~") {
      if (char === "h" && modes && switchesAlternateScreen(modes.values)) this.error = unreadable;
      if (char === "K" && this.started && (this.carriage || this.control === "2")) this.line = "";
      this.modes = undefined;
      this.sequence = "text";
    } else if (!modes) {
      if (char === "?" && !this.control) this.modes = { values: [0], skipDigits: false };
      else if (this.control.length < 80) this.control += char;
    } else if (char === ";") {
      modes.skipDigits = modes.values.length === maxCsiParameters;
      if (!modes.skipDigits) modes.values.push(0);
    } else if (char === ":") modes.skipDigits = true;
    else if (char >= "0" && char <= "9") {
      const index = modes.values.length - 1;
      if (!modes.skipDigits) modes.values[index] = modes.values[index] * 10 + Number(char);
    } else {
      this.modes = undefined;
      this.control = char;
    }
  }
  private marker(value: string) {
    if (!this.started && /^133;C(?:;|$)/.test(value)) this.started = true;
    const match = /^133;D(?:;(-?\d+))?(?:;|$)/.exec(value);
    if (this.started && match) {
      const text = this.lines + this.line;
      this.result = {
        text: text.endsWith("\n") ? text.slice(0, -1) : text,
        ...(match[1] !== undefined ? { code: Number(match[1]) } : {}),
      };
    }
  }
  private append(char: string) {
    if (char === "\r") {
      this.carriage = true;
      return;
    }
    if (char === "\n") {
      this.lines += this.line + "\n";
      this.line = "";
    } else if (char === "\b") {
      const last = this.line.codePointAt(this.line.length - 2);
      this.line = this.line.slice(0, last !== undefined && last > 0xffff ? -2 : -1);
    } else if (char === "\t" || (char >= " " && char !== "\x7f")) {
      this.line = this.carriage ? char : this.line + char;
    } else return;
    this.carriage = false;
    if (this.lines.length + this.line.length > maxResultLength + (char === "\n" ? 1 : 0))
      this.error = tooLong;
  }
}

function csiParameters(sequence: string): number[] {
  const values: number[] = [];
  for (const parameter of sequence.split(";")) {
    if (values.length >= maxCsiParameters) break;
    const main = parameter.split(":")[0] ?? "";
    if (/^\d+$/.test(main)) values.push(Number(main));
  }
  return values;
}

export class CommandShellOutput {
  text = "";
  error?: string;
  private sequence: "text" | "escape" | "osc" | "string" | "csi" | "charset" = "text";
  private csi = "";
  private escape = false;
  private count = 0;

  write(data: string): string {
    const start = this.text.length;
    for (const char of data) {
      if (this.error) break;
      this.consume(char);
    }
    return this.text.slice(start);
  }

  private append(char: string, raw = false) {
    if (raw) {
      this.text += char;
      return;
    }
    if (this.count + 1 > maxCommandShellOutput) {
      this.error = commandShellOutputTooLong;
      return;
    }
    this.count += 1;
    this.text += char;
  }

  private consume(char: string) {
    const code = char.codePointAt(0)!;
    switch (this.sequence) {
      case "text":
        if (char === "\x1b") {
          this.sequence = "escape";
          this.csi = "";
          this.escape = false;
          return;
        }
        if (char === "\0" || char === "�") {
          this.error = commandShellUnreadable;
          return;
        }
        if (code >= 0x80 && code <= 0x9f) return;
        if (char === "\n" || char === "\r" || char === "\b" || char === "\t") {
          this.append(char);
          return;
        }
        if (code < 0x20 || code === 0x7f) return;
        this.append(char);
        return;
      case "escape":
        if (char === "[") {
          this.sequence = "csi";
          this.csi = "";
        } else if (char === "]") {
          this.sequence = "osc";
          this.escape = false;
        } else if ("P^_X".includes(char)) {
          this.sequence = "string";
          this.escape = false;
        } else if (char >= " " && char <= "/") {
          this.sequence = "charset";
        } else if (char === "\x1b") {
          this.sequence = "escape";
        } else {
          this.sequence = "text";
        }
        return;
      case "charset":
        if (char >= "0") this.sequence = "text";
        return;
      case "csi":
        if (code >= 0x40 && code <= 0x7e) {
          this.finishCsi(char);
          this.sequence = "text";
          return;
        }
        if (char === "\x1b") {
          this.sequence = "escape";
          return;
        }
        if (code < 0x20 || code === 0x7f) return;
        if (this.csi.length < 80) this.csi += char;
        return;
      case "osc":
      case "string":
        if ((this.escape && char === "\\") || (this.sequence === "osc" && char === "\x07")) {
          this.sequence = "text";
          this.escape = false;
          return;
        }
        this.escape = char === "\x1b";
        return;
    }
  }

  private finishCsi(final: string) {
    if (final === "m" && /^[0-9;:]*$/.test(this.csi)) {
      this.append(`\x1b[${this.csi}m`, true);
      return;
    }
    if (final === "h" && this.csi.startsWith("?")) {
      if (switchesAlternateScreen(csiParameters(this.csi.slice(1))))
        this.error = commandShellUnreadable;
    }
  }
}
