function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function firstLine(command: string): string {
  return command.split(/\r?\n/)[0] ?? "";
}

export function compactToolInput(name: string, input: unknown): unknown {
  const args = asObject(input);
  if (args === null) return input;
  if (name === "Bash") {
    if (typeof args.command !== "string") return input;
    const full = args.command;
    const compact: Record<string, unknown> = {
      command: args.run_in_background === true ? full : firstLine(full),
    };
    if (typeof args.description === "string") compact.description = args.description;
    if (typeof args.run_in_background === "boolean")
      compact.run_in_background = args.run_in_background;
    return compact;
  }
  if (name === "Edit" || name === "Write") {
    if (typeof args.file_path !== "string") return input;
    return { file_path: args.file_path };
  }
  return input;
}
