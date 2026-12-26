type InputObject = Record<string, unknown>;

function isObject(value: unknown): value is InputObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function firstLine(command: string): string {
  return command.split(/\r\n|\n/)[0] ?? "";
}

export function shrinkToolInput(name: string, input: unknown): unknown {
  if (!isObject(input)) return input;
  if (name === "Bash") {
    const result: InputObject = {};
    if (typeof input.command === "string")
      result.command = input.run_in_background ? input.command : firstLine(input.command);
    if ("description" in input) result.description = input.description;
    if (input.run_in_background) result.run_in_background = input.run_in_background;
    return result;
  }
  if (name === "Edit" || name === "Write") {
    return "file_path" in input ? { file_path: input.file_path } : {};
  }
  return input;
}
