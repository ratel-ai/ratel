import { readAgentCardAction } from "@/app/(console)/project/[projectId]/agent/card-actions";
import { readSample } from "@/lib/agents/demo/sample";
import { FAILING_TOOL, readSiteAgentFacts } from "@/lib/agents/demo/site-copilot";
import { projectRoot } from "@/lib/console/navigation";
import {
  guardRule,
  type SampleGuard,
  sampleFinding,
  sampleFix,
} from "@/lib/console/onboarding/flow/sample-loop";
import { tracePreview } from "@/lib/console/onboarding/flow/trace-preview";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { getDb } from "@/lib/platform/db/client";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { loadFixes } from "@/lib/views/fixes/load";
import { StepPanelFrame } from "./frame";
import { SampleLoop, SamplePreparing } from "./sample-loop";
import type { StepPanelProps } from "./types";

/**
 * The sample step: while the person's own runs are on their way, a finding, its fix and its guard
 * on the sample project (Site Copilot), each from the sample's own data. The finding is read from
 * its spans, the fix is the one its Fixes page lists for the tool, and the guard is the project
 * agent's proposal card: Accept makes the alert, with the card's own action. The step is done once
 * the card is decided. A sample still being seeded shows as being prepared; a read that fails
 * leaves the beat out, and the step can always be skipped. The step shows and does not tell: a
 * number, a run, a prompt and a rule, with next to no prose.
 */
export async function SampleStep({ organization, step, nextHref }: StepPanelProps) {
  const sample = await readSample(organization.id);
  const loop =
    sample?.projectId && sample.cardId && !sample.preparing
      ? await loadSampleLoop(sample.projectId, sample.cardId)
      : null;
  const sampleHref = sample?.projectId ? projectRoot(sample.projectId) : null;
  return (
    <StepPanelFrame
      step={step}
      done="You saw a finding, its fix and its guard."
      donePreview={
        sampleHref ? (
          <a
            href={sampleHref}
            className="self-start text-sm text-fg-muted underline decoration-line-strong underline-offset-4 hover:text-fg"
          >
            Open the sample project
          </a>
        ) : null
      }
    >
      {loop ? <SampleLoop {...loop} nextHref={nextHref} /> : <SamplePreparing />}
    </StepPanelFrame>
  );
}

/** Each beat's data, read together; a beat whose read fails is left out (null). */
async function loadSampleLoop(projectId: string, cardId: string) {
  const distinctId = `project:${projectId}`;
  const scope = await findProjectScope(projectId);
  if (!scope) return null;
  const [facts, fixes, card] = await Promise.all([
    loadOrFallback({
      operation: "onboarding_sample_facts",
      distinctId,
      fallback: null,
      load: () => readSiteAgentFacts(projectId, Date.now(), getDb()),
    }),
    loadOrFallback({
      operation: "onboarding_sample_fixes",
      distinctId,
      fallback: null,
      load: () => loadFixes({ projectId, organization: scope.organization, topics: false }),
    }),
    readAgentCardAction({ projectId, cardId }),
  ]);
  const finding = facts
    ? sampleFinding({
        tool: FAILING_TOOL,
        calls: facts.toolCalls,
        failures: facts.toolFailures,
      })
    : null;
  if (!finding) return null;
  const traceId = facts?.failedTraceIds[0] ?? null;
  const timeline = traceId
    ? await loadOrFallback({
        operation: "onboarding_sample_trace",
        distinctId,
        fallback: null,
        load: () => tracePreview(projectId, traceId),
      })
    : null;
  const fix = fixes ? sampleFix(fixes.open, FAILING_TOOL) : null;
  const guard: SampleGuard | null = card.ok
    ? {
        cardId: card.card.id,
        title: card.card.title,
        rule: guardRule(card.card.action),
        open: card.card.status === "open",
      }
    : null;
  return {
    sampleProjectId: projectId,
    finding,
    timeline,
    fix,
    guard,
  };
}
