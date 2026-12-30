import type { AgentPort } from "../../../../shared/agent-port";

export type AiActivity = {
  enter(): () => void;
  count(): number;
};

export function createAiActivity(): AiActivity {
  let active = 0;
  return {
    enter() {
      active += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        active -= 1;
      };
    },
    count: () => active,
  };
}

export function withAiActivity(agent: AgentPort, activity: AiActivity): AgentPort {
  return {
    ...(agent.supportsTimelineReminders
      ? { supportsTimelineReminders: (selected) => agent.supportsTimelineReminders!(selected) }
      : {}),
    open: (params) => agent.open(params),
    fork: (sessionId, opts) => agent.fork(sessionId, opts),
    complete: (params) => {
      const leave = activity.enter();
      const result = agent.complete(params);
      void result.then(leave, leave);
      return result;
    },
    commands: (params) => agent.commands(params),
    models: (selected, apiProvider) => agent.models(selected, apiProvider),
    ...(agent.subagentHistory ? { subagentHistory: agent.subagentHistory } : {}),
  };
}
