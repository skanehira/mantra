import type { FeatureModal } from "../../buffer/controller";

const passed = ["Shift", "Control", "Alt"];

export function createMergeConfirmModal({
  text,
  confirm,
  cancel,
}: {
  text: string;
  confirm: () => void;
  cancel: () => void;
}): FeatureModal {
  return {
    content: (
      <div
        role="dialog"
        aria-label={text}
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
          <p className="text-[13px] font-bold">{text}</p>
          <p className="text-[12px] font-normal text-muted">
            <span className="mr-4 whitespace-nowrap">
              <span className="font-mono">y</span> マージする
            </span>
            <span className="whitespace-nowrap">
              <span className="font-mono">n</span> やめる
            </span>
          </p>
        </div>
      </div>
    ),
    receiveKey(event) {
      event.preventDefault();
      if (passed.includes(event.key)) return;
      if (event.key === "y" && !event.ctrlKey && !event.altKey && !event.isComposing) confirm();
      else cancel();
    },
  };
}
