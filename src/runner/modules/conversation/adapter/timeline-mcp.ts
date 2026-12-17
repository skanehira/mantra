import { z } from "zod";
import type { Hono } from "hono";
import type { OpenParams } from "../domain/agent-port";
import { isTimelineTool } from "./timeline-tools";
import { historyToolSchema } from "./history-tools";
import { toolName } from "./dsh-mapping";

export const timelineMcpName = "sukuna_timeline";
export const importMcpName = "sukuna_import";
type RelayName = typeof timelineMcpName | typeof importMcpName | "sukuna";
export const timelineMcpTokenKey = "SUKUNA_TIMELINE_TOKEN";
export const remindersSocketKey = "SUKUNA_REMINDERS_SOCKET";
export const remindersTokenKey = "SUKUNA_REMINDERS_TOKEN";
export const remindersEntryKey = "SUKUNA_REMINDERS_ENTRY";
export const remindersSessionKey = "SUKUNA_REMINDERS_SESSION";
export const isSessionMcpTool = (name: string) =>
  isTimelineTool(name) || historyToolSchema(name) !== undefined;

const reminderRequestSchema = z.discriminatedUnion("event", [
  z.object({ sessionId: z.string(), event: z.literal("request") }),
  z.object({
    sessionId: z.string(),
    event: z.literal("tool"),
    name: z.string(),
    callId: z.string(),
    succeeded: z.boolean(),
  }),
]);

type RelayConfig = {
  command: string;
  args: string[];
  env: Record<string, string>;
  required: true;
  default_tools_approval_mode: "approve";
};
type ReminderRun = { sessionId: string; timeline: OpenParams["timeline"] };
export type ReminderRelay = { env: Record<string, string> };

export type OpenedReminders = { relay: ReminderRelay; bind(sessionId: string): void };

export interface TimelineMcp {
  open(params: OpenParams, server?: RelayName): RelayConfig;
  close(config: RelayConfig): void;
  openReminders?(params: OpenParams, entry: string): OpenedReminders;
  closeReminders?(run: OpenedReminders): void;
}

export function createTimelineMcp(
  socket: string,
  relayPath: string,
  node: string,
  createToken: () => string,
) {
  const sessions = new Map<string, Pick<OpenParams, "context" | "appTools">>();
  const reminders = new Map<string, ReminderRun>();
  const mcp = {
    open({ context, appTools }, server = timelineMcpName) {
      const token = createToken();
      sessions.set(token, {
        context,
        appTools:
          server === "sukuna"
            ? appTools
            : appTools.filter(
                (tool) => isSessionMcpTool(tool.name) === (server === timelineMcpName),
              ),
      });
      return {
        command: node,
        args: [relayPath],
        env: { SUKUNA_TIMELINE_SOCKET: socket, [timelineMcpTokenKey]: token },
        required: true,
        default_tools_approval_mode: "approve",
      };
    },
    close(config) {
      sessions.delete(config.env[timelineMcpTokenKey]!);
    },
    openReminders({ timeline }, entry) {
      const token = createToken();
      const run: ReminderRun = { sessionId: "", timeline };
      reminders.set(token, run);
      return {
        relay: {
          env: {
            [remindersSocketKey]: socket,
            [remindersTokenKey]: token,
            [remindersEntryKey]: entry,
          },
        },
        bind(sessionId: string) {
          run.sessionId = sessionId;
        },
      };
    },
    closeReminders({ relay }) {
      reminders.delete(relay.env[remindersTokenKey]!);
    },
  } satisfies TimelineMcp;

  function register(app: Hono) {
    app.get("/timeline-mcp/tools", (c) => {
      const run = sessions.get(c.req.header("x-sukuna-timeline-token") ?? "");
      if (!run) return c.json({ error: "実行が見つかりません。" }, 401);
      return c.json({
        tools: run.appTools.map(({ name, description, input }) => ({
          name,
          description,
          inputSchema: z.toJSONSchema(z.strictObject(input), { io: "input" }),
        })),
      });
    });
    app.post("/timeline-mcp/tools", async (c) => {
      const token = c.req.header("x-sukuna-timeline-token") ?? "";
      const run = sessions.get(token);
      if (!run) return c.json({ error: "実行が見つかりません。" }, 401);
      const value = await c.req.json<unknown>().catch(() => null);
      const call = z
        .strictObject({ name: z.string(), arguments: z.unknown().optional() })
        .safeParse(value);
      if (sessions.get(token) !== run) return c.json({ error: "実行が見つかりません。" }, 401);
      const tool = call.success
        ? run.appTools.find(({ name }) => name === call.data.name)
        : undefined;
      const history = tool && historyToolSchema(tool.name);
      const args = call.success ? call.data.arguments : undefined;
      const input = history
        ? history.safeParse(args === undefined ? {} : args)
        : tool && z.strictObject(tool.input).safeParse(args ?? {});
      const result =
        tool && input?.success
          ? await tool.handler(input.data, run.context)
          : {
              text:
                history && input?.success === false
                  ? input.error.issues[0]!.message
                  : "このツールは使えません。",
              isError: true,
            };
      return c.json({
        isError: result.isError,
        content: [{ type: "text", text: result.text }],
        structuredContent: { sukunaAccepted: !result.isError },
      });
    });
    app.post("/dsh/reminders", async (c) => {
      const run = reminders.get(c.req.header("x-sukuna-timeline-token") ?? "");
      if (!run) return c.json({ error: "実行が見つかりません。" }, 401);
      const value = await c.req.json<unknown>().catch(() => null);
      const request = reminderRequestSchema.safeParse(value);
      if (!request.success) return c.json({ error: "要求を読めません。" }, 400);
      if (!run.sessionId || request.data.sessionId !== run.sessionId || !run.timeline)
        return c.json({ text: null });
      if (request.data.event === "request") {
        run.timeline.requestStarted();
        return c.json({ text: null });
      }
      const text = run.timeline.toolFinished({
        name: toolName(request.data.name),
        callId: request.data.callId,
        succeeded: request.data.succeeded,
      });
      return c.json({ text: text ?? null });
    });
  }

  return { ...mcp, register };
}
