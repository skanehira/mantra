import type { FeatureModal } from "../../buffer/controller";
import type { RemainingSummary } from "../../../shared/lifecycle";
import { isAiWorking, type EndOperation } from "../../lib/lifecycle/end-flow";
import { remainingRows, type RemainingRow } from "../../lib/lifecycle/remaining-rows";

const passed = ["Shift", "Control", "Alt"];

function titleOf(operation: EndOperation): string {
  return operation === "complete" ? "会話を完了しますか?" : "会話を取り下げますか?";
}

export function createEndConfirmModal({
  operation,
  title,
  summary,
  confirm,
  cancel,
}: {
  operation: EndOperation;
  title: string;
  summary: RemainingSummary;
  confirm: () => void;
  cancel: () => void;
}): FeatureModal {
  return {
    content: (
      <EndConfirm
        operation={operation}
        title={title}
        rows={remainingRows(summary)}
        stops={isAiWorking(summary.runState)}
        cancel={cancel}
      />
    ),
    receiveKey(event) {
      event.preventDefault();
      if (passed.includes(event.key)) return;
      if (event.key === "y" && !event.ctrlKey && !event.altKey && !event.isComposing) confirm();
      else cancel();
    },
  };
}

function EndConfirm({
  operation,
  title,
  rows,
  stops,
  cancel,
}: {
  operation: EndOperation;
  title: string;
  rows: RemainingRow[];
  stops: boolean;
  cancel: () => void;
}) {
  const heading = titleOf(operation);
  const action = operation === "complete" ? "完了にする" : "取り下げる";
  return (
    <div
      role="dialog"
      aria-label={heading}
      tabIndex={-1}
      ref={(element) => {
        if (element && document.activeElement !== element) element.focus();
      }}
      className="absolute inset-x-0 top-0 bottom-7 z-20 bg-ink/60 outline-none"
      onClick={(event) => {
        if (event.target === event.currentTarget) cancel();
      }}
    >
      <div className="absolute top-[20%] left-1/2 flex w-[32rem] max-w-[calc(100%-2rem)] -translate-x-1/2 flex-col gap-3 rounded-lg border border-line bg-surface p-4 shadow-lg">
        <p className="flex items-baseline justify-between text-[13px] font-bold">
          {heading}
          <span className="text-[12px] font-normal text-muted">
            {[
              ["y", stops ? `AI を止めて${action}` : action],
              ["n", "やめる"],
            ].map(([key, label]) => (
              <span key={key} className="ml-4">
                <span className="font-mono">{key}</span> {label}
              </span>
            ))}
          </span>
        </p>
        <p className="text-[13px]">{title} に、残っているものがあります。</p>
        <div className="flex flex-col text-[13px]">
          {rows.map(([name, value]) => (
            <p key={name} className="flex gap-3 leading-6">
              <span className="w-[9rem] shrink-0 text-muted">{name}</span>
              <span className="min-w-0 truncate">{value}</span>
            </p>
          ))}
        </div>
        <p className="text-[12px] text-muted">
          {operation === "complete" ? "完了しても" : "取り下げても"}
          、会話の内容と未送信のストックは残ります。続きを送ると応答に戻ります。
        </p>
      </div>
    </div>
  );
}
