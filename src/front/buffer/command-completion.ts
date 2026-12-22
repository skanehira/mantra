import type { CompletionItem } from "./completion-window";

export type CommandCompletion = { query: string; items: CompletionItem[] };

export function commandCompletion(
  input: string,
  prefix: string | undefined,
  complete: (name: string) => ((arg: string) => CompletionItem[]) | undefined,
): CommandCompletion | null {
  if (prefix !== undefined && prefix !== ":") return null;
  const match = /^([^\s]+) (.*)$/.exec(input);
  if (!match) return null;
  const [, name, query] = match;
  if (/\s/.test(query)) return null;
  const completeArg = complete(name);
  if (!completeArg) return null;
  const items = completeArg(query);
  return items.length ? { query, items } : null;
}
