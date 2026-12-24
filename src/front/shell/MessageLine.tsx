import type { BufferController, BufferSnapshot } from "../buffer/controller";
import { CommandLine } from "../buffer/CommandLine";
import { ConfirmBar } from "../buffer/ConfirmBar";

export function MessageLine({
  controller,
  state,
  owner,
}: {
  controller: BufferController;
  state: Pick<
    BufferSnapshot,
    | "command"
    | "commandId"
    | "commandOwner"
    | "confirmation"
    | "confirmationOwner"
    | "notice"
    | "noticeOwner"
  >;
  owner: string;
}) {
  if (state.confirmation && state.confirmationOwner === owner)
    return (
      <ConfirmBar text={state.confirmation.text} choicesInText={state.confirmation.choicesInText} />
    );
  if (state.command !== null && state.commandOwner === owner)
    return <CommandLine key={state.commandId} controller={controller} initial={state.command} />;
  if (!state.notice || state.noticeOwner !== owner) return null;
  const error = state.notice.kind === "error";
  return (
    <div
      role={error ? "alert" : "status"}
      aria-label="メッセージ"
      className={`relative z-30 flex h-7 shrink-0 items-center border-t border-line bg-surface px-4 text-[13px] ${error ? "text-wait" : "text-ink"}`}
    >
      <span className="min-w-0 truncate">{(error ? "! " : "") + state.notice.message}</span>
    </div>
  );
}
