import type { Agent, ApiProvider } from "../../../../shared/agent";
import type { Command } from "../../../../shared/agent-port";
type CommandKey = {
  projectId: string;
  agent: Agent;
  apiProvider: ApiProvider | null;
  model: string | null;
};
const keyOf = ({ projectId, agent, apiProvider, model }: CommandKey) =>
  JSON.stringify([projectId, agent, apiProvider, model]);
export class CommandCache {
  private conversations = new Map<string, { groupKey: string; commands: Command[] }>();
  private groups = new Map<string, Command[]>();
  remember(conversationId: string, key: CommandKey, commands: Command[]): void {
    const groupKey = keyOf(key);
    for (const [id, remembered] of this.conversations)
      if (remembered.groupKey === groupKey) this.conversations.delete(id);
    this.conversations.set(conversationId, { groupKey, commands });
    this.groups.set(groupKey, commands);
  }
  forget(conversationId: string): void {
    this.conversations.delete(conversationId);
  }
  clear(): void {
    this.conversations.clear();
    this.groups.clear();
  }
  read(conversationId: string, key: CommandKey): Command[] | undefined {
    const groupKey = keyOf(key);
    const remembered = this.conversations.get(conversationId);
    return remembered?.groupKey === groupKey ? remembered.commands : this.groups.get(groupKey);
  }
}
