import { NfIcon } from "./NfIcon";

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
        <NfIcon name={all ? "dashboard" : "layers"} size={16} />
      </span>
      <span className={full ? "min-w-0 break-all" : "truncate"}>{name}</span>
    </span>
  );
}
