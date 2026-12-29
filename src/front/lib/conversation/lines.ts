import { foldedDiff, type DiffKeys } from "../../buffer/hints";
import { inlineHunkRanges } from "../diff-inline";
import { changesAgentSettings, toolResultLines, type Answers } from "../../../shared/events";
import {
  formatAnswerValue,
  sendsOnConfirm,
  writtenAnswerText,
} from "../../../shared/conversation/answers";
import { legacyAgentNames, legacyProviderName } from "../../../shared/agent";
import { isLaunchTool } from "../../../shared/conversation/subagents";
import {
  optionDisplayName,
  optionSymbol,
  questionCallDisplay,
} from "../../../shared/recap/tool-questions";
import { imageUrl } from "../files/markdown-images";
import {
  modalQuestionImages,
  questionImageDescriptions,
  type QuestionImage,
} from "../files/question-images";
import type { LineInfo, OpenImages, QuoteCardPart } from "../../buffer/line";
import type { Quote } from "../../../shared/stock";
import { shownQuoteLines, type SentQuoteRange } from "../stock/sent-quotes";
import type { Event } from "./types";
import { relatedLinkPrefix } from "./related";

const RESULT_HEAD = "  ⎿  ";
const RESULT_INDENT = "     ";

export type ConversationLine = LineInfo & { image?: { url: string; alt: string } };
export type ToolUseEvent = Extract<Event, { type: "tool_use" }>;
export type ToolResultEvent = Extract<Event, { type: "tool_result" }>;
export type ResultSource = { use?: ToolUseEvent; follows: boolean };

export function askedLines(seq: number, texts: readonly string[]): LineInfo[] {
  let seqLine = 0;
  return texts.flatMap((text, index): LineInfo[] => [
    ...(index === 0
      ? []
      : [{ kind: "text" as const, text: "", seq, seqLine: seqLine++, band: "ai" as const }]),
    ...text.split("\n").map((line): LineInfo => ({
      kind: "text",
      text: line,
      seq,
      seqLine: seqLine++,
      markdown: true,
      band: "ai",
    })),
  ]);
}
export function questionLines(
  use: ToolUseEvent,
  result: {
    tool_use_id: string;
    is_error: boolean;
    content?: string;
    question_answer?: true;
  } | null,
): LineInfo[] | null {
  const display = questionCallDisplay(use.payload, result);
  if (display?.format === "new") return [];
  return display?.format === "old" ? askedLines(use.seq, display.texts) : null;
}
function askedQuestions(event: Event, lines: readonly unknown[]): boolean {
  return event.type === "tool_use" && (lines[0] as LineInfo | undefined)?.kind === "text";
}
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}
export function toolSubject(name: string, input: unknown, cwd: string): string {
  const args = record(input);
  const path = args.file_path ?? args.notebook_path ?? args.path;
  if (typeof path === "string")
    return path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path;
  const value =
    name === "Bash"
      ? args.command
      : name === "WebFetch"
        ? args.url
        : name === "Agent" || name === "Task"
          ? args.description
          : args.pattern;
  return typeof value === "string" ? value.split("\n")[0] : "";
}
function toolTarget(
  name: string,
  input: unknown,
  id: string,
  cwd: string,
): { url: string } | undefined {
  if (["Read", "Edit", "Write", "NotebookEdit"].includes(name)) {
    const path = toolSubject(name, input, cwd);
    if (path)
      return {
        url: `/conversations/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}&line=1`,
      };
  }
}
export function stoppedText(
  reason: string,
  detail?: string,
  resetsAt?: number | null,
  closed = false,
  questionCancelled = false,
): string {
  if (questionCancelled) return "質問をキャンセルしました";
  switch (reason) {
    case "user":
      return "止めました";
    case "restarted":
      return "作業が止まりました (AI を動かすプロセスが再起動しました)";
    case "credits_required":
      return "止まっています: クレジットの購入が要ります";
    case "usage_limit":
      return closed
        ? "利用枠切れで止まっています。続きを送ると再開します"
        : `止まっています: 利用枠を使い切りました。${resetsAt == null ? "15 分ごとに再開を試みます" : `${new Date(resetsAt).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })} に戻り、自動で再開します`}`;
    default:
      return `止まっています: ${detail?.replace(/\r\n?|\n/g, " ") ?? "作業に失敗しました"}`;
  }
}
export function conversationImageUrl(conversationId: string, imageId: string): string {
  return `/api/conversations/${encodeURIComponent(conversationId)}/images/${encodeURIComponent(imageId)}`;
}
function imageIdOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "");
}
export function conversationImageUrlFromPath(path: string): string | null {
  const match = /^images\/([^/]+)\/([^/.]+)\.[^./]+$/.exec(path);
  return match ? conversationImageUrl(match[1], match[2]) : null;
}
function toolLabel(name: string, input: unknown, cwd: string): string {
  const tool = name.startsWith("mcp__") ? name.split("__").at(-1)! : name;
  return `${tool}(${toolSubject(name, input, cwd)})`;
}
export const retractedMessageSeq = (event: Event) =>
  event.type === "retracted" ? event.payload.seq : null;

