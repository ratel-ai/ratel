import { Callout } from "@ratel/design-system/states";
import type { AgentModelNotice } from "@/lib/agents/config";

/**
 * Above the Agent chat when the deployment has no model for the agents (`agentModelNotice`): what
 * to set, said before the first message instead of after a run fails.
 */
export function AgentNoModelNotice({ notice }: { notice: AgentModelNotice }) {
  return (
    <Callout tone="warning" title={notice.title} className="mb-6">
      {notice.lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </Callout>
  );
}
