import {
  commandShellOutputTooLong,
  commandShellUnreadable,
  maxCommandShellOutput,
} from "../../shared/api/command-shell";

const maxCsiParameters = 32;

export function switchesAlternateScreen(values: readonly number[]): boolean {
  return values.some((mode) => mode === 47 || mode === 1047 || mode === 1049);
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

  get appendText(): string {
    return readOutputText(this.text);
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

export function readOutputText(raw: string): string {
  const lines: string[] = [];
  let line = "";
  let carriage = false;
  let index = 0;
  const push = (char: string) => {
    if (carriage) {
      line = char;
      carriage = false;
    } else line += char;
  };
  while (index < raw.length) {
    const code = raw.charCodeAt(index);
    if (code === 0x1b) {
      const next = raw.charCodeAt(index + 1);
      if (next === 0x5b) {
        let end = index + 2;
        while (end < raw.length) {
          const c = raw.charCodeAt(end);
          if (c >= 0x40 && c <= 0x7e) break;
          end += 1;
        }
        index = end >= raw.length ? raw.length : end + 1;
        continue;
      }
      if (next === 0x5d) {
        let end = index + 2;
        while (end < raw.length) {
          if (raw.charCodeAt(end) === 0x07) {
            end += 1;
            break;
          }
          if (raw.charCodeAt(end) === 0x1b && raw.charCodeAt(end + 1) === 0x5c) {
            end += 2;
            break;
          }
          end += 1;
        }
        index = end;
        continue;
      }
      if (next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
        let end = index + 2;
        while (end < raw.length) {
          if (raw.charCodeAt(end) === 0x1b && raw.charCodeAt(end + 1) === 0x5c) {
            end += 2;
            break;
          }
          end += 1;
        }
        index = end;
        continue;
      }
      let end = index + 1;
      while (end < raw.length && raw.charCodeAt(end) >= 0x20 && raw.charCodeAt(end) <= 0x2f)
        end += 1;
      if (end < raw.length) end += 1;
      index = end;
      continue;
    }
    if (code >= 0x80 && code <= 0x9f) {
      index += 1;
      continue;
    }
    if (code === 0x0d) {
      if (raw.charCodeAt(index + 1) !== 0x0a) carriage = true;
      index += 1;
      continue;
    }
    if (code === 0x0a) {
      lines.push(line);
      line = "";
      carriage = false;
      index += 1;
      continue;
    }
    if (code === 0x08) {
      const last = line.codePointAt(line.length - 2);
      line = line.slice(0, last !== undefined && last > 0xffff ? -2 : -1);
      index += 1;
      continue;
    }
    if (code === 0x09) {
      push("\t");
      index += 1;
      continue;
    }
    if (code < 0x20 || code === 0x7f) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (end < raw.length) {
      const c = raw.charCodeAt(end);
      if (
        c === 0x1b ||
        c === 0x0a ||
        c === 0x0d ||
        c === 0x08 ||
        c === 0x09 ||
        c < 0x20 ||
        c === 0x7f ||
        (c >= 0x80 && c <= 0x9f)
      )
        break;
      end += 1;
    }
    for (const char of raw.slice(index, end)) push(char);
    index = end;
  }
  const full = [...lines, line].join("\n");
  return full.endsWith("\n") ? full.slice(0, -1) : full;
}