export function historyToolLines(
  event: ToolUseEvent,
  id: string,
  cwd: string,
  result: ToolResultEvent | null,
) {
  return questionLines(event, result?.payload ?? null) ?? eventLines(event, id, cwd);
}

export function resultSource<B extends { event: Event; lines: readonly LineInfo[] }>(
  blocks: readonly B[],
  result: ToolResultEvent,
): { use?: B; follows: boolean } {
  const use = blocks.find(
    (block) =>
      block.event.type === "tool_use" &&
      block.event.payload.tool_use_id === result.payload.tool_use_id,
  );
  return {
    use,
    follows: use !== undefined && blocks.findLast((block) => block.lines.length > 0) === use,
  };
}
const GROUPED_EVENTS: ReadonlySet<Event["type"]> = new Set([
  "tool_use",
  "tool_result",
  "diff",
  "permission_decision",
]);
export type ToolGroup = { from: number; to: number; count: number; failed: number };
export function toolGroups(
  records: readonly { event: Event; lines: readonly unknown[] }[],
  unreadSeq: number | null = null,
): ToolGroup[] {
  const groups: ToolGroup[] = [];
  let current: (ToolGroup & { uses: Set<string> }) | null = null;
  records.forEach(({ event, lines }, index) => {
    if (lines.length === 0) return;
    if (!GROUPED_EVENTS.has(event.type) || askedQuestions(event, lines)) {
      current = null;
      return;
    }
    if (!current || event.seq === unreadSeq) {
      current = { from: index, to: index + 1, count: 0, failed: 0, uses: new Set() };
      groups.push(current);
    }
    current.to = index + 1;
    if (event.type === "tool_use") {
      current.uses.add(event.payload.tool_use_id);
      current.count += 1;
    } else if (event.type === "tool_result") {
      if (!current.uses.has(event.payload.tool_use_id)) current.count += 1;
      if (event.payload.is_error) current.failed += 1;
    }
  });
  return groups.map(({ from, to, count, failed }) => ({ from, to, count, failed }));
}
export function toolGroupId(seq: number): string {
  return `tools:${seq}`;
}
function toolGroupLine(group: ToolGroup, seqs: number[], open: boolean): LineInfo {
  const count = [
    group.count ? `${group.count} 件` : "続き",
    group.failed ? `失敗 ${group.failed} 件` : null,
  ]
    .filter(Boolean)
    .join("・");
  return {
    kind: "tool",
    text: `${open ? "▾ ツールの実行を隠す" : "▸ ツールの実行を表示"} (${count})`,
    seq: seqs[0],
    band: "ai",
    id: toolGroupId(seqs[0]),
    seqs,
  };
}
export type GroupedBlock<B> = { lines: LineInfo[]; head: B | null };
export function groupedLines<B extends { event: Event; lines: LineInfo[] }>(
  blocks: readonly B[],
  unreadSeq: number | null,
  isOpen: (seq: number) => boolean,
  toggle: (seq: number) => void,
): GroupedBlock<B>[] {
  const placed: GroupedBlock<B>[] = blocks.map((block) => ({ lines: block.lines, head: null }));
  const isRelated = (line: LineInfo) => line.id?.startsWith(relatedLinkPrefix) === true;
  for (const group of toolGroups(blocks, unreadSeq)) {
    const members = blocks.slice(group.from, group.to);
    const head = members[0];
    const seq = head.event.seq;
    const open = isOpen(seq);
    const summary: LineInfo = {
      ...toolGroupLine(
        group,
        members.filter((block) => block.lines.length > 0).map((block) => block.event.seq),
        open,
      ),
      open: () => toggle(seq),
    };
    const extras = members.flatMap((block) => block.lines.filter(isRelated));
    members.forEach((block, offset) => {
      const lines = block.lines.filter((line) => !isRelated(line));
      placed[group.from + offset] = {
        head,
        lines:
          block === head
            ? [summary, ...(open ? lines : []), ...(!open || members.length === 1 ? extras : [])]
            : open
              ? [...lines, ...(offset === members.length - 1 ? extras : [])]
              : [],
      };
    });
  }
  return placed;
}
export function resultSummaryId(seq: number): string {
  return `result:${seq}`;
}
function resultLines(
  event: ToolResultEvent,
  id: string,
  cwd: string,
  open: boolean,
  { use, follows }: ResultSource,
): ConversationLine[] {
  const { seq } = event;
  const {
    content,
    lines: storedLines,
    truncated,
    is_error,
    images = [],
    omitted_images: omitted = 0,
  } = event.payload;
  if (use && questionLines(use, event.payload)) return [];
  const normalized = content === undefined ? null : toolResultLines(content);
  const saved = normalized === null ? [] : normalized.map((text, seqLine) => ({ text, seqLine }));
  const filled = saved.filter(({ text }) => text.trim() !== "");
  const bodyLines = normalized === null ? (storedLines ?? 0) : filled.length;
  const report = use !== undefined && isLaunchTool(use.payload.name);
  const body =
    report && filled.length
      ? saved.slice(filled[0]!.seqLine, filled[filled.length - 1]!.seqLine + 1)
      : filled;
  const truncation = truncated ? "出力の一部は保存されていません" : null;
  const unsaved = omitted ? `画像 ${omitted} 件は保存できなかったため表示できません` : null;
  const label = use && !follows ? toolLabel(use.payload.name, use.payload.input, cwd) : null;
  if (bodyLines === 0 && images.length === 0)
    return [
      {
        kind: "tool",
        text: [
          `${RESULT_HEAD}${is_error ? "失敗 " : ""}(${["出力なし", label].filter(Boolean).join("・")})`,
          truncation,
          unsaved,
        ]
          .filter(Boolean)
          .join("  "),
        seq,
        band: "ai",
      },
    ];
  const count = [
    bodyLines ? `${bodyLines} 行` : null,
    images.length ? `画像 ${images.length} 件` : null,
    is_error ? "失敗" : null,
    label,
  ]
    .filter(Boolean)
    .join("・");
  const summary: ConversationLine = {
    kind: "tool",
    text: `  ${open ? "▾ 結果を隠す" : "▸ 結果を表示"} (${count})`,
    seq,
    id: resultSummaryId(seq),
    band: "ai",
  };
  if (!open) return [summary];
  const following: (Omit<ConversationLine, "seq"> | Omit<ConversationLine, "kind" | "seq">)[] = [
    ...(truncation ? [{ text: truncation }] : []),
    ...images.map((image, index) => {
      const alt = `画像 ${index + 1} / ${images.length}`;
      return {
        kind: "image" as const,
        text: alt,
        image: { url: conversationImageUrl(id, image.id), alt },
      };
    }),
    ...(unsaved ? [{ text: unsaved }] : []),
  ];
  const tool = (lines: typeof following, offset: number) =>
    lines.map((line, index): ConversationLine => ({
      kind: "tool",
      ...line,
      text: `${index + offset === 0 ? RESULT_HEAD : RESULT_INDENT}${line.text}`,
      seq,
      band: "ai",
    }));
  return [
    summary,
    ...(report
      ? [
          ...body.map(({ text, seqLine }): ConversationLine => ({
            kind: "text",
            text,
            seq,
            seqLine,
            markdown: true,
            band: "ai",
          })),
          ...tool(following, body.length),
        ]
      : tool([...body, ...following], 0)),
  ];
}
type QuestionDisplay = "pending" | "answered" | "retired";

