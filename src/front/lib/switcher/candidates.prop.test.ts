import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { buildCandidates, orderCandidates } from "./candidates";
import type { RecentEntry } from "./recent";

const counts = { decision: 0, instruction: 0, working: 0 };
const target = fc.record({
  updated: fc.nat(50),
  opened: fc.option(fc.nat(50), { nil: undefined }),
  current: fc.boolean(),
});

test.prop([fc.array(target, { maxLength: 12 }), fc.array(target, { maxLength: 12 })])(
  "表示中の候補を末尾に置き、残りは開いた記録のある候補を新しい順に、記録の無い候補より前に並べる",
  (conversations, issues) => {
    const candidates = buildCandidates({
      workspaces: [{ id: "w", name: "仕事", projectIds: ["p"], counts }],
      projects: [
        {
          id: "p",
          name: "shop-api",
          workspaceId: "w",
          flowPaused: false,
          counts,
          conversationCount: conversations.length,
          issueCount: issues.length,
        },
      ],
      conversations: conversations.map(({ updated }, index) => ({
        id: `c${index}`,
        projectId: "p",
        title: `c${index}`,
        sign: "instruction",
        unread: false,
        status: "",
        lastActivityAt: updated,
        worktreeName: null,
        provider: "claude",
      })),
      issues: issues.map(({ updated }, index) => ({
        id: `i${index}`,
        projectId: "p",
        number: index + 1,
        title: `i${index}`,
        state: "triage",
        sign: "waiting",
        unread: false,
        status: "",
        priority: null,
        lastActivityAt: updated,
      })),
    });
    const facts = new Map<string, (typeof conversations)[number]>([
      ...conversations.map((fact, index) => [`conversation:c${index}`, fact] as const),
      ...issues.map((fact, index) => [`issue:i${index}`, fact] as const),
    ]);
    const recent: RecentEntry[] = [...facts].flatMap(([key, { opened }]) => {
      const [kind, id] = key.split(":") as ["conversation" | "issue", string];
      return opened === undefined ? [] : [{ kind, id, at: opened }];
    });
    const current = new Set([...facts].filter(([, fact]) => fact.current).map(([key]) => key));

    const ordered = orderCandidates(candidates, recent, current).map(({ key }) => key);

    const head = ordered.slice(0, ordered.length - current.size);
    const opened = head.filter((key) => facts.get(key)?.opened !== undefined);
    expect({
      tail: new Set(ordered.slice(head.length)),
      openedFirst: head.slice(0, opened.length),
      openedTimes: opened.map((key) => facts.get(key)!.opened),
    }).toEqual({
      tail: current,
      openedFirst: opened,
      openedTimes: opened.map((key) => facts.get(key)!.opened).sort((a, b) => b! - a!),
    });
  },
);
