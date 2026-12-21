import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  selectSkillDirectoryNames,
  skillLocationLimit,
  type SkillDirectoryRead,
} from "../domain/skill-candidates";
import type { ReadWait, SkillDirectoryReader } from "../domain/ports";

export const nodeSkillDirectories: SkillDirectoryReader = {
  readdir: (path) => readdir(path, { withFileTypes: true }),
  stat,
};

const nodeWait: ReadWait = (ms, signal) => delay(ms, undefined, { signal });
const skillLocationReadLimitMs = 3000;

export async function directoryAt(reader: SkillDirectoryReader, path: string): Promise<boolean> {
  return reader.stat(path).then(
    (info) => info.isDirectory(),
    () => false,
  );
}

export async function fileAt(reader: SkillDirectoryReader, path: string): Promise<boolean> {
  return reader.stat(path).then(
    (info) => info.isFile(),
    () => false,
  );
}

async function withinReadLimit<T>(wait: ReadWait, work: () => Promise<T>, timedOut: T): Promise<T> {
  const abort = new AbortController();
  const expired = wait(skillLocationReadLimitMs, abort.signal).then(
    () => timedOut,
    () => timedOut,
  );
  try {
    return await Promise.race([work(), expired]);
  } finally {
    abort.abort();
  }
}

export function createSkillCandidateFiles(
  options: {
    directories?: SkillDirectoryReader;
    wait?: ReadWait;
    limit?: number;
  } = {},
): {
  readLocation(path: string): Promise<SkillDirectoryRead | null>;
  isDirectory(path: string): Promise<boolean>;
} {
  const directories = options.directories ?? nodeSkillDirectories;
  const wait = options.wait ?? nodeWait;
  const limit = options.limit ?? skillLocationLimit;
  return {
    isDirectory: (path) => directoryAt(directories, path),
    readLocation: (path) =>
      withinReadLimit<SkillDirectoryRead | null>(
        wait,
        async () => {
          let dirents: { name: string }[];
          try {
            dirents = await directories.readdir(path);
          } catch {
            return null;
          }
          const selected = selectSkillDirectoryNames(
            dirents.map((dirent) => dirent.name),
            limit,
          );
          const found = await Promise.all(
            selected.names.map(async (name) => {
              const directory = join(path, name);
              if (!(await directoryAt(directories, directory))) return null;
              if (!(await fileAt(directories, join(directory, "SKILL.md")))) return null;
              return name;
            }),
          );
          return {
            names: found.filter((name): name is string => name !== null),
            truncated: selected.truncated,
          };
        },
        null,
      ),
  };
}
