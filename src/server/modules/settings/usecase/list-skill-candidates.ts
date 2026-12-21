import { join } from "node:path";
import { err, ok, type Result } from "neverthrow";
import type {
  SkillCandidates,
  SkillCandidateSource,
} from "../../../../shared/api/skill-candidates";
import { harnessStateFor } from "../../../../shared/settings/harness";
import { mergeSkillCandidates } from "../domain/skill-candidates";
import type { SettingsDependencies } from "../domain/ports";

export type SkillCandidatesError = { code: "not_found"; message: string };

export const skillCandidatesProjectNotFound =
  "プロジェクトが見つかりません。一覧から選び直してください。";

export function projectSkillLocations(projectPath: string): string[] {
  return [join(projectPath, ".claude", "skills"), join(projectPath, ".agents", "skills")];
}

export function globalSkillLocations(deps: {
  home: string;
  claudeConfigDir: string | null;
  codexHome: string | null;
}): string[] {
  return [
    join(deps.claudeConfigDir ?? join(deps.home, ".claude"), "skills"),
    join(deps.home, ".agents", "skills"),
    join(deps.codexHome ?? join(deps.home, ".codex"), "skills"),
  ];
}

async function harnessSkillLocations(
  values: Map<string, unknown>,
  isDirectory: (path: string) => Promise<boolean>,
): Promise<string[]> {
  const repository = values.get("harness_repository");
  if (typeof repository !== "string") return [];
  const state = harnessStateFor(repository, values.get("harness_state"));
  const version = state?.current?.path;
  if (!version) return [];
  const claude = join(version, "claude", "skills");
  const codex = join(version, "codex", "skills");
  const [hasClaude, hasCodex] = await Promise.all([isDirectory(claude), isDirectory(codex)]);
  if (hasClaude || hasCodex) return [...(hasClaude ? [claude] : []), ...(hasCodex ? [codex] : [])];
  return [join(version, "skills")];
}

export async function listSkillCandidates(
  projectId: string | undefined,
  deps: Pick<
    SettingsDependencies,
    "projectPath" | "readValues" | "skillFiles" | "home" | "claudeConfigDir" | "codexHome"
  >,
): Promise<Result<SkillCandidates, SkillCandidatesError>> {
  let projectPath: string | null = null;
  if (projectId !== undefined) {
    projectPath = deps.projectPath(projectId);
    if (projectPath === null)
      return err({ code: "not_found", message: skillCandidatesProjectNotFound });
  }
  const skillFiles = deps.skillFiles;
  const harnessPaths = await harnessSkillLocations(deps.readValues(), (path) =>
    skillFiles.isDirectory(path),
  );
  const locations: { source: SkillCandidateSource; path: string }[] = [
    ...harnessPaths.map((path) => ({ source: "harness" as const, path })),
    ...(projectPath === null
      ? []
      : projectSkillLocations(projectPath).map((path) => ({ source: "project" as const, path }))),
    ...globalSkillLocations({
      home: deps.home(),
      claudeConfigDir: deps.claudeConfigDir,
      codexHome: deps.codexHome,
    }).map((path) => ({ source: "global" as const, path })),
  ];
  const reads = await Promise.all(
    locations.map(async ({ source, path }) => {
      const read = await deps.skillFiles.readLocation(path);
      return read === null ? null : { source, ...read };
    }),
  );
  return ok(mergeSkillCandidates(reads.filter((read) => read !== null)));
}