/** 画面の 1 行は改行を含められないので、改行を含む文を行ごとに分け、2 行目からは本文の行にする */
export function splitLines(line: LineInfo): LineInfo[] {
  const [first, ...rest] = line.text.split("\n");
  return [
    { ...line, text: first },
    ...rest.map((text): LineInfo => ({
      kind: "text",
      text,
      seq: line.seq,
      ...(line.noQuote ? { noQuote: true as const } : {}),
      ...(line.markdown ? { markdown: true as const } : {}),
      ...(line.band ? { band: line.band } : {}),
    })),
  ];
}
export function questionPrefix(line: LineInfo): number {
  return line.kind === "ask" ? (/^Q\d+\. /.exec(line.text)?.[0].length ?? 0) : 0;
}

function withoutLeadingQuestionNumber(question: string): string {
  return question.replace(/^\s*Q\d+(?:\s*[.:：．)）]\s*|\s+)/i, "");
}
function questionImages(
  locations: readonly string[] | undefined,
  conversationId: string | undefined,
  alt: (index: number, count: number) => string,
  description?: string,
): QuestionImage[] {
  const base = conversationId ? { conversation: conversationId } : null;
  const urls = (locations ?? []).flatMap((location) => {
    const url = imageUrl(location, base);
    return url === null ? [] : [url];
  });
  return urls.map((url, index) => ({
    url,
    alt: alt(index + 1, urls.length),
    ...(description === undefined ? {} : { description }),
  }));
}

