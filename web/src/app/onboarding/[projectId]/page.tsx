import { notFound } from "next/navigation";
// Fills the onboarding's sample seams (`sample-seams.ts`): the flow then has its sample step.
import "@/lib/agents/demo/sample";
import { withConsoleAccessGate } from "@/components/console/onboarding/flow/access-gate";
import {
  BackgroundPill,
  type TraceWatch,
} from "@/components/console/onboarding/flow/BackgroundPill";
import { OnboardingFlowView } from "@/components/console/onboarding/flow/OnboardingFlowView";
import { StepActions } from "@/components/console/onboarding/flow/StepActions";
import { StepSeen } from "@/components/console/onboarding/flow/StepSeen";
import { STEP_PANELS } from "@/components/console/onboarding/flow/steps";
import { ReadyActions, ReadyPanel } from "@/components/console/onboarding/flow/steps/ready";
import { OnboardingBackground } from "@/components/console/onboarding/OnboardingBackground";
import { composition } from "@/lib/composition";
import { projectRoot } from "@/lib/console/navigation";
import { readFirstLook } from "@/lib/console/onboarding/flow/first-look";
import { RUNNING_LABEL, stepHref } from "@/lib/console/onboarding/flow/guidance";
import { readOnboardingFlow } from "@/lib/console/onboarding/flow/readers";
import { readyRows, readyTitle } from "@/lib/console/onboarding/flow/ready";
import {
  firstRun,
  isOnboardingStep,
  type OnboardingFlow,
  type OnboardingStepId,
  skippable,
} from "@/lib/console/onboarding/flow/steps";
import { firstTraceRead } from "@/lib/console/onboarding/flow/trace-preview";
import {
  awaitsFirstTrace,
  flowLevel,
  flowStepHref,
  READY,
  READY_OFFERS,
  readyHref,
  selectStep,
  stepAfter,
  stepBefore,
  stepPlace,
} from "@/lib/console/onboarding/flow/walk";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { apiUrl, BASE_URL } from "@/lib/platform/app-config";
import { dbConfigured } from "@/lib/platform/db/request";
import { loadOrFallback } from "@/lib/platform/resilient-read";

export const metadata = { title: "Set up your project" };

// Not validated for instant navigation, like `/onboarding` and the console layout: the root layout
// blocks above every page (the edition's provider renders there, outside any `<Suspense>`), so
// Next cannot render this segment to check it. The page still draws its header first.
export const instant = false;

type Props = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ step?: string | string[] }>;
};

/**
 * One step of the onboarding flow after the project is named (`?step=<id>`, else the next one),
 * in the card of the route's layout, which stays while the steps change. It reads
 * `readOnboardingFlow`, the model the MCP tool `onboarding_status` returns. Outside the console
 * shell, like `/onboarding`.
 */
