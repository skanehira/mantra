export type BackgroundLesson = {
  statement: string;
  appliesWhen: string;
  evidence: readonly { note: string; conversationTitle?: string | null }[];
};

export type BackgroundJudgment = { title: string; reason: string };

export type CommitBackgroundLesson = {
  id: string;
  statement: string;
  appliesWhen: string;
  createdAt: number;
};

export function commitBackground(input: {
  source: "lessons" | "criteria";
  lessons: readonly CommitBackgroundLesson[];
  judgments: readonly BackgroundJudgment[];
}): string {
  if (input.source === "lessons") {
    const sorted = [...input.lessons].sort(
      (left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id),
    );
    return sorted
      .map((lesson) => `- ${lesson.statement}\n  当てはまる場面: ${lesson.appliesWhen}`)
      .join("\n");
  }
  return input.judgments
    .map((judgment) => `- 却下の理由 (${judgment.title}): ${judgment.reason}`)
    .join("\n");
}

export function changeBackground(input: {
  source: "lessons" | "criteria";
  lessons: readonly BackgroundLesson[];
  judgments: readonly BackgroundJudgment[];
  error: string | null;
  loosensVerification: boolean;
  justification: string | null;
}): string {
  const parts: string[] = [];
  if (input.source === "lessons") {
    for (const lesson of input.lessons) {
      const lines = [`- **${lesson.statement}**`, `  当てはまる場面: ${lesson.appliesWhen}`];
      for (const evidence of lesson.evidence) {
        const title = evidence.conversationTitle ? ` (${evidence.conversationTitle})` : "";
        lines.push(`  根拠${title}: ${evidence.note}`);
      }
      parts.push(lines.join("\n"));
    }
  } else {
    for (const judgment of input.judgments) {
      parts.push(`- 却下の理由 (${judgment.title}): ${judgment.reason}`);
    }
  }
  if (input.error) parts.push(`直した理由: ${input.error}`);
  if (input.loosensVerification) {
    parts.push(
      [
        "検証を緩める変更を含む",
        `レビューの観点か機械の検査を、消すか弱める変更です。差分で消える行を確かめてください。`,
        `AI が示した根拠: ${input.justification ?? ""}`,
      ].join("\n"),
    );
  }
  return parts.join("\n\n");
}

export function itemCautions(input: {
  loosensVerification: boolean;
  justification: string | null;
}): [string, string][] {
  if (!input.loosensVerification) return [];
  return [
    [
      "検証を緩める変更を含む",
      `レビューの観点か機械の検査を、消すか弱める変更です。差分で消える行を確かめてください。AI が示した根拠: ${input.justification ?? ""}`,
    ],
  ];
}