export function questionDisplayLines(
  question: Extract<Event, { type: "question" }>,
  answers: Answers,
  display: QuestionDisplay,
  conversationId?: string,
  openImages?: OpenImages,
): ConversationLine[] {
  const pending = display === "pending";
  const openImageList = (shown: readonly QuestionImage[], index: number): void => {
    openImages?.(
      shown.map(({ url }) => url),
      index,
      questionImageDescriptions(shown),
    );
  };
  const openQuestionImagesFor = (images: readonly QuestionImage[]): (() => void) | undefined =>
    openImages && images.length
      ? () => {
          const shown = modalQuestionImages(images);
          if (shown.length) openImageList(shown, 0);
        }
      : undefined;
  const lines = question.payload.questions.flatMap((item, index): LineInfo[] => {
    const answer = answers[index];
    const hasOptions = item.options.length > 0;
    const itemImages = questionImages(
      item.images,
      conversationId,
      (k, n) => `質問の画像 ${k} / ${n}`,
    );
    const openItemImages = openQuestionImagesFor(itemImages);
    const askLines = splitLines({
      kind: "ask",
      text: `Q${index + 1}. ${withoutLeadingQuestionNumber(item.question)}`,
      seq: question.seq,
      markdown: true,
      band: "ai",
    }).map((line) =>
      openItemImages ? { ...line, open: openItemImages, openQuestionImages: openItemImages } : line,
    );
    if (itemImages.length)
      askLines[askLines.length - 1] = {
        ...askLines[askLines.length - 1]!,
        questionImages: { images: itemImages },
      };
    const optionImageGroups = item.options.map((option, choice) =>
      questionImages(
        option.images,
        conversationId,
        (k, n) => `案 ${optionSymbol(choice)} の画像 ${k} / ${n}`,
        option.description.trim() === "" ? undefined : option.description,
      ),
    );
    const allOptionImages = optionImageGroups.flat();
    const openOptionImagesFor = (
      optionImages: readonly QuestionImage[],
    ): (() => void) | undefined =>
      openImages && optionImages.length
        ? () => {
            const shown = modalQuestionImages(allOptionImages);
            const first = optionImages.find((image) => shown.includes(image));
            if (first) openImageList(shown, shown.indexOf(first));
          }
        : undefined;
    const choices = item.options.map((option, choice): LineInfo => {
      const name = optionDisplayName(option, choice);
      const selected = answer?.choices.includes(option.label) ?? false;
      const optionImages = optionImageGroups[choice]!;
      const openOptionImages = openOptionImagesFor(optionImages);
      return {
        kind: "menu",
        text: name,
        cols: [name, option.description],
        plain: true,
        action: pending
          ? `conversation.choice.${index}.${choice}`
          : display === "answered"
            ? "conversation.answered"
            : undefined,
        done: display === "retired" ? false : selected,
        group: `question:${index}:${choice}`,
        seq: question.seq,
        band: "ai",
        ...(openOptionImages ? { openQuestionImages: openOptionImages } : {}),
        ...(optionImages.length
          ? {
              questionImages: {
                images: optionImages,
                optionImages: allOptionImages,
                ...(choice === item.options.length - 1 ? { last: true as const } : {}),
              },
            }
          : {}),
      };
    });
    const freeRow: LineInfo[] = pending
      ? [
          {
            kind: "menu",
            text: hasOptions ? "選択肢にない (自由に書く)" : "回答を書く",
            cols: [
              hasOptions ? "選択肢にない (自由に書く)" : "回答を書く",
              writtenAnswerText(answer?.text) ||
                (hasOptions ? "選ぶと入力欄が開く" : "入力欄が開く"),
            ],
            plain: true,
            action: `conversation.answer.${index}`,
            group: `question:${index}:free`,
            seq: question.seq,
            band: "ai",
          },
        ]
      : [];
    const answerLines: ConversationLine[] = [];
    const text = answer?.text ?? "";
    const images = pending ? (answer?.images ?? []) : [];
    if (pending && images.length) {
      answerLines.push(
        ...splitLines({
          kind: "text",
          text: "→ あなたの回答 (まだ送っていない)",
          noQuote: true,
          seq: question.seq,
          band: "ai",
        }),
      );
      if (conversationId) {
        const urls = images.map((imageId) => conversationImageUrl(conversationId, imageId));
        answerLines.push(
          ...images.map((_, imageIndex): ConversationLine => {
            const alt = `画像 ${imageIndex + 1} / ${images.length}`;
            return {
              kind: "image",
              text: alt,
              seq: question.seq,
              band: "ai",
              image: { url: urls[imageIndex]!, alt },
              ...(openImages ? { open: () => openImages(urls, imageIndex) } : {}),
            };
          }),
        );
      }
    } else if (!pending && text) {
      answerLines.push(
        ...splitLines({
          kind: "text",
          text: `→ あなたの回答: ${text}`,
          noQuote: true,
          seq: question.seq,
          band: "ai",
        }),
      );
    }
    return [
      ...askLines,
      ...choices,
      ...freeRow,
      ...(display === "retired" && !hasOptions
        ? [{ kind: "text" as const, text: "", seq: question.seq }]
        : []),
      ...answerLines,
    ];
  });
  if (pending) {
    if (!sendsOnConfirm(question.payload)) {
      const count = Object.values(answers).filter(
        (answer) =>
          answer.choices.length || answer.text?.trim() || (answer.images?.length ?? 0) > 0,
      ).length;
      const total = question.payload.questions.length;
      const description =
        count === total ? "1 通にまとめて AI に届く" : `答えていない質問が ${total - count} 件ある`;
      lines.push({
        kind: "menu",
        text: `回答をまとめて送る (${count} / ${total} 件)  ${description}`,
        cols: [`回答をまとめて送る (${count} / ${total} 件)`, description],
        plain: true,
        action: "conversation.answers.send",
        group: "send",
        seq: question.seq,
        main: true,
      });
    }
    lines.push({
      kind: "menu",
      text: "質問をキャンセル",
      cols: ["質問をキャンセル", "質問をやめて AI を止める"],
      plain: true,
      action: "conversation.question.cancel",
      group: "question-cancel",
      seq: question.seq,
      danger: true,
    });
  }
  return lines.map((line, seqLine) => ({ ...line, seqLine }));
}

