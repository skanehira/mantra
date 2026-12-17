import { z } from "zod";
import type { AgentOutput, DiffOutput, PermissionRequest } from "../domain/agent-port";

import { dshProtocol, type DshConfig, type DshSubagent } from "./dsh-protocol";
import type { ApiProvider, ModelInfo } from "../../../../shared/agent";

const write = z.object({ file_path: z.string(), content: z.string() });
const edit = z.object({ file_path: z.string(), old_string: z.string(), new_string: z.string() });
const imageMediaTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const canonicalBase64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
function resultImages(
  content: readonly { content?: { type: string; data?: string; mimeType?: string } }[],
): { images: { mediaType: string; data: Buffer }[]; omittedImages: number } {
  const images: { mediaType: string; data: Buffer }[] = [];
  let omittedImages = 0;
  for (const { content: block } of content) {
    if (block?.type !== "image") continue;
    const { data, mimeType } = block;
    if (
      data &&
      canonicalBase64.test(data) &&
      mimeType !== undefined &&
      imageMediaTypes.includes(mimeType)
    )
      images.push({ mediaType: mimeType, data: Buffer.from(data, "base64") });
    else omittedImages++;
  }
  return { images, omittedImages };
}
const tools = new Map<string, [string, z.ZodType]>([
  ["bash", ["Bash", z.object({ command: z.string() })]],
  ["write", ["Write", write]],
  ["read", ["Read", z.object({ file_path: z.string() })]],
  ["edit", ["Edit", edit]],
  ["grep", ["Grep", z.object({ pattern: z.string(), path: z.string().optional() })]],
  ["glob", ["Glob", z.object({ pattern: z.string() })]],
  ["subagent", ["Agent", z.unknown()]],
]);

export function toolName(name: string) {
  return tools.get(name)?.[0] ?? name;
}

export function mapTool(name: string, input: unknown) {
  const tool = tools.get(name);
  if (tool) {
    const parsed = tool[1].safeParse(input);
    return { name: tool[0], input: parsed.success ? parsed.data : input };
  }
  return { name, input };
}

export function toolDiff(tool: ReturnType<typeof mapTool>): DiffOutput | null {
  if (tool.name === "Write") {
    const parsed = write.safeParse(tool.input);
    return parsed.success
      ? { path: parsed.data.file_path, change: "create", content: parsed.data.content, hunks: [] }
      : null;
  }
  if (tool.name !== "Edit") return null;
  const parsed = edit.safeParse(tool.input);
  if (!parsed.success) return null;
  const before = parsed.data.old_string.split("\n");
  const after = parsed.data.new_string.split("\n");
  return {
    path: parsed.data.file_path,
    change: "update",
    hunks: [
      {
        old_start: 1,
        old_lines: before.length,
        new_start: 1,
        new_lines: after.length,
        lines: before.map((line) => "-" + line).concat(after.map((line) => "+" + line)),
      },
    ],
  };
}

export const routes: Record<ApiProvider, string> = {
  spark: "spark",
  "ollama-cloud": "ollama-cloud",
  "deepseek-cloud": "deepseek-official",
};

export function configFrom({ configOptions }: DshConfig, probe = false) {
  const model = configOptions.find((c) => c.id === "model");
  const effort = configOptions.find((c) => c.id === "reasoning_effort");
  const levels = dshProtocol.choices.safeParse(effort?.options);
  const choices = dshProtocol.groups.parse(model?.options).flatMap((group) => {
    if (probe && group.options.length === 1 && group.options[0]?.value === model?.currentValue)
      return [];
    const provider = Object.entries(routes).find(([, id]) => id === group.group)?.[0] as
      | ApiProvider
      | undefined;
    if (!provider) return [];
    return group.options.map(({ name, value }, i) => {
      const [route, id] = dshProtocol.route.parse(JSON.parse(value));
      if (route !== group.group)
        throw new Error("DeepSeek Harness のモデルの接続先が一致しません。");
      const info: ModelInfo = { id, displayName: name, apiProvider: provider, isDefault: i === 0 };
      return { info, value };
    });
  });
  return {
    choices,
    current: model?.currentValue,
    effort: typeof effort?.currentValue === "string" ? effort.currentValue : null,
    supportsMaxEffort: levels.success && levels.data.some(({ value }) => value === "max"),
  };
}

