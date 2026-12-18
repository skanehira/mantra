import { useState, type ReactNode } from "react";
import type { DiffFile as DiffFileData, ImprovementDetail } from "../../../shared/api/improvements";
import { MarkdownBlock } from "../../items/MarkdownBlock";
import {
  cautions,
  directionText,
  fileChange,
  headline,
  kindWords,
  agentName,
  ruleStatusText,
  targetNames,
  type Tone,
} from "../../lib/improvement-words";

export const toneClass: Record<Tone, string> = {
  "wait-strong": "font-bold text-wait",
  "doing-strong": "font-bold text-doing",
  doing: "text-doing",
  done: "text-done",
  muted: "text-muted",
};

export function fileAnchor(path: string) {
  return `improvement-file-${encodeURIComponent(path)}`;
}

function Field({
  label,
  children,
  stacked,
}: {
  label: string;
  children: ReactNode;
  stacked: boolean;
}) {
  return (
    <div
      className={
        stacked
          ? "flex flex-col gap-0.5 py-1.5"
          : "flex gap-4 py-1.5 @max-[48rem]:flex-col @max-[48rem]:gap-0.5"
      }
    >
      <div className={`${stacked ? "text-[12px]" : "w-28 shrink-0 text-[13px]"} text-muted`}>
        {label}
      </div>
      <div className="min-w-0 flex-1 text-[14px] [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section data-improvement-section className="mt-6">
      <h3 className="text-[14px] font-bold">{title}</h3>
      {note ? <p className="mt-0.5 text-[12px] text-muted">{note}</p> : null}
      <div className="mt-2">{children}</div>
    </section>
  );
}