export function retiredPermissionRequests(events: readonly Event[]): ReadonlySet<number> {
  const requests = new Map<string, number>();
  const retired = new Set<number>();
  for (const event of events) {
    if (event.type === "permission_request") requests.set(event.payload.request_id, event.seq);
    else if (event.type === "permission_decision") requests.delete(event.payload.request_id);
    else if (changesAgentSettings(event.type)) {
      for (const seq of requests.values()) retired.add(seq);
      requests.clear();
    }
  }
  return retired;
}

export function retiredPermissionLine(
  event: Extract<Event, { type: "permission_request" }>,
): LineInfo {
  return { kind: "note", seq: event.seq, text: retiredPermissionText(event) };
}

export function retiredPermissionText(event: Extract<Event, { type: "permission_request" }>) {
  return `許可の確認: ${event.payload.title ?? event.payload.tool_name}（切り替え前の確認）`;
}

export function eventLines(
  event: Event,
  id: string,
  cwd: string,
  expanded = false,
  source: ResultSource = { follows: true },
  keys?: DiffKeys,
): ConversationLine[] {
  const { seq } = event;
  const line = (kind: LineInfo["kind"], text: string, extra: Partial<LineInfo> = {}): LineInfo => ({
    kind,
    text,
    seq,
    ...extra,
  });
  const body = (text: string): LineInfo[] =>
    text.split("\n").map((text, seqLine) => line("text", text, { seqLine }));
  switch (event.type) {
    case "user_message": {
      const { origin, text, images } = event.payload;
      if (origin === "answer_text" || origin === "resume") return [];
      if (origin === "flow") return [line("separator", "自動フローが指示を送りました")];
      if (origin === "finish_proposal") return [line("separator", "確定事項の案を求めました")];
      if (origin === "question_rewrite") return [line("separator", "質問の書き直しを頼みました")];
      if (origin === "schedule")
        return [
          line("speaker", "定期タスク"),
          ...(text === ""
            ? []
            : body(text).map((item): LineInfo => ({ ...item, markdown: true, band: "you" }))),
        ];
      if (
        origin === "implementation" ||
        origin === "delegation" ||
        origin === "command_stopped" ||
        origin === "merge_conflict" ||
        origin === "child_merged" ||
        origin === "pr_merge"
      )
        return [
          line("speaker", "mantra"),
          ...(text === ""
            ? []
            : body(text).map((item): LineInfo => ({ ...item, markdown: true, band: "you" }))),
        ];
      return [
        ...(text === ""
          ? []
          : body(text).map((item): LineInfo => ({ ...item, markdown: true, band: "you" }))),
        ...images.map((image, index): ConversationLine => {
          const alt = `画像 ${index + 1} / ${images.length}`;
          return {
            ...line("image", alt, { band: "you" }),
            image: { url: conversationImageUrl(id, imageIdOf(image.path)), alt },
          };
        }),
      ];
    }
    case "assistant_text":
      return body(event.payload.text).map((text): LineInfo => ({
        ...text,
        markdown: true,
        band: "ai",
      }));
    case "tool_use": {
      const { name, input } = event.payload;
      const target = toolTarget(name, input, id, cwd);
      return [
        line("tool", `● ${toolLabel(name, input, cwd)}`, {
          seqLine: 0,
          band: "ai",
          ...(target ? { target } : {}),
        }),
      ];
    }
    case "tool_result":
      return resultLines(event, id, cwd, expanded, source);
    case "diff": {
      let seqLine = 0;
      const created = (event.payload.content ?? "").split("\n");
      if (created.at(-1) === "") created.pop();
      const hunks =
        event.payload.change === "create"
          ? [{ old_start: 1, new_start: 1, lines: created.map((text) => `+${text}`) }]
          : event.payload.hunks;
      const parsedHunks = hunks.map((hunk) => {
        let oldLine = hunk.old_start,
          newLine = hunk.new_start;
        return hunk.lines.map((text) => {
          const kind: "add" | "del" | "code" = text.startsWith("+")
            ? "add"
            : text.startsWith("-")
              ? "del"
              : "code";
          const number = kind === "del" ? oldLine : newLine;
          if (kind !== "add") oldLine++;
          if (kind !== "del") newLine++;
          return { kind, number, text, body: text.slice(1) };
        });
      });
      const hunkRanges = inlineHunkRanges(
        parsedHunks.map((parsed) =>
          parsed.map(({ kind, body }) => ({
            kind: kind === "code" ? ("ctx" as const) : kind,
            text: body,
          })),
        ),
      );
      const lines = parsedHunks.flatMap((parsed, hunkIndex) =>
        parsed.map(({ kind, number, text }, index) => {
          const offset = String(number).length + 2;
          const diffRanges = hunkRanges[hunkIndex][index].map((range) => ({
            from: range.from + offset,
            to: range.to + offset,
          }));
          return {
            ...line(kind, `${number} ${text}`, { seqLine: seqLine++, band: "ai" }),
            ...(diffRanges.length ? { diffRanges } : {}),
          };
        }),
      );
      return lines.length > 25 && !expanded
        ? [
            ...lines.slice(0, 10),
            line("menu", foldedDiff(lines.length - 10, keys), {
              action: `conversation.diff.${seq}`,
              id: `diff:${seq}`,
            }),
          ]
        : lines;
    }
    case "answer": {
      const entries = Object.entries(event.payload.answers);
      const answers = entries.map(
        ([index, answer]) => `Q${Number(index) + 1}: ${formatAnswerValue(answer)}`,
      );
      const images = entries.flatMap(([, answer]) => answer.images ?? []);
      return [
        ...(answers.length === 0
          ? []
          : body(answers.join("\n")).map((item): LineInfo => ({ ...item, band: "you" }))),
        ...images.map((imageId, index): ConversationLine => {
          const alt = `画像 ${index + 1} / ${images.length}`;
          return {
            ...line("image", alt, { band: "you" }),
            image: { url: conversationImageUrl(id, imageId), alt },
          };
        }),
      ];
    }
    case "permission_decision":
      return [
        line("note", event.payload.behavior === "allow" ? "許可しました" : "拒否しました", {
          band: "ai",
        }),
      ];
    case "stopped":
      return [
        line(
          "separator",
          stoppedText(
            event.payload.reason,
            event.payload.detail,
            event.payload.resets_at,
            false,
            event.payload.question_cancelled === true,
          ),
        ),
      ];
    case "agent_changed": {
      const provider = event.payload.to_api_provider;
      const model = event.payload.to_model_override;
      const parts = [provider ? legacyProviderName(provider) : "", model ?? ""].filter(Boolean);
      const suffix = parts.length ? ` (${parts.join(" / ")})` : "";
      return [
        line(
          "separator",
          `エージェントを ${legacyAgentNames[event.payload.to]}${suffix} に切り替えました`,
        ),
      ];
    }
    case "api_provider_changed": {
      const model = event.payload.to_model_override;
      const suffix = model ? `（モデル: ${model}）` : "";
      return [
        line(
          "separator",
          `API プロバイダーを ${legacyProviderName(event.payload.to)} に切り替えました${suffix}`,
        ),
      ];
    }
    case "model_changed":
      return [
        line(
          "separator",
          event.payload.to === null
            ? "モデルの個別指定を外しました"
            : `モデルを ${event.payload.to} に切り替えました`,
        ),
      ];
    case "session_restarted":
      return [
        line(
          "separator",
          "作業場所が変わったので、DeepSeek Harness の新しい会話で続けます。直近の発言を引き継ぎます。",
        ),
      ];
    case "resumed":
      return [line("separator", "再開しました")];
    case "auto_closed": {
      const numbers = event.payload.issues.map((number) => `#${number}`).join("、");
      return [
        line(
          "separator",
          `issue ${numbers} を作ったので、この会話を閉じました。続きを送ると再開します`,
        ),
      ];
    }
    default:
      return [];
  }
}

