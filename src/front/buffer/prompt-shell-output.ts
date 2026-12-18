import { maxResultLength, tooLong } from "./prompt-shell";

const maxCsiParameters = 32;
const unreadable = "テキストで出力するコマンドを使ってください";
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
      if (
        char === "h" &&
        modes?.values.some((mode) => mode === 47 || mode === 1047 || mode === 1049)
      )
        this.error = unreadable;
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
