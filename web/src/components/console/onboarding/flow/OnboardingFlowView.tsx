import { Skeleton } from "@ratel/design-system/states";
import type { ReactNode } from "react";
import { OnboardingCard } from "@/components/console/onboarding/OnboardingCard";
import { STEP_GUIDANCE } from "@/lib/console/onboarding/flow/guidance";
import type { WalkItem } from "@/lib/console/onboarding/flow/walk";
import { FlowProgress, type ProgressStyle } from "./FlowProgress";
import { OnboardingStepper } from "./OnboardingStepper";

export const FLOW_TITLE = "Set up your project";

/** The flow's header: drawn by the skeleton before any read, then with the project's name. */
function FlowHeader({ projectName, progress }: { projectName?: string; progress?: string }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
      <div className="min-w-0 space-y-1">
        <div className="eyebrow flex min-h-4 items-center gap-1.5">
          <span className="inline-block size-1.5 rounded-full bg-accent-mark" aria-hidden />
          {projectName ? (
            <span className="truncate">{projectName}</span>
          ) : (
            <Skeleton className="h-3 w-24" />
          )}
        </div>
        <h1 className="font-display text-2xl font-bold tracking-tight text-cream">{FLOW_TITLE}</h1>
      </div>
      {progress ? <p className="text-ui text-fg-subtle tabular-nums">{progress}</p> : null}
    </header>
  );
}

/**
 * One step of the flow beside the stepper. Below `md` the stepper folds away and the header says
 * which step this is. The naming page has no project yet: its eyebrow is the organization, and
 * its steps are not links.
 */
export function OnboardingFlowView({
  projectId,
  projectName,
  items,
  panel,
  actions,
  progressStyle,
}: {
  projectId?: string;
  projectName: string;
  items: readonly WalkItem[];
  panel: ReactNode;
  actions?: ReactNode;
  /** A compact progress above the step instead of the list beside it. */
  progressStyle?: ProgressStyle;
}) {
  const index = items.findIndex((item) => item.selected);
  const selected = items[index];
  if (progressStyle) {
    return (
      <OnboardingCard size="wide">
        <FlowHeader projectName={projectName} />
        <div className="mt-5">
          <FlowProgress style={progressStyle} projectId={projectId} items={items} />
        </div>
        <div className="mt-6 flex min-w-0 flex-col gap-6">
          {panel}
          {actions}
        </div>
      </OnboardingCard>
    );
  }
  return (
    <OnboardingCard size="flow">
      <FlowHeader
        projectName={projectName}
        progress={selected ? `Step ${index + 1} of ${items.length}` : undefined}
      />
      <div className="mt-6 grid gap-8 md:grid-cols-[13rem_minmax(0,1fr)]">
        <nav aria-label="Setup steps" className="max-md:hidden">
          <OnboardingStepper projectId={projectId} items={items} label="Setup steps" />
        </nav>
        <div className="flex min-w-0 flex-col gap-6">
          {panel}
          {actions}
        </div>
      </div>
    </OnboardingCard>
  );
}

/** The page before its reads: the real header, a stepper and a panel in outline. */
export function OnboardingFlowSkeleton() {
  return (
    <OnboardingCard size="flow">
      <FlowHeader />
      <div
        role="status"
        aria-busy="true"
        className="mt-6 grid gap-8 md:grid-cols-[13rem_minmax(0,1fr)]"
      >
        <span className="sr-only">Loading the setup steps…</span>
        <div className="flex flex-col gap-3 max-md:hidden">
          {Object.keys(STEP_GUIDANCE).map((id) => (
            <Skeleton key={id} className="h-6 w-full" />
          ))}
        </div>
        <div className="flex flex-col gap-4">
          <Skeleton className="h-7 w-2/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-44 w-full" />
        </div>
      </div>
    </OnboardingCard>
  );
}
