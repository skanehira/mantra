export function MergeApprovalButton({
  disabled,
  onPress,
}: {
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      className="min-h-[44px] w-full rounded-lg border border-line bg-raised text-[15px] font-bold disabled:opacity-50"
      onClick={onPress}
    >
      マージする
    </button>
  );
}
