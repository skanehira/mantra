import type {
  SkillCandidate,
  SkillCandidates,
  SkillCandidateSource,
} from "../../../shared/api/skill-candidates";
import type {
  CompletionAnswer,
  CompletionItem,
  CompletionSpec,
} from "../../buffer/completion-window";

const sourceNames: Record<SkillCandidateSource, string> = {
  harness: "ハーネス",
  project: "プロジェクト",
  global: "グローバル",
};
const loadingMessage = { kind: "message", text: "スキルを読み込んでいます…" } as const;
const truncatedNote = "候補が多いため、先頭 1,000 件に絞りました";

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byName = (a: SkillCandidate, b: SkillCandidate) =>
  byText(a.name.toLowerCase(), b.name.toLowerCase()) || byText(a.name, b.name);

export function matchSkillCandidates(
  candidates: readonly SkillCandidate[],
  term: string,
): CompletionItem[] {
  const lower = term.toLowerCase();
  const matched = candidates.filter((candidate) => candidate.name.toLowerCase().includes(lower));
  const starts = (candidate: SkillCandidate) => candidate.name.toLowerCase().startsWith(lower);
  return [
    ...matched.filter(starts).toSorted(byName),
    ...matched.filter((candidate) => !starts(candidate)).toSorted(byName),
  ].map((candidate) => ({
    insert: candidate.name,
    label: candidate.name,
    description: candidate.sources.map((source) => sourceNames[source]).join("・"),
  }));
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createSkillCompletion(read: () => Promise<SkillCandidates>): CompletionSpec {
  type State =
    | { kind: "loading" }
    | { kind: "ready"; candidates: SkillCandidates }
    | { kind: "failed"; message: string };
  let state: State = { kind: "loading" };
  let started = false;
  const listeners = new Set<() => void>();
  const load = () => {
    if (started) return;
    started = true;
    read().then(
      (candidates) => {
        state = { kind: "ready", candidates };
        listeners.forEach((listener) => listener());
      },
      (error: unknown) => {
        state = {
          kind: "failed",
          message: `スキルの一覧を読み込めませんでした: ${reason(error)}`,
        };
        listeners.forEach((listener) => listener());
      },
    );
  };
  const query = (term: string): CompletionAnswer => {
    load();
    if (state.kind === "loading") return loadingMessage;
    if (state.kind === "failed") return { kind: "message", text: state.message };
    return {
      kind: "items",
      items: matchSkillCandidates(state.candidates.skills, term),
      ...(state.candidates.truncated ? { note: truncatedNote } : {}),
    };
  };
  return {
    sources: [{ whole: true, name: "スキル", query }],
    subscribe(changed) {
      listeners.add(changed);
      return () => {
        listeners.delete(changed);
      };
    },
  };
}
