import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { buildCandidates, orderCandidates } from "./candidates";
import type { RecentEntry } from "./recent";

const counts = { decision: 0, instruction: 0, working: 0 };
const target = fc.record({
  updated: fc.nat(50),
  opened: fc.option(fc.nat(50), { nil: undefined }),
  unread: fc.boolean(),
  current: fc.boolean(),
});

test.prop([fc.array(target, { maxLength: 12 })])(
  "未読の会話を先頭に置き、表示中の候補を末尾に置き、未読の会話とそれ以外の中では、開いた記録のある候補を新しい順に記録の無い候補より前に並べ、記録の無い会話を最後の更新が新しい順に並べる",
  (conversations) => {
    const candidates = buildCandidates({
      workspaces: [{ id: "w", name: "仕事", projectIds: ["p"], counts }],
      projects: [
        {
          id: "p",
          name: "shop-api",
          workspaceId: "w",
          colorIndex: 0,
          counts,
          conversationCount: conversations.length,
        },
      ],
      conversations: conversations.map(({ updated, unread }, index) => ({
        id: `c${index}`,
        projectId: "p",
        title: `c${index}`,
        sign: "instruction",
        unread,
        status: "",
        lastActivityAt: updated,
        worktreeName: null,
        agent: "claude",
      })),
    });
    const facts = new Map<string, (typeof conversations)[number]>(
      conversations.map((fact, index) => [`conversation:c${index}`, fact] as const),
    );
    const recent: RecentEntry[] = [...facts].flatMap(([key, { opened }]) => {
      const [kind, id] = key.split(":") as ["conversation", string];
      return opened === undefined ? [] : [{ kind, id, at: opened }];
    });
    const current = new Set([...facts].filter(([, fact]) => fact.current).map(([key]) => key));

    const ordered = orderCandidates(candidates, recent, current).map(({ key }) => key);
    const head = ordered.slice(0, ordered.length - current.size);
    const unread = head.filter((key) => facts.get(key)?.unread === true);
    const others = head.filter((key) => facts.get(key)?.unread !== true);
    const openedUnread = unread.filter((key) => facts.get(key)!.opened !== undefined);
    const freshUnread = unread.filter((key) => facts.get(key)!.opened === undefined);
    const openedOthers = others.filter((key) => facts.get(key)?.opened !== undefined);
    const freshOthers = others.filter(
      (key) => facts.has(key) && facts.get(key)!.opened === undefined,
    );
    const expectedUnread = [...facts]
      .filter(([, fact]) => fact.unread && !fact.current)
      .map(([key]) => key);
    const openedTimes = (keys: string[]) => keys.map((key) => facts.get(key)!.opened);
    const byFreshness = (keys: string[]) =>
      [...keys].sort((a, b) => {
        const left = facts.get(a)!;
        const right = facts.get(b)!;
        return right.updated - left.updated || (a < b ? -1 : a > b ? 1 : 0);
      });

    expect({
      tail: new Set(ordered.slice(head.length)),
      unreadSet: new Set(unread),
      unreadPrefix: head.slice(0, unread.length),
      unreadOpenedPrefix: unread.slice(0, openedUnread.length),
      unreadOpenedTimes: openedTimes(openedUnread),
      unreadFreshOrder: freshUnread,
      othersOpenedPrefix: others.slice(0, openedOthers.length),
      othersOpenedTimes: openedTimes(openedOthers),
      othersConversationPrefix: others.slice(0, openedOthers.length + freshOthers.length),
      othersFreshOrder: freshOthers,
      nonConversations: others.filter((key) => !facts.has(key)),
    }).toEqual({
      tail: current,
      unreadSet: new Set(expectedUnread),
      unreadPrefix: unread,
      unreadOpenedPrefix: openedUnread,
      unreadOpenedTimes: openedTimes(openedUnread).sort((a, b) => b! - a!),
      unreadFreshOrder: byFreshness(freshUnread),
      othersOpenedPrefix: openedOthers,
      othersOpenedTimes: openedTimes(openedOthers).sort((a, b) => b! - a!),
      othersConversationPrefix: [...openedOthers, ...freshOthers],
      othersFreshOrder: byFreshness(freshOthers),
      nonConversations: ["project:p", "workspace:w", "workspace:all"],
    });
  },
);
