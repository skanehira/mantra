import type { ProjectsResponse } from "../../shared/inbox/schema";
import type { TreeExpansion } from "../buffer/position-store";

export function treeParent(id: string) {
  if (id.startsWith("urgent:")) return "urgent";
  const [kind, project] = id.split(":");
  if (kind === "project" && id.split(":").length > 2) return "project:" + project;
}

export function treeContents(
  data: ProjectsResponse | null,
  query: string,
  expansion: TreeExpansion,
) {
  const term = query.trim().toLowerCase();
  const matches = (label: string) => label.toLowerCase().includes(term);
  const urgent = (data?.urgent ?? []).filter(
    (item) => matches(item.project.name) || matches(item.title.replace(/^会話: /, "")),
  );
  const projects = (data?.projects ?? []).flatMap((project, index) => {
    const { name, conversations, issues, terminals } = project;
    const all = matches(name);
    const children = {
      conversations: conversations.filter((item) => all || matches(item.title || "(題名なし)")),
      issues: issues.filter((item) => all || matches("#" + item.number + " " + item.title)),
      terminals: terminals.filter((item) => all || matches(item.name)),
    };
    if (!all && !Object.values(children).some((list) => list.length)) return [];
    return [
      {
        ...project,
        ...children,
        index,
        match: all,
        expanded: !!term || expansion.projects.includes(project.id),
      },
    ];
  });
  return {
    filtering: !!term,
    urgent,
    expanded: !!term || expansion.urgent,
    projects,
    home: (data?.homeTerminals ?? []).filter((item) => matches(item.name)),
  };
}