export default async function OnboardingFlowStepPage({ params, searchParams }: Props) {
  if (!(await dbConfigured())) notFound();
  const { projectId } = await params;
  const { project, organization } = await requireProjectScope(projectId);
  const whole = await readOnboardingFlow(project);

  // The page walks the first run. A step outside it, asked for by its address (the Overview's
  // checklist links it), shows in the whole flow.
  const requested = (await searchParams).step;
  const asked = Array.isArray(requested) ? requested[0] : requested;
  const first = firstRun(whole);
  const outside =
    isOnboardingStep(asked) &&
    !first.steps.some((step) => step.id === asked) &&
    whole.steps.some((step) => step.id === asked);
  const flow = outside ? whole : first;
  const ui = await composition.ui?.();
  // The edition's backdrop follows the flow; it draws over the core's light, under the card.
  const Backdrop = ui?.OnboardingArt?.Backdrop ?? OnboardingBackground;
  const dashboard = projectRoot(project.id);

  // The first run's closing screen: what is set, and the way into the project.
  if (asked === READY) {
    const last = first.steps.at(-1)?.id ?? "name";
    const tracesIn = whole.steps.some((step) => step.id === "traces" && step.state === "done");
    const distinctId = `project:${project.id}`;
    const [look, trace] = tracesIn
      ? await Promise.all([
          loadOrFallback({
            operation: "onboarding_first_look",
            distinctId,
            fallback: null,
            load: () => readFirstLook(project.id),
          }),
          loadOrFallback({
            operation: "onboarding_trace_preview",
            distinctId,
            fallback: null,
            load: () => firstTraceRead(project.id),
          }),
        ])
      : [null, null];
    // The console's test trace proves the address: the agent itself is still to connect.
    const testOnly = trace?.test ?? false;
    return withConsoleAccessGate(
      <>
        <div className="fixed inset-0 -z-10">
          <Backdrop level={1} step={last} />
        </div>
        <OnboardingFlowView
          step={READY}
          place={{ index: first.steps.length, total: first.steps.length }}
          panel={
            <ReadyPanel
              title={readyTitle(whole, testOnly)}
              rows={readyRows({ id: project.id, name: project.name }, whole, testOnly)}
              look={testOnly ? null : look}
            />
          }
          actions={
            <ReadyActions prevHref={flowStepHref(project.id, last)} projectHref={dashboard} />
          }
        />
        <BackgroundPill current={READY} trace={traceWatch(whole, null, project.id)} work={[]} />
      </>,
    );
  }

  const selected = selectStep(flow, requested);
  // The walk ends on the closing screen; a step outside the first run ends in the project. A
  // connection the closing screen offers (Slack, GitHub) is between that screen and itself.
  const offered = outside && READY_OFFERS.has(selected);
  const end = outside && !offered ? null : readyHref(project.id);
  const state = flow.steps.find((step) => step.id === selected)?.state ?? "todo";
  const before = offered ? null : stepBefore(flow, selected);
  const after = offered ? null : stepAfter(flow, selected);
  const back = offered ? readyHref(project.id) : before ? flowStepHref(project.id, before) : null;
  const Panel = STEP_PANELS[selected];
  // The sample shows its beats again in a workspace that saw them: its row then offers to pass
  // it by, as for a step to do.
  const actionsState = selected === "sample" && state === "done" ? "todo" : state;

  // Gated here, not only in the layout: the layout's gate does not hold back this page's payload.
  return withConsoleAccessGate(
    <>
      {/* In the card's box but fixed to the page: a layer under the card. */}
      <div className="fixed inset-0 -z-10">
        <Backdrop level={flowLevel(flow)} step={selected} />
      </div>
      <OnboardingFlowView
        step={selected}
        place={stepPlace(flow, selected)}
        panel={
          <Panel
            project={{ id: project.id, name: project.name, slug: project.slug }}
            organization={organization}
            step={{ id: selected, state }}
            nextHref={after ? flowStepHref(project.id, after) : (end ?? dashboard)}
            consoleHref={stepHref(selected, {
              projectId: project.id,
              organizationSlug: organization.slug,
            })}
            ratelUrl={BASE_URL}
            ingestUrl={apiUrl("/traces")}
          />
        }
        actions={
          <StepActions
            projectId={project.id}
            step={selected}
            state={actionsState}
            // The traces step is not skipped from here: its own action goes on while the trace
            // is awaited, and the pill below follows it.
            skippable={skippable(selected) && selected !== "traces"}
            prevHref={back}
            nextHref={after ? flowStepHref(project.id, after) : end}
            dashboardHref={dashboard}
          />
        }
      />
      <StepSeen projectId={project.id} step={selected} state={state} />
      <BackgroundPill
        current={selected}
        trace={traceWatch(whole, selected, project.id)}
        work={flow.steps.flatMap((step) => {
          const label = RUNNING_LABEL[step.id];
          return step.state === "running" && label
            ? [{ step: step.id, label, href: flowStepHref(project.id, step.id) }]
            : [];
        })}
      />
    </>,
  );
}

/** The first trace as the pill follows it: awaited from another step, or in. */
function traceWatch(
  flow: OnboardingFlow,
  /** Null on the closing screen, which is no step. */
  shown: OnboardingStepId | null,
  projectId: string,
): TraceWatch | null {
  const href = flowStepHref(projectId, "traces");
  if (shown === null) return null;
  if (awaitsFirstTrace(flow, shown)) return { projectId, state: "awaited", href };
  const arrived = flow.steps.some((step) => step.id === "traces" && step.state === "done");
  return arrived ? { projectId, state: "in", href } : null;
}