export function DiffFile({
  file,
  open,
  expanded,
  onExpand,
  onToggle,
}: {
  file: DiffFileData;
  open: boolean;
  expanded: boolean;
  onExpand: () => void;
  onToggle?: () => void;
}) {
  const lines = file.hunks.flatMap((hunk) => hunk.lines);
  const folded = lines.length > 25 && !expanded;
  const shown = folded ? lines.slice(0, 10) : lines;
  const header = (
    <>
      <span className="font-mono [overflow-wrap:anywhere]">{file.path}</span>
      <span className="ml-2 text-[12px] text-muted">{fileChange(file)}</span>
    </>
  );
  return (
    <div id={fileAnchor(file.path)} className="mt-3 overflow-hidden rounded-md border border-line">
      {onToggle ? (
        <button
          type="button"
          aria-expanded={open}
          className="block min-h-11 w-full bg-raised px-3 py-2 text-left text-[13px]"
          onClick={onToggle}
        >
          {header}
        </button>
      ) : (
        <div className="bg-raised px-3 py-1.5 text-[13px]">{header}</div>
      )}
      {open ? (
        <div className="overflow-x-auto font-mono text-[12px] leading-5">
          <div className="w-max min-w-full">
            {shown.map((line, index) => (
              <div
                key={index}
                className={`flex ${line.kind === "add" ? "bg-add" : line.kind === "del" ? "bg-del" : ""}`}
              >
                <span className="w-10 shrink-0 pr-2 text-right text-muted select-none">
                  {line.newNo ?? line.oldNo}
                </span>
                <span className="pr-3 whitespace-pre">
                  {line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
                  {line.text}
                </span>
              </div>
            ))}
          </div>
          {folded ? (
            <button
              type="button"
              className="m-2 rounded border border-line bg-surface px-2 py-1 text-accent"
              onClick={onExpand}
            >
              残り {lines.length - 10} 行を開く
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function Headline({ text, tone }: { text: string; tone: Tone }) {
  return <p className={`mt-1 text-[13px] ${toneClass[tone]}`}>{text}</p>;
}

export function ImprovementBody({
  detail,
  regenerating,
  stacked,
  operations,
  onOpenConversation,
  onOpenFile,
  onCautions,
  onOpenImprovement,
  phoneDiff,
}: {
  detail: ImprovementDetail;
  regenerating: boolean;
  stacked: boolean;
  operations: ReactNode;
  onOpenConversation: (conversationId: string, seq: number) => void;
  onOpenFile: (path: string) => void;
  onCautions: () => void;
  onOpenImprovement?: (id: string) => void;
  phoneDiff?: { open: ReadonlySet<string>; toggle: (path: string) => void };
}) {
  const { lesson } = detail;
  const names = targetNames(detail.target, detail.project, detail.repository);
  const kind = kindWords(detail.kind, lesson);
  const head = headline(detail, regenerating);
  const notes = cautions(detail);
  const evidence = lesson?.evidence ?? [];
  const excluded = detail.rejectedBy === "ai";
  const praised = lesson?.ruleStatus === "none" && lesson.direction === "none";
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const expand = (path: string) => setExpanded((current) => new Set(current).add(path));
  return (
    <div className="max-w-[52rem]">
      <h2 className="text-[15px] font-bold [overflow-wrap:anywhere]">{detail.title}</h2>
      <Headline text={head.text} tone={head.tone} />
      {notes.length ? (
        <button
          type="button"
          className="mt-1 text-[13px] font-bold text-wait underline"
          onClick={onCautions}
        >
          気を付ける点が {notes.length} 件あります (操作のすぐ上)
        </button>
      ) : null}
      <Section title="何を変えるか">
        <Field label="直す先" stacked={stacked}>
          <div className="font-medium">{names.full}</div>
          <div className="text-[13px] text-muted">
            {excluded ? names.where : `${names.where} の ${detail.defaultBranch} ブランチ`}
          </div>
        </Field>
        <Field label="変え方" stacked={stacked}>
          <div className="font-medium">{kind.name}</div>
          <div className="text-[13px] text-muted">{kind.description}</div>
        </Field>
        {excluded ? null : (
          <Field label="変えるファイル" stacked={stacked}>
            {detail.files.map((file) => (
              <button
                key={file.path}
                type="button"
                className="flex min-h-11 w-full flex-wrap items-baseline gap-x-2 text-left md:min-h-0"
                onClick={() => {
                  if (!phoneDiff) expand(file.path);
                  onOpenFile(file.path);
                }}
              >
                <span className="font-mono text-accent [overflow-wrap:anywhere]">{file.path}</span>
                <span className="text-[12px] text-muted">{fileChange(file)}</span>
              </button>
            ))}
          </Field>
        )}
        <Field label="AI の説明" stacked={stacked}>
          <MarkdownBlock source={detail.body} />
        </Field>
      </Section>
      {lesson ? (
        <Section
          title="なぜ変えるか"
          note="会話から拾った教訓です。次から AI がすることを 1 文で書いています"
        >
          <p className="border-l-2 border-accent pl-3 font-bold">{lesson.statement}</p>
          <Field label="当てはまる場面" stacked={stacked}>
            {lesson.appliesWhen}
          </Field>
          {praised ? (
            <Field label="種類" stacked={stacked}>
              開発者がはっきり認めた進め方
            </Field>
          ) : (
            <>
              <Field label="これまでの規約" stacked={stacked}>
                {ruleStatusText[lesson.ruleStatus]}
              </Field>
              <Field label="AI の動き" stacked={stacked}>
                {directionText[lesson.direction]}
              </Field>
            </>
          )}
        </Section>
      ) : null}
      {detail.duplicateOf ? (
        <Section
          title="重複の相手の改善案"
          note="この改善案の教訓の根拠は、下の改善案の教訓へ移しました。押すと、その改善案を開きます"
        >
          <button
            type="button"
            className="mb-2 block min-h-11 w-full rounded-md border border-line bg-surface px-3 py-2 text-left text-[13px]"
            onClick={() => onOpenImprovement?.(detail.duplicateOf!.id)}
          >
            {detail.duplicateOf.title}
          </button>
        </Section>
      ) : (
        <Section
          title={`根拠の会話  ${evidence.length} 件`}
          note="この改善案の元になった会話です。押すと、その発言の位置を開きます"
        >
          {evidence.length === 1 && evidence[0]!.flagged ? (
            <p className="mb-2 text-[13px]">
              開発者が会話で記録を頼んだので、1 件で改善案になりました。
            </p>
          ) : null}
          {evidence.map((item) => (
            <button
              key={item.id}
              type="button"
              className="mb-2 block min-h-11 w-full rounded-md border border-line bg-surface px-3 py-2 text-left"
              onClick={() => onOpenConversation(item.conversationId, item.seqFrom)}
            >
              <div className="flex flex-wrap items-baseline gap-x-2 text-[13px]">
                <span className="font-medium">{item.conversationTitle ?? "(題名なし)"}</span>
                <span className="font-mono text-muted">
                  発言 {item.seqFrom}〜{item.seqTo}
                </span>
                {item.flagged ? (
                  <span className="font-bold text-wait">記録を頼まれた会話</span>
                ) : null}
              </div>
              <p className="mt-1 border-l-2 border-line pl-2 text-[13px]">{item.note}</p>
              <p className="mt-1 text-[12px] text-muted">
                {`使った AI: ${
                  item.agent
                    ? `${agentName[item.agent.agent]} / ${item.agent.model} / ${item.agent.effort}`
                    : "(記録なし)"
                }　ハーネスの版: ${
                  item.harness
                    ? `${item.harness.version ?? ""} (${item.harness.commit.slice(0, 7)})`
                    : "(記録なし)"
                }`}
              </p>
            </button>
          ))}
        </Section>
      )}
      {excluded ? null : (
        <Section title={`差分  ${detail.files.length} ファイル`}>
          {detail.files.map((file) => (
            <DiffFile
              key={file.path}
              file={file}
              open={phoneDiff ? phoneDiff.open.has(file.path) : true}
              expanded={expanded.has(file.path)}
              onExpand={() => expand(file.path)}
              {...(phoneDiff ? { onToggle: () => phoneDiff.toggle(file.path) } : {})}
            />
          ))}
        </Section>
      )}
      {notes.length ? (
        <section
          data-improvement-section
          data-improvement-cautions
          className="mt-6 rounded-lg border border-wait p-3"
        >
          <h3 className="text-[14px] font-bold text-wait">気を付ける点</h3>
          {notes.map((note) => (
            <div key={note.title} className="mt-2">
              <p className="text-[14px] font-bold">{note.title}</p>
              <p className="text-[13px]">{note.text}</p>
              {note.extra ? (
                <p className="mt-1 text-[13px] whitespace-pre-wrap text-muted">{note.extra}</p>
              ) : null}
            </div>
          ))}
        </section>
      ) : null}
      {head.operations ? operations : null}
    </div>
  );
}
