export function MergeApprovalButton({
  disabled,
  onMerge,
  onPrMerge,
}: {
  disabled?: boolean;
  onMerge: () => void;
  onPrMerge: () => void;
}) {
  return (
    <div className="flex gap-2">
      <button
        type="button"
        disabled={disabled}
        className="min-h-[44px] flex-1 rounded-lg border border-line bg-raised text-[15px] font-bold disabled:opacity-50"
        onClick={onMerge}
      >
        マージ
      </button>
      <button
        type="button"
        disabled={disabled}
        className="min-h-[44px] flex-1 rounded-lg border border-line bg-raised text-[15px] font-bold disabled:opacity-50"
        onClick={onPrMerge}
      >
        PRマージ
      </button>
    </div>
  );
}
