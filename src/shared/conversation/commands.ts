import type { RecordedEvent } from "./subagents";
export type { RecordedEvent } from "./subagents";

export type CommandStatus =
  | "unknown"
  | "running"
  | "unresponsive"
  | "completed"
  | "failed"
  | "stopped";

export type Command = {
  id: string;
  description: string;
  command: string | null;
  status: CommandStatus;
  startedAt: number;
  startSeq: number;
  endedAt: number | null;
};

type BackgroundTasksEvent = Extract<RecordedEvent, { type: "background_tasks" }>;
type ToolUseEvent = Extract<RecordedEvent, { type: "tool_use" }>;
type TaskEntry = BackgroundTasksEvent["payload"]["tasks"][number];

function stopsTasks(event: RecordedEvent): boolean {
  if (event.type === "stopped")
    return (
      event.payload.tasks_stopped === true ||
      event.payload.reason === "user" ||
      event.payload.reason === "restarted"
    );
  return event.type === "user_message" && event.payload.origin === "interrupt";
}

function taskEntry(event: BackgroundTasksEvent, taskId: string): TaskEntry | undefined {
  return event.payload.tasks.find((task) => task.task_id === taskId);
}

function bashCommand(event: ToolUseEvent): string | null {
  if (event.payload.name !== "Bash") return null;
  const input = event.payload.input;
  if (input === null || typeof input !== "object") return null;
  const command = (input as Record<string, unknown>).command;
  return typeof command === "string" && command.trim() !== "" ? command : null;
}

function launchedCommand(events: readonly RecordedEvent[], toolUseId: string): string | null {
  for (const event of events) {
    if (event.type !== "tool_use" || event.payload.tool_use_id !== toolUseId) continue;
    const command = bashCommand(event);
    if (command !== null) return command;
  }
  return null;
}

function matchingCommand(
  events: readonly RecordedEvent[],
  description: string,
  beforeSeq: number,
): string | null {
  if (description === "") return null;
  const matches: string[] = [];
  for (const event of events) {
    if (event.type !== "tool_use" || event.seq >= beforeSeq) continue;
    if (event.payload.parent_tool_use_id !== null) continue;
    const input = event.payload.input;
    if (input === null || typeof input !== "object") continue;
    if ((input as Record<string, unknown>).description !== description) continue;
    const command = bashCommand(event);
    if (command !== null) matches.push(command);
  }
  return matches.length === 1 ? matches[0]! : null;
}

function commandText(
  events: readonly RecordedEvent[],
  records: readonly BackgroundTasksEvent[],
  taskId: string,
): { description: string; command: string | null } {
  let toolUseId: string | null = null;
  let description = "";
  for (const record of records) {
    const entry = taskEntry(record, taskId);
    if (!entry) continue;
    description = entry.description;
    if (typeof entry.tool_use_id === "string" && entry.tool_use_id !== "")
      toolUseId = entry.tool_use_id;
  }
  const first = records.find((record) => taskEntry(record, taskId) !== undefined)!;
  const launched = toolUseId === null ? null : launchedCommand(events, toolUseId);
  return {
    description,
    command: launched ?? matchingCommand(events, description, first.seq),
  };
}

function commandFirstLine(command: string): string {
  for (const line of command.split(/\r\n?|\n/)) {
    const text = line.trim();
    if (text !== "") return text;
  }
  return "(コマンドなし)";
}

export function commandDisplayName(command: Pick<Command, "description" | "command">): string {
  if (command.description !== "") return command.description;
  return command.command !== null ? commandFirstLine(command.command) : "(コマンドなし)";
}

export function commandDetailText(command: Pick<Command, "description" | "command">): string {
  if (command.command !== null) return command.command;
  return command.description !== "" ? command.description : "(コマンドなし)";
}

export function collectCommands(events: readonly RecordedEvent[]): Command[] {
  const records = events.filter(
    (event): event is BackgroundTasksEvent => event.type === "background_tasks",
  );
  const latest = records.at(-1);
  const ended = new Map<string, Extract<RecordedEvent, { type: "background_command_ended" }>>();
  for (const event of events)
    if (event.type === "background_command_ended") ended.set(event.payload.task_id, event);

  const ids = new Set<string>();
  for (const record of records)
    for (const entry of record.payload.tasks)
      if (entry.task_type === "local_bash") ids.add(entry.task_id);

  const commands: Command[] = [];
  for (const id of ids) {
    const containing = records.filter((record) => taskEntry(record, id) !== undefined);
    const first = containing[0]!;
    const lastRecord = containing.at(-1)!;
    const last = taskEntry(lastRecord, id)!;
    if (last.counted === "child" || last.counted === "ambient") continue;
    const startedAt = taskEntry(first, id)!.started_at ?? first.createdAt;
    const ending = ended.get(id);
    const latestContains = latest !== undefined && taskEntry(latest, id) !== undefined;
    let status: CommandStatus;
    let endedAt: number | null = null;
    if (ending) {
      status = ending.payload.status;
      endedAt = ending.createdAt;
    } else {
      const lastSeq = lastRecord.seq;
      const disappearance = records.find((record) => record.seq > lastSeq)?.seq ?? Infinity;
      const stop = events.find(
        (event) => event.seq > lastSeq && event.seq < disappearance && stopsTasks(event),
      );
      if (stop) {
        status = "stopped";
        endedAt = stop.createdAt;
      } else if (!latestContains) {
        status = "unknown";
      } else if (last.counted === "alive") {
        status = "running";
      } else if (last.counted === "unresponsive") {
        status = "unresponsive";
      } else if (last.counted === "stopped") {
        status = "stopped";
      } else {
        status = "unknown";
      }
    }
    const { description, command } = commandText(events, containing, id);
    commands.push({
      id,
      description,
      command,
      status,
      startedAt,
      startSeq: first.seq,
      endedAt,
    });
  }
  return commands.sort((a, b) => b.startSeq - a.startSeq);
}