export type SentQuoteCard = { range: SentQuoteRange; heading: string };
export type SentQuoteDisplay = {
  isOpen(itemId: string): boolean;
  jump(quote: Quote): void;
  expand(itemId: string): void;
  more(count: number): string;
};
export function quoteHeadId(itemId: string): string {
  return `quote-head:${itemId}`;
}
export function quoteMoreId(itemId: string): string {
  return `quote-more:${itemId}`;
}
function plain(line: LineInfo): LineInfo {
  const copy = { ...line };
  delete copy.markdown;
  return copy;
}
function blankQuoteLine(text: string): boolean {
  return /^[ \t]*(?:>[ \t]*)*$/.test(text);
}
export function withSentQuotes(
  lines: readonly LineInfo[],
  cards: readonly SentQuoteCard[],
  display: SentQuoteDisplay,
): LineInfo[] {
  const seq = lines[0]?.seq;
  const at = (seqLine: number) => lines.findIndex((line) => line.seqLine === seqLine);
  const result: LineInfo[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const card = cards.find(
      ({ range }) => line.seqLine !== undefined && (range.head ?? range.first) === line.seqLine,
    );
    if (!card) {
      result.push(line);
      continue;
    }
    const { item, head, first, count } = card.range;
    const { quote } = item;
    const part = (
      name: QuoteCardPart["part"],
      last = false,
      first = false,
      button = false,
    ): QuoteCardPart => ({
      itemId: item.id,
      part: name,
      first,
      last,
      button,
      stale: item.stale,
      quote,
    });
    const jump = () => display.jump(quote);
    if (quote.kind !== "conversation")
      result.push(
        head === null
          ? {
              kind: "text",
              text: card.heading,
              ...(seq === undefined ? {} : { seq }),
              ...(line.band ? { band: line.band } : {}),
              id: quoteHeadId(item.id),
              quoteCard: part("head", false, true, quote.kind === "file"),
              open: jump,
            }
          : {
              ...plain(line),
              quoteCard: part("head", false, true, quote.kind === "file"),
              open: jump,
            },
      );
    const shown = display.isOpen(item.id) ? count : shownQuoteLines(count);
    const start = at(first);
    const buttonOffset =
      quote.kind === "conversation"
        ? Array.from({ length: shown }, (_, offset) => lines[start + offset]).findIndex(
            (body) => !blankQuoteLine(body.text),
          )
        : -1;
    const folded = shown < count;
    const buttonOnLast = quote.kind === "conversation" && buttonOffset < 0;
    for (let offset = 0; offset < shown; offset++) {
      const body = lines[start + offset];
      result.push({
        ...(quote.kind === "conversation" ? body : plain(body)),
        quoteCard: part(
          "body",
          offset === count - 1,
          quote.kind === "conversation" && offset === 0,
          offset === buttonOffset || (buttonOnLast && !folded && offset === shown - 1),
        ),
        open: jump,
      });
    }
    if (folded)
      result.push({
        kind: "text",
        text: display.more(count - shown),
        ...(seq === undefined ? {} : { seq }),
        ...(line.band ? { band: line.band } : {}),
        id: quoteMoreId(item.id),
        quoteCard: part("more", true, false, buttonOnLast),
        open: () => display.expand(item.id),
        ...(quote.kind === "conversation" ? { openButton: jump } : {}),
      });
    index = start + count - 1;
  }
  return result;
}
