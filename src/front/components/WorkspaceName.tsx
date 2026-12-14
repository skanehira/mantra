const colors = [
  "text-accent bg-indigo-50",
  "text-teal-700 bg-teal-50",
  "text-orange-700 bg-orange-50",
  "text-emerald-700 bg-emerald-50",
];
export function WorkspaceName({
  name,
  index,
  full = false,
  all = false,
}: {
  name: string;
  index: number;
  full?: boolean;
  all?: boolean;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span
        className={`shrink-0 rounded p-0.5 ${all ? "bg-raised text-ink" : colors[index % colors.length]}`}
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path
            d={
              all
                ? "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"
                : "m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"
            }
          />
        </svg>
      </span>
      <span className={full ? "min-w-0 break-all" : "truncate"}>{name}</span>
    </span>
  );
}
