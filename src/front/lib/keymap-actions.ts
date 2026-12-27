import type { ActionInfo, KeymapEntry } from "../buffer/keymap/registry";
import { numberedConversationAction } from "./conversation/keymap";

const projectActions = new Map([["settings.project.remove", "プロジェクトの登録を解除する"]]);

const improvementActions: Record<string, ActionInfo> = {
  "improvement.question": {
    name: "improvement.question",
    label: "改善案の箇所に質問を書く",
    group: "質問と指示",
    where: "改善案の差分とファイル全体",
    views: ["improvements"],
    range: true,
  },
  "improvement.instruct": {
    name: "improvement.instruct",
    label: "改善案の箇所に指示を書く",
    group: "質問と指示",
    where: "改善案の差分とファイル全体",
    views: ["improvements"],
    range: true,
  },
  "improvement.background": {
    name: "improvement.background",
    label: "変更の背景を開く",
    group: "会話",
    where: "改善案の変更の単位",
    views: ["improvements"],
  },
};

export function describeDynamicAction(name: string): ActionInfo | undefined {
  if (name in improvementActions) return improvementActions[name];
  const project = /^([^:]+):([a-zA-Z0-9_-]+)$/.exec(name);
  if (!project) return numberedConversationAction(name);
  const label = projectActions.get(project[1]);
  if (!label) return;
  return {
    name,
    label: `${label}（${project[2]}）`,
    where: "設定",
    views: ["settings"],
    group: "そのほか",
  };
}

export function withSavedActions(
  actions: ActionInfo[],
  entries: readonly KeymapEntry[],
): ActionInfo[] {
  const descriptions = new Map(actions.map((action) => [action.name, action]));
  for (const { to } of entries) {
    if (!to || !("action" in to)) continue;
    const info = describeDynamicAction(to.action);
    if (info) descriptions.set(info.name, info);
  }
  return [...descriptions.values()];
}
