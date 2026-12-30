import { StatusDot } from "@ratel/design-system/badge";
import { Callout } from "@ratel/design-system/states";
import { FirstTraceLink } from "@/components/console/settings/ApiKeyCta";
import { fmtCost } from "@/lib/platform/format";
import type { AgentMap as AgentMapModel } from "@/lib/views/harness/map-model";
import type { AdviceView } from "@/lib/views/harness/page-model";
import { AgentMap } from "./AgentMap";

/** The landing view of Harness: whether a new run is worth it, and the agent with what waits on it. */
export function HarnessHome({ map, advice }: { map: AgentMapModel; advice: AdviceView }) {
  return (
    <div className="flex flex-col gap-4">
      {map.hasTraces ? (
        <Advice advice={advice} />
      ) : (
        <Callout
          title="No traces in the last 30 days"
          action={<FirstTraceLink className="text-ui font-medium text-fg hover:underline" />}
        >
          The parts of your agent and their suggestions come from its traces.
        </Callout>
      )}
      <AgentMap map={map} />
      {map.fixesComplete || !map.parts.some(({ suggestions }) => suggestions.length > 0) ? null : (
        <p className="text-xs text-fg-subtle">
          Some fixes could not be read, so a part can have more suggestions.
        </p>
      )}
    </div>
  );
}

function Advice({ advice }: { advice: AdviceView }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui" data-run-advice="">
      <StatusDot tone={advice.tone} label={advice.label} />
      <span className="text-fg-muted">{advice.reason}</span>
      <span className="text-fg-subtle">
        {advice.maxCostUsd === null
          ? "The cost of a run is not known."
          : `The agent answers of a run cost about ${fmtCost(advice.maxCostUsd)} at most.`}
      </span>
    </div>
  );
}
