import { expect, it } from "vite-plus/test";
import { candidateSchema, lessonKinds, lessonTargets, redactLessonText } from "./lessons";

it("英数字の続きは識別子として残し、文頭・記号・日本語の直後の鍵は伏せる", () => {
  const key = "sk-" + "a".repeat(20);
  const id = "2AKIA" + "A".repeat(16);
  expect(
    redactLessonText(`${key} task-concurrency-integration-test ${id} key="${key}" 鍵${key}`),
  ).toBe(`[非公開] task-concurrency-integration-test ${id} key="[非公開]" 鍵[非公開]`);
});

it("既知の鍵、メール、秘密鍵の範囲だけを伏せる", () => {
  const text = [
    "連絡先 a@demo.example",
    "ghp_" + "a".repeat(20),
    "github_pat_" + "a".repeat(20),
    "AKIA" + "A".repeat(16),
    "-----BEGIN OPENSSH PRIVATE KEY-----\nexample\n-----END OPENSSH PRIVATE KEY-----",
    "別の値 -----BEGIN PRIVATE KEY-----\nexample",
  ].join("、");
  expect(redactLessonText(text)).toBe(
    "連絡先 [非公開]、[非公開]、[非公開]、[非公開]、[非公開]、別の値 [非公開]",
  );
});

it("（US-089）教訓の種類として review_finding を、直す先として app を読める", () => {
  expect(lessonKinds.parse("review_finding")).toBe("review_finding");
  expect(lessonTargets.parse("app")).toBe("app");
  const candidate = {
    kind: "review_finding",
    statement: "レビューでは同じ形の箇所を全部確かめる",
    appliesWhen: "同じ形の箇所がある変更をレビューするとき",
    direction: "short",
    ruleStatus: "absent",
    firstFailedStage: "review",
    target: "app",
    seqFrom: 1,
    seqTo: 5,
    flagged: false,
    urgency: "normal",
    note: "レビューで走査の漏れを指摘された",
  } as const;
  expect(candidateSchema.parse(candidate)).toEqual(candidate);
});
