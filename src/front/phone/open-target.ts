import type { InboxRow } from "../../shared/inbox/schema";

export type OpenTarget = { url: string; sheet: "threads" | null };
export type OpenableRow = Pick<InboxRow, "id"> & { reason: InboxRow["reason"] | null };

export function openTarget({ id, reason }: OpenableRow): OpenTarget {
  const target = (url: string, sheet: OpenTarget["sheet"] = null) => ({ url, sheet });
  const conversation = `/conversations/${encodeURIComponent(id)}`;
  if (reason === "thread") return target(conversation, "threads");
  return target(reason === "working" ? `${conversation}?tail=1` : conversation);
}
