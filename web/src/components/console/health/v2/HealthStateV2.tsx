import { buttonVariants } from "@ratel/design-system/button-variants";
import { DotEmblem, DotLoader, DotMeter } from "@ratel/design-system/dot-matrix";
import { LinkPending } from "@ratel/design-system/link-pending";
import { Callout, EmptyState } from "@ratel/design-system/states";
import { CalendarRange, Wrench } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { RefreshWhileBuilding } from "@/components/console/health/RefreshWhileBuilding";
import { OpenImportButtonV2 } from "@/components/console/health/v2/OpenImportButtonV2";
import { ApiKeyCta, FirstTraceLink } from "@/components/console/settings/ApiKeyCta";
import { agentHealthHref, type WindowDays } from "@/lib/readings/trace-signals/view";
import type {
  BuildingPhase,
  HealthPageState,
  WindowSuggestion,
} from "@/lib/views/health/page-state";
import {
  healthStateCopy,
  type StateCopy,
  windowActionLabel,
} from "@/lib/views/health/page-state-copy";

/** The states this block draws: everything but the reading itself and the tool-spans notice. */
export type HealthStateV2State = Exclude<
  HealthPageState,
  { kind: "ready" } | { kind: "tool_spans" }
>;

export interface HealthStateV2Props {
  projectId: string;
  state: HealthStateV2State;
  windowDays: WindowDays;
  /** The importer is on the page, so "Import past runs" can open it. */
  canImport: boolean;
  /** Where a plan that includes a longer window can be picked; null hides the link. */
  billingHref: string | null;
  /** The edition's names for import sources, by id. */
  sourceLabel?: Readonly<Record<string, string>>;
  /** The project has a usable API key (`hasUsableApiKey`): not asked for another. */
  hasApiKey?: boolean;
  /** A run span makes a run on its own: the words ask for one or for tool calls. */
  runSpans?: boolean;
  now?: Date;
}

/**
 * The Agent health page before (or instead of) a reading, built from the design system: one
 * block in the place the reading would take, saying what is true for the selected window and
 * the one thing to do about it (DESIGN.md, Empty states). The words come from `healthStateCopy`.
 *
 * Owned (ADR-0004): the importer is the edition's, and without it the one action besides a
 * wider window is the API key; the edition's source names reach the copy.
 */
export function HealthStateV2({
  projectId,
  state,
  windowDays,
  canImport,
  billingHref,
  sourceLabel,
  hasApiKey = false,
  runSpans = false,
  now = new Date(),
}: HealthStateV2Props) {
  // With billing off no plan can be picked, so none is named.
  const copy = healthStateCopy(state, {
    windowDays,
    now,
    canImport,
    plans: billingHref !== null,
    sourceLabel,
    runSpans,
  });
  return (
    <section
      id="health-state"
      aria-label={copy.title}
      data-health-state={state.kind}
      className={
        state.kind === "unavailable" ? undefined : "rounded-lg border border-line bg-raised"
      }
    >
      <StateBody
        projectId={projectId}
        state={state}
        copy={copy}
        canImport={canImport}
        billingHref={billingHref}
        hasApiKey={hasApiKey}
      />
    </section>
  );
}

