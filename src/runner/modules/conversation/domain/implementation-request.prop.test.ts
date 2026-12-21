import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import {
  buildImplementationRequest,
  parseCompleteDesignInput,
  requestHash,
  type ImplementRequest,
} from "./implementation-request";

const nonBlank = (min: number, max: number) =>
  fc
    .array(fc.constantFrom("a", "決", "😀", "-", " ", "　", "B"), {
      minLength: min,
      maxLength: max,
    })
    .map((items) => items.join(""))
    .filter((text) => text.trim() !== "" && !text.includes("\n") && !text.includes("\r"));

const skill = fc
  .array(fc.constantFrom("a", "b", "Z", "0", "-", "_", ":", ".", "/"), {
    minLength: 1,
    maxLength: 20,
  })
  .map((items) => items.join(""))
  .filter((text) => text.trim() === text && !/\s/.test(text));

const hex = (length: number) =>
  fc
    .array(fc.constantFrom(..."0123456789abcdef".split("")), {
      minLength: length,
      maxLength: length,
    })
    .map((items) => items.join(""));
const baseCommit = fc.oneof(hex(40), hex(64));

const pathPart = (max: number) =>
  fc
    .array(fc.constantFrom("a", "b", "決", "-", "_", "."), { minLength: 1, maxLength: max })
    .map((items) => items.join(""))
    .filter((part) => part !== "." && part !== "..");

const documentPath = fc.tuple(pathPart(8), pathPart(12)).map(([dir, file]) => `${dir}/${file}`);

const documents = fc.uniqueArray(documentPath, { minLength: 0, maxLength: 3 });
const issues = fc.uniqueArray(fc.integer({ min: 1, max: 100_000 }), { minLength: 0, maxLength: 3 });

const optionalText = (min: number, max: number) =>
  fc.option(nonBlank(min, max), { nil: undefined });

const validInput = fc
  .record({
    approval_seq: fc.integer({ min: 1, max: 1_000_000 }),
    skill,
    skill_source: fc.oneof(
      fc.integer({ min: 1, max: 1_000_000 }).map((seq) => ({ seq })),
      fc.constant({ path: "AGENTS.md" }),
      fc.constant({ path: "CLAUDE.md" }),
      fc.constant({ setting: "implementation_skill" }),
    ),
    subject: nonBlank(1, 40),
    base_commit: baseCommit,
    documents,
    issues,
    requirements: optionalText(1, 100),
    instructions: optionalText(1, 100),
    worktree: nonBlank(1, 80),
  })
  .filter(
    ({ documents, issues, requirements }) =>
      documents.length > 0 || issues.length > 0 || requirements !== undefined,
  );

test.prop([validInput])(
  "受け付けた実装の依頼は、対象・設計書・issue・要件・スキル・追加の指示・作業場所を過不足なく初回の指示に含める",
  (input) => {
    const parsed = parseCompleteDesignInput({
      mode: "implement",
      approval_seq: input.approval_seq,
      skill: input.skill,
      skill_source: input.skill_source,
      subject: input.subject,
      base_commit: input.base_commit,
      ...(input.documents.length ? { documents: input.documents } : {}),
      ...(input.issues.length ? { issues: input.issues } : {}),
      ...(input.requirements !== undefined ? { requirements: input.requirements } : {}),
      ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const request = parsed.request as ImplementRequest;
    expect(request.subject).toBe(input.subject.trim());
    expect(request.skill).toBe(input.skill);
    expect(request.baseCommit).toBe(input.base_commit);
    expect(request.documents).toEqual(input.documents);
    expect(request.issues).toEqual(input.issues);
    expect(request.requirements).toBe(input.requirements?.trim() ?? null);
    expect(request.instructions).toBe(input.instructions?.trim() ?? null);
    const text = buildImplementationRequest({
      subject: request.subject,
      skill: request.skill,
      skillCommand: `/${request.skill}`,
      documents: request.documents,
      issues: request.issues,
      requirements: request.requirements,
      instructions: request.instructions,
      worktreePath: input.worktree,
    });
    expect(text.startsWith(`/${request.skill} ${request.subject}を実装してください。\n`)).toBe(
      true,
    );
    const positions: number[] = [];
    const addPosition = (needle: string, from = 0) => {
      const index = text.indexOf(needle, from);
      expect(index).toBeGreaterThanOrEqual(0);
      positions.push(index);
      return index;
    };
    addPosition(`${request.subject}を実装してください。`);
    let cursor = 0;
    for (const document of request.documents)
      cursor = addPosition(`設計書　${document}`, cursor) + 1;
    if (request.issues.length)
      cursor =
        addPosition(
          `対象 issue　${request.issues.map((number) => `#${number}`).join("、")}`,
          cursor,
        ) + 1;
    if (request.requirements !== null)
      cursor = addPosition(`要件　${request.requirements}`, cursor) + 1;
    cursor = addPosition(`実装スキル　${request.skill}`, cursor) + 1;
    if (request.instructions !== null)
      cursor = addPosition(`追加の指示　${request.instructions}`, cursor) + 1;
    cursor = addPosition(`作業場所　${input.worktree}`, cursor) + 1;
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(text).toContain(`対象「${request.subject}」`);
    expect(text).toContain(`作業場所「${input.worktree}」`);
  },
);

test.prop([validInput])(
  "同じ依頼をどの順で組み立てても照合値は同じで、対象を変えると変わる",
  (input) => {
    const raw = {
      mode: "implement" as const,
      approval_seq: input.approval_seq,
      skill: input.skill,
      skill_source: input.skill_source,
      subject: input.subject,
      base_commit: input.base_commit,
      ...(input.documents.length ? { documents: input.documents } : {}),
      ...(input.issues.length ? { issues: input.issues } : {}),
      ...(input.requirements !== undefined ? { requirements: input.requirements } : {}),
      ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
    };
    const reversed = Object.fromEntries(Object.entries(raw).reverse());
    const a = parseCompleteDesignInput(raw);
    const b = parseCompleteDesignInput(reversed);
    if (!a.ok || !b.ok) throw new Error("受け付けられませんでした");
    expect(requestHash(a.request)).toBe(requestHash(b.request));
    expect(requestHash(a.request)).not.toBe(
      requestHash({ ...(a.request as ImplementRequest), subject: `${input.subject.trim()}。` }),
    );
  },
);
