import { Callout } from "@ratel/design-system/states";
import Link from "next/link";
import type { ReactNode } from "react";
import { FirstTraceLink } from "@/components/console/settings/ApiKeyCta";
import { fmtCost } from "@/lib/platform/format";
import type { AgentMap as AgentMapModel } from "@/lib/views/harness/map-model";
import type { AdviceView } from "@/lib/views/harness/page-model";
import { AgentMap } from "./AgentMap";
import { PartAdvice } from "./PartAdvice";

/** The landing view of Harness: whether a new run of each part is worth it, and the agent with what waits on it. */
export function HarnessHome({
  map,
  advice,
  shares,
}: {
  map: AgentMapModel;
  advice: AdviceView;
  /** What each part adds to the overall score. */
  shares?: ReactNode;
}) {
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
      {shares}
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
    <div className="flex flex-col gap-1 text-ui" data-run-advice="">
      {[advice.parts.prompt, advice.parts.playbook].map((one) => (
        <p key={one.part} className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          <Link
            href={one.href}
            className="w-28 rounded-md font-medium text-fg outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
          >
            {one.title}
          </Link>
          <PartAdvice advice={one} />
        </p>
      ))}
      <p className="text-fg-subtle">
        {advice.maxCostUsd === null
          ? "The cost of a run is not known."
          : `The agent answers of a run cost about ${fmtCost(advice.maxCostUsd)} at most.`}
      </p>
    </div>
  );
}
