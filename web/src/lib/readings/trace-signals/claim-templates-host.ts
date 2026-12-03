import type { ClaimPart, ClaimTemplate } from "@/lib/readings/trace-signals/claims";
import { formatSharePercent } from "@/lib/readings/trace-signals/claims";
import type { SubjectChip } from "@/lib/readings/trace-signals/view";

/**
 * The run-level kinds' claim templates, kind labels, row titles and figure
 * captions (`detect-host.ts`, RTL-410), spread into the maps of `claims.ts`
 * the way the workflow kinds are. Only function declarations are imported
 * from `claims.ts`, so the import cycle is safe at load time. No em dashes.
 */

export interface HostClaimFacts {
  release_failing: { version: string; share: number; bestVersion: string; bestShare: number };
  caller_misuse: { tool: SubjectChip; agent: string; share: number; othersShare: number };
  tool_mostly_failing: { tool: SubjectChip; share: number };
  gave_up_after_failure: { share: number; failed: number };
  stalled_calls: { tool: SubjectChip; stalls: number; medianMs: number };
  telemetry_gap: { gap: "agent_name" | "run_attrs"; share: number };
}

const GAP_ATTRIBUTE: Readonly<Record<HostClaimFacts["telemetry_gap"]["gap"], string>> = {
  agent_name: "gen_ai.agent.name",
  run_attrs: "ratel.run.*",
};

export const HOST_CLAIM_TEMPLATES: {
  readonly [K in keyof HostClaimFacts]: ClaimTemplate<K>;
} = {
  release_failing: {
    claim: ({ version, share, bestVersion, bestShare }): ClaimPart[] => [
      `Runs on ${version} fail ${formatSharePercent(share)} of the time, against ${formatSharePercent(bestShare)} on ${bestVersion}.`,
    ],
    fix: ({ version, bestVersion }) =>
      `Compare what changed between ${bestVersion} and ${version}, starting with the failed runs below.`,
  },
  caller_misuse: {
    claim: ({ tool, agent, share, othersShare }): ClaimPart[] => [
      { chip: tool },
      ` fails ${formatSharePercent(share)} of the time when ${agent} calls it, against ${formatSharePercent(othersShare)} for other agents.`,
    ],
    fix: ({ tool, agent }) =>
      `Make ${tool.label}'s description and input schema say what ${agent} gets wrong.`,
  },
  tool_mostly_failing: {
    claim: ({ tool, share }): ClaimPart[] => [
      { chip: tool },
      ` fails on ${formatSharePercent(share)} of its calls.`,
    ],
    fix: ({ tool }) =>
      `Check ${tool.label}'s precondition and description: agents call it when it cannot work.`,
  },
  gave_up_after_failure: {
    claim: ({ share }): ClaimPart[] => [
      `After ${formatSharePercent(share)} of failed runs, nobody tried again within 15 minutes.`,
    ],
    fix: () => "Look at how these runs failed. The person stopped there.",
  },
  stalled_calls: {
    claim: ({ tool, stalls }): ClaimPart[] => [
      { chip: tool },
      ` is usually quick, but ${stalls} of its calls hung for far longer.`,
    ],
    fix: ({ tool }) => `Look for a lock or a slow dependency behind ${tool.label}.`,
  },
  telemetry_gap: {
    claim: ({ gap, share }): ClaimPart[] => [
      `${formatSharePercent(share)} of runs arrive without ${GAP_ATTRIBUTE[gap]}.`,
    ],
    fix: ({ gap }) => `Send ${GAP_ATTRIBUTE[gap]} from every release.`,
  },
};

export const HOST_KIND_LABELS: { readonly [K in keyof HostClaimFacts]: string } = {
  release_failing: "One release fails more",
  caller_misuse: "One caller misuses a tool",
  tool_mostly_failing: "Fails on many calls",
  gave_up_after_failure: "Gave up after a failure",
  stalled_calls: "Calls that hang",
  telemetry_gap: "Missing telemetry",
};

export const HOST_KIND_TITLES: { readonly [K in keyof HostClaimFacts]: string } = {
  release_failing: "A release fails more often",
  caller_misuse: "One agent gets a tool wrong",
  tool_mostly_failing: "A tool fails on many calls",
  gave_up_after_failure: "People give up after a failure",
  stalled_calls: "A quick tool sometimes hangs",
  telemetry_gap: "Some releases send less",
};

export const HOST_FIGURE_CAPTIONS: { readonly [K in keyof HostClaimFacts]: string } = {
  release_failing: "of runs failed",
  caller_misuse: "failed",
  tool_mostly_failing: "failed",
  gave_up_after_failure: "not retried",
  stalled_calls: "hung",
  telemetry_gap: "missing",
};
