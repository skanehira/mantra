import type {
  SkillCandidates,
  SkillCandidateSource,
} from "../../../../shared/api/skill-candidates";
import { validSkillName } from "../../../../shared/settings/implementation-skill";

export const skillLocationLimit = 1000;

export type SkillDirectoryRead = { names: string[]; truncated: boolean };

const sourceOrder: readonly SkillCandidateSource[] = ["harness", "project", "global"];
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function compareSkillNames(a: string, b: string): number {
  return byText(a.toLowerCase(), b.toLowerCase()) || byText(a, b);
}

export function selectSkillDirectoryNames(
  names: readonly string[],
  limit: number,
): SkillDirectoryRead {
  const eligible = names.filter((name) => !name.startsWith(".")).toSorted(compareSkillNames);
  return { names: eligible.slice(0, limit), truncated: eligible.length > limit };
}

export function mergeSkillCandidates(
  locations: readonly {
    source: SkillCandidateSource;
    names: readonly string[];
    truncated: boolean;
  }[],
): SkillCandidates {
  const sources = new Map<string, Set<SkillCandidateSource>>();
  for (const location of locations) {
    for (const name of location.names) {
      if (!validSkillName(name)) continue;
      const found = sources.get(name) ?? new Set<SkillCandidateSource>();
      found.add(location.source);
      sources.set(name, found);
    }
  }
  return {
    skills: [...sources.entries()]
      .map(([name, found]) => ({
        name,
        sources: sourceOrder.filter((source) => found.has(source)),
      }))
      .toSorted((a, b) => compareSkillNames(a.name, b.name)),
    truncated: locations.some((location) => location.truncated),
  };
}