export class DshMapping {
  private tools = new Map<string, PermissionRequest>();
  private messages = new Map<string, number>();
  private mainSubagentLaunches = new Set<string>();
  private size?: number;
  model: string;
  constructor(model: string) {
    this.model = model;
  }
  permission(toolCallId: string) {
    return this.tools.get(toolCallId);
  }
  contextWindows() {
    return this.size === undefined ? {} : { [this.model]: this.size };
  }
  finish() {
    this.tools.clear();
    this.messages.clear();
    this.mainSubagentLaunches.clear();
  }
  update(
    update: Record<string, unknown> & { sessionUpdate: string },
  ): AgentOutput | AgentOutput[] | undefined {
    const subagent = dshProtocol.subagent.safeParse(update).data?._meta?.acpSubagent;
    if (subagent) return this.subagentUpdate(update, subagent);
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const { messageId, content } = dshProtocol.text.parse(update);
        const text = this.assistantText(messageId, content, "");
        if (text) return { ...text, parentToolUseId: null };
        return;
      }
      case "usage_update": {
        const { used, size } = dshProtocol.usage.parse(update);
        this.size = size;
        return { kind: "context_usage", tokens: used, model: this.model };
      }
      case "tool_call":
        return this.toolCall(update, "", null);
      case "tool_call_update":
        return this.toolResult(update, "", null);
    }
  }
  private assistantText(
    messageId: string,
    content: { type: string; text?: string },
    prefix: string,
  ): Extract<AgentOutput, { kind: "assistant_text" }> | undefined {
    if (content.type !== "text" || content.text === undefined) return;
    const key = prefix + messageId;
    const index = this.messages.get(key) ?? 0;
    this.messages.set(key, index + 1);
    return {
      kind: "assistant_text",
      uuid: `${prefix}${messageId}:text:${index}`,
      parentToolUseId: null,
      text: content.text,
    };
  }
  private toolCall(
    update: Record<string, unknown>,
    prefix: string,
    parentToolUseId: string | null,
  ): Extract<AgentOutput, { kind: "tool_use" }> {
    const { toolCallId: id, title, rawInput } = dshProtocol.call.parse(update);
    const { name, input } = mapTool(title, rawInput);
    const reason = dshProtocol.justification.safeParse(rawInput);
    this.tools.set(id, {
      requestId: id,
      toolName: name,
      input,
      fromSubagent: false,
      ...(reason.success ? { reason: reason.data.justification } : {}),
    });
    if (parentToolUseId === null && name === "Agent") this.mainSubagentLaunches.add(id);
    return {
      kind: "tool_use",
      uuid: prefix + id + ":tool",
      toolUseId: id,
      name,
      input,
      parentToolUseId,
    };
  }
  private toolResult(
    update: Record<string, unknown>,
    prefix: string,
    parentToolUseId: string | null,
  ): Extract<AgentOutput, { kind: "tool_result" }> | undefined {
    const { toolCallId: id, status, content } = dshProtocol.result.parse(update);
    if (status !== "completed" && status !== "failed") return;
    const previous = this.tools.get(id);
    this.tools.delete(id);
    const isError = status === "failed";
    const { images, omittedImages } = resultImages(content ?? []);
    return {
      kind: "tool_result",
      uuid: prefix + id + ":result",
      toolUseId: id,
      parentToolUseId,
      isError,
      content: (content ?? [])
        .map((item) => (item.content?.type === "text" ? item.content.text : ""))
        .join(""),
      images,
      omittedImages,
      diff:
        !isError && previous ? toolDiff({ name: previous.toolName, input: previous.input }) : null,
    };
  }
  private subagentUpdate(
    update: Record<string, unknown> & { sessionUpdate: string },
    subagent: DshSubagent,
  ): AgentOutput | AgentOutput[] | undefined {
    const parentToolUseId = subagent.parentToolUseId ?? null;
    const prefix = `subagent:${subagent.id}:`;
    if (update.sessionUpdate === "tool_call" && subagent.started) {
      const callId = subagent.callId ?? null;
      return [
        {
          kind: "background_task",
          taskId: subagent.id,
          running: true,
          toolUseId: parentToolUseId,
          parentTaskId: null,
        },
        {
          kind: "subagent_started",
          uuid: `${subagent.id}:subagent_started:${subagent.runId}`,
          taskId: subagent.id,
          runId: subagent.runId,
          toolUseId: callId,
          background: parentToolUseId !== null && this.mainSubagentLaunches.has(parentToolUseId),
          description: subagent.description ?? "",
          subagentType: subagent.subagentType ?? null,
          prompt: subagent.prompt ?? null,
        },
      ];
    }
    if (update.sessionUpdate === "tool_call_update" && subagent.ended) {
      const { ended } = subagent;
      return [
        {
          kind: "background_task",
          taskId: subagent.id,
          running: false,
          toolUseId: parentToolUseId,
          parentTaskId: null,
        },
        {
          kind: "subagent_ended",
          uuid: `${subagent.id}:subagent_ended:${subagent.runId}`,
          taskId: subagent.id,
          runId: subagent.runId,
          status: ended.status,
          summary: ended.summary,
          usage: ended.usage
            ? {
                totalTokens: 0,
                toolUses: ended.usage.toolUses,
                durationMs: ended.usage.durationMs,
              }
            : null,
        },
      ];
    }
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const { messageId, content } = dshProtocol.text.parse(update);
        const text = this.assistantText(messageId, content, prefix);
        return text && { ...text, parentToolUseId };
      }
      case "tool_call":
        return this.toolCall(update, prefix, parentToolUseId);
      case "tool_call_update":
        return this.toolResult(update, prefix, parentToolUseId);
    }
  }
}
