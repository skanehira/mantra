import { fc, test } from "@fast-check/vitest";
import { expect } from "vite-plus/test";
import { treeContents } from "./tree-state";

const name = fc.stringMatching(/^[a-z]{1,12}$/);
test.prop({
  names: fc.uniqueArray(name, { minLength: 1, maxLength: 8 }),
  index: fc.nat(),
  expanded: fc.boolean(),
})(
  "プロジェクト名を大文字で探すと所属する会話をすべて表示し、元の開閉と色の順を保つ",
  ({ names, index, expanded }) => {
    const projects = names.map((name, i) => ({
      id: String(i),
      name,
      flowPaused: false,
      counts: { decision: 0, instruction: 0, working: 0 },
      conversations: [{ id: "c", title: "会話", sign: "working" as const, unread: false }],
      issues: [],
      terminals: [],
    }));
    const data = { projects, urgent: [], homeTerminals: [] };
    const selected = index % projects.length;
    const expansion = { urgent: false, projects: expanded ? [String(selected)] : [] };
    const term = names[selected];
    const found = treeContents(data, " " + term.toUpperCase() + " ", expansion);
    expect(found.projects).toEqual(
      projects.flatMap((project, i) =>
        project.name.includes(term) ? [{ ...project, index: i, expanded: true, match: true }] : [],
      ),
    );
    expect(treeContents(data, "", expansion).projects[selected]).toEqual({
      ...projects[selected],
      index: selected,
      expanded,
      match: true,
    });
  },
);
