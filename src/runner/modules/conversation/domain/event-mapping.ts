import type { ConversationEvent } from "../../../../shared/events";
import { reviewFindingToolName } from "../../../../shared/api/lessons";
import type { AgentOutput, TokenUsage } from "../../../../shared/agent-port";
function cut(text: string, limit: number): string {
  const encoded = new TextEncoder().encode(text);
  if (encoded.length <= limit) return text;
  let end = limit;
  while ((encoded[end] & 0xc0) === 0x80) end--;
  return new TextDecoder("utf-8", { fatal: true }).decode(encoded.slice(0, end));
}
function cutInput(value: unknown): unknown {
  if (typeof value === "string") return cut(value, 16 * 1024);
  if (Array.isArray(value)) return value.map(cutInput);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cutInput(v)]));
  return value;
}
type ToolResultOutput = Extract<AgentOutput, { kind: "tool_result" }>;
function tokenCounts(usage: TokenUsage) {
  return {
    input_tokens: usage.inputTokens,
    output_tokens: usage.outputTokens,
    cache_creation_input_tokens: usage.cacheCreationInputTokens,
    cache_read_input_tokens: usage.cacheReadInputTokens,
  };
}

export function subagentEvent(
  output: Extract<AgentOutput, { kind: "subagent_started" | "subagent_ended" }>,
  agentToolUseId: string | null,
): ConversationEvent {
  if (output.kind === "subagent_started") {
    const prompt = output.prompt === null ? null : cut(output.prompt, 16 * 1024);
    return {
      type: "subagent_started",
      sdkUuid: `${output.uuid}:subagent_started`,
      payload: {
        task_id: output.taskId,
        run_id: output.runId,
        agent_tool_use_id: agentToolUseId,
        tool_use_id: output.toolUseId,
        background: output.background,
        description: output.description,
        subagent_type: output.subagentType,
        prompt,
        prompt_truncated: prompt !== output.prompt,
      },
    };
  }
  const summary = cut(output.summary, 65536);
  return {
    type: "subagent_ended",
    sdkUuid: `${output.uuid}:subagent_ended`,
    payload: {
      task_id: output.taskId,
      run_id: output.runId,
      agent_tool_use_id: agentToolUseId,
      status: output.status,
      summary,
      truncated: summary !== output.summary,
      ...(output.tokens && {
        tokens: {
          agent: output.tokens.agent,
          api_provider: output.tokens.apiProvider,
          model: output.tokens.model,
          ...tokenCounts(output.tokens),
        },
      }),
      usage: output.usage && {
        tool_uses: output.usage.toolUses,
        duration_ms: output.usage.durationMs,
      },
    },
  };
}
const toolImageBytes = 5 * 1024 * 1024;
const toolImagesPerResult = 20;
export async function toolResultEvents(
  output: ToolResultOutput,
  save: (
    image: ToolResultOutput["images"][number],
  ) => Promise<{ id: string; mediaType: string } | null> | { id: string; mediaType: string } | null,
  options: { skipImages?: boolean } = {},
): Promise<ConversationEvent[]> {
  if (options.skipImages) return outputEvents(output);
  const images: { id: string; media_type: string }[] = [];
  let omitted = output.omittedImages;
  for (let index = 0; index < output.images.length; index++) {
    const image = output.images[index]!;
    const saved =
      index < toolImagesPerResult && image.data.length <= toolImageBytes ? await save(image) : null;
    if (saved === null) omitted++;
    else images.push({ id: saved.id, media_type: saved.mediaType });
  }
  return outputEvents(output).map((event) =>
    event.type === "tool_result"
      ? {
          ...event,
          payload: {
            ...event.payload,
            ...(images.length ? { images } : {}),
            ...(omitted ? { omitted_images: omitted } : {}),
          },
        }
      : event,
  );
}
export function outputEvents(output: AgentOutput): ConversationEvent[] {
  switch (output.kind) {
    case "assistant_text":
      return [
        {
          type: "assistant_text",
          sdkUuid: output.uuid,
          payload: { text: output.text, parent_tool_use_id: output.parentToolUseId },
        },
      ];
    case "tool_use":
      return [
        {
          type: "tool_use",
          sdkUuid: output.uuid,
          payload: {
            tool_use_id: output.toolUseId,
            name: output.name,
            input: output.name === reviewFindingToolName ? output.input : cutInput(output.input),
            parent_tool_use_id: output.parentToolUseId,
          },
        },
      ];
    case "tool_result": {
      const bytes = new TextEncoder().encode(output.content).length;
      const parent =
        output.parentToolUseId === null ? {} : { parent_tool_use_id: output.parentToolUseId };
      const result: ConversationEvent[] = [
        {
          type: "tool_result",
          sdkUuid: output.uuid,
          payload: {
            tool_use_id: output.toolUseId,
            is_error: output.isError,
            content: cut(output.content, 65536),
            bytes,
            truncated: bytes > 65536,
            ...parent,
          },
        },
      ];
      if (output.diff) {
        let remaining = 5000;
        let truncated = false;
        const hunks = output.diff.hunks.flatMap((hunk) => {
          const lines = hunk.lines.slice(0, remaining);
          remaining -= lines.length;
          if (lines.length < hunk.lines.length) truncated = true;
          return lines.length ? [{ ...hunk, lines }] : [];
        });
        let content = output.diff.content;
        if (content !== undefined) {
          const lines = content.split("\n");
          if (lines.length > 5000) truncated = true;
          content = lines.slice(0, 5000).join("\n");
        }
        result.push({
          type: "diff",
          sdkUuid: `${output.uuid}:diff`,
          payload: {
            tool_use_id: output.toolUseId,
            path: output.diff.path,
            change: output.diff.change,
            hunks,
            ...(content === undefined ? {} : { content }),
            truncated,
            ...parent,
          },
        });
      }
      return result;
    }
    case "turn_end":
      return [
        {
          type: "turn_end",
          payload: {
            subtype: output.subtype,
            usage: tokenCounts(output.usage),
            ...(output.usageByModel && {
              usage_by_model: output.usageByModel.map((entry) => ({
                model: entry.model,
                ...tokenCounts(entry),
              })),
            }),
            duration_ms: output.durationMs,
            permission_denials: output.permissionDenials,
            ...(output.terminalReason === null ? {} : { terminal_reason: output.terminalReason }),
          },
        },
      ];
    default:
      return [];
  }
}