function StateBody({
  projectId,
  state,
  copy,
  canImport,
  billingHref,
  hasApiKey,
}: {
  projectId: string;
  state: HealthStateV2State;
  copy: StateCopy;
  canImport: boolean;
  billingHref: string | null;
  hasApiKey: boolean;
}) {
  const importRuns = canImport ? <OpenImportButtonV2 variant="primary" /> : null;
  // The importer leads when there is one; else creating the key, or, with one, the first trace.
  const lead =
    importRuns ??
    (hasApiKey ? (
      <FirstTraceLink icon className={buttonVariants({ variant: "primary" })} />
    ) : (
      <ApiKeyCta
        projectId={projectId}
        hasApiKey={false}
        icon
        className={buttonVariants({ variant: "primary" })}
      />
    ));
  const keyLink =
    importRuns || hasApiKey ? (
      <ApiKeyCta
        projectId={projectId}
        hasApiKey={hasApiKey}
        icon
        className={buttonVariants({ variant: "secondary" })}
      />
    ) : undefined;
  switch (state.kind) {
    case "nothing_yet":
      return (
        <EmptyState
          emblem
          title={copy.title}
          description={copy.body}
          action={lead}
          secondary={keyLink}
        />
      );
    case "building":
      return <Building phase={state.phase} copy={copy} />;
    case "imported_no_tools":
      return (
        <EmptyState
          icon={Wrench}
          title={copy.title}
          description={copy.body}
          action={lead}
          secondary={keyLink}
        />
      );
    case "unavailable":
      // A failed section is one callout in its place (DESIGN.md, Errors), not a card in a card.
      return (
        <Callout tone="danger" title={copy.title}>
          {copy.body}
        </Callout>
      );
    case "too_few":
      return (
        <div
          className="flex flex-col items-center px-6 py-12 text-center"
          data-health-turns={state.turns}
        >
          <DotMeter
            value={state.turns / Math.max(1, state.floor)}
            label={`${state.turns} of ${state.floor} turns`}
            className="mb-4"
          />
          <p className="text-sm font-semibold tabular-nums text-fg">{copy.title}</p>
          <p className="mt-1 max-w-sm text-sm text-fg-muted">{copy.body}</p>
          <Actions>
            <WindowAction
              projectId={projectId}
              suggestion={state.wider}
              billingHref={billingHref}
            />
            {canImport && (
              <OpenImportButtonV2
                variant={state.wider && !state.wider.plan ? "secondary" : "primary"}
              />
            )}
          </Actions>
        </div>
      );
    case "outside_window":
      return (
        <EmptyState
          icon={CalendarRange}
          title={copy.title}
          description={copy.body}
          action={
            state.suggestion ? (
              <WindowAction
                projectId={projectId}
                suggestion={state.suggestion}
                billingHref={billingHref}
              />
            ) : (
              lead
            )
          }
          secondary={state.suggestion ? undefined : keyLink}
        />
      );
  }
}

/**
 * Work in progress: the dot loader (a stalled reading, which waits on a retry, rests instead). A
 * reading being computed is watched for, so the page turns into it.
 */
function Building({ phase, copy }: { phase: BuildingPhase; copy: StateCopy }) {
  return (
    <div className="flex flex-col items-center px-6 py-12 text-center" data-health-building={phase}>
      {phase === "held" || phase === "stalled" ? (
        <DotEmblem className="mb-4" />
      ) : (
        <DotLoader className="mb-4" />
      )}
      <p className="text-sm font-semibold text-fg">{copy.title}</p>
      <p className="mt-1 max-w-sm text-sm text-fg-muted">{copy.body}</p>
      {phase === "computing" && <RefreshWhileBuilding />}
    </div>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return (
    <div className="mt-4 flex flex-wrap items-center justify-center gap-3 empty:hidden">
      {children}
    </div>
  );
}

/** "Show 30 days" for a window the plan includes; "See plans" for one it does not (the body names the plan). */
function WindowAction({
  projectId,
  suggestion,
  billingHref,
}: {
  projectId: string;
  suggestion: WindowSuggestion | null;
  billingHref: string | null;
}) {
  if (!suggestion) return null;
  if (!suggestion.plan) {
    return (
      <Link
        href={agentHealthHref(projectId, suggestion.days)}
        scroll={false}
        data-health-window-switch={suggestion.days}
        className={buttonVariants({ variant: "primary" })}
      >
        {windowActionLabel(suggestion.days)}
        <LinkPending reach="body" />
      </Link>
    );
  }
  if (!billingHref) return null;
  return (
    <Link
      href={billingHref}
      data-health-see-plans="true"
      className={buttonVariants({ variant: "secondary" })}
    >
      See plans
    </Link>
  );
}
