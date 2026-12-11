import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { LinkPending } from "@ratel/design-system/link-pending";
import { SELECTION_SCOPE } from "@ratel/design-system/link-selection";
import { DIM_FOR_REGION, PENDING_REGION } from "@ratel/design-system/pending-reach";
import { EmptyState } from "@ratel/design-system/states";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { TraceView } from "@/components/console/traces/TraceView";
import { sessionTraceHref } from "@/lib/views/session-chat/peek";
import type { TraceViewProps } from "@/lib/views/traces/trace-view-types";

export interface TraceViewTurn {
  turnIndex: number;
  /** The person's message, when text is captured. */
  ask: string | null;
  /** The turn's runs, earliest first. */
  traceIds: readonly string[];
}

export interface SessionTraceViewProps {
  projectId: string;
  sessionId: string;
  turns: readonly TraceViewTurn[];
  /** The chosen turn; null when the session has none. */
  turnIndex: number | null;
  /** The shown run of the chosen turn. */
  traceId: string | null;
  /** The shown run's full trace; null when the turn has no run, or its spans are gone. */
  trace: TraceViewProps | null;
}

/**
 * RC-413: a session's unit is the turn, so the runs inside one turn read as its
 * traces; the conversation is the one replay (RC-524).
 */
const PART = { one: "Trace", lower: "trace", many: "traces", views: "conversation view" } as const;

/**
 * The session replay's Trace view (`?view=trace&turn=<n>`, RC-314): the full
 * trace people know from Traces, for one turn at a time. A turn picker on
 * top; a turn with several runs lists them; a turn without one says so.
 */
/** A picker's chip takes the current look while its trace loads; the current one lets go of it. */
const PICKED =
  "has-[[data-link-pending]]:border-line-active has-[[data-link-pending]]:bg-raised has-[[data-link-pending]]:text-fg";
const RELEASED =
  "group-has-[[data-link-pending]]/selection:not-has-[[data-link-pending]]:border-line group-has-[[data-link-pending]]/selection:not-has-[[data-link-pending]]:bg-transparent group-has-[[data-link-pending]]/selection:not-has-[[data-link-pending]]:text-fg-muted";

export function SessionTraceView({
  projectId,
  sessionId,
  turns,
  turnIndex,
  traceId,
  trace,
}: SessionTraceViewProps) {
  const turn = turns.find((candidate) => candidate.turnIndex === turnIndex) ?? null;
  return (
    <div className={cn("flex flex-col gap-6", PENDING_REGION)}>
      <nav
        aria-label="Turns"
        className={cn("flex flex-wrap items-center gap-1.5", SELECTION_SCOPE)}
        data-turn-picker
      >
        <span className="mr-1 text-ui text-fg-muted">Turn</span>
        {turns.map((candidate) => (
          <Link
            key={candidate.turnIndex}
            href={sessionTraceHref(projectId, sessionId, candidate.turnIndex)}
            aria-current={candidate.turnIndex === turnIndex ? "page" : undefined}
            title={candidate.ask ?? undefined}
            data-turn={candidate.turnIndex}
            className={cn(
              "min-w-8 rounded-md border px-2 py-0.5 text-center text-ui tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-focus",
              candidate.turnIndex === turnIndex
                ? "border-line-active bg-raised font-medium text-fg"
                : "border-line text-fg-muted hover:bg-hover",
              candidate.traceIds.length === 0 && "border-dashed",
              PICKED,
              candidate.turnIndex === turnIndex && RELEASED,
            )}
          >
            {candidate.turnIndex}
            <LinkPending reach="region" />
          </Link>
        ))}
        {traceId ? (
          // RC-472: the session links each turn to its own trace page, which links back here.
          <Link
            href={`/project/${encodeURIComponent(projectId)}/traces/${encodeURIComponent(traceId)}`}
            className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "ml-auto")}
            data-open-turn={turnIndex ?? undefined}
          >
            Open turn {turnIndex}
            <ArrowUpRight aria-hidden />
          </Link>
        ) : null}
      </nav>
      {turn && turn.traceIds.length > 1 ? (
        <nav
          aria-label={`Traces of turn ${turn.turnIndex}`}
          className={cn("flex flex-wrap items-center gap-1.5", SELECTION_SCOPE)}
          data-turn-runs
        >
          <span className="mr-1 text-ui text-fg-muted">
            {turn.traceIds.length} {PART.many} in this turn
          </span>
          {turn.traceIds.map((id, index) => (
            <Link
              key={id}
              href={sessionTraceHref(projectId, sessionId, turn.turnIndex, id)}
              aria-current={id === traceId ? "page" : undefined}
              className={cn(
                "rounded-md border px-2 py-0.5 font-mono text-ui outline-none focus-visible:ring-2 focus-visible:ring-focus",
                id === traceId
                  ? "border-line-active bg-raised text-fg"
                  : "border-line text-fg-muted hover:bg-hover",
                PICKED,
                id === traceId && RELEASED,
              )}
            >
              {PART.one} {index + 1} · {id.slice(0, 8)}
              <LinkPending reach="region" />
            </Link>
          ))}
        </nav>
      ) : null}
      {turn === null ? (
        <EmptyState title="This session has no turns" description="There is no trace to show." />
      ) : trace ? (
        <div className={DIM_FOR_REGION}>
          <TraceView {...trace} embedded />
        </div>
      ) : (
        <div data-no-trace={turn.turnIndex} className={DIM_FOR_REGION}>
          <EmptyState
            title={`Turn ${turn.turnIndex} has no trace`}
            description={
              turn.traceIds.length === 0
                ? `This turn did not come with OpenTelemetry spans, so there is no waterfall to show. The ${PART.views} still shows its steps.`
                : `This ${PART.lower}'s spans are no longer stored (raw telemetry expires after 30 days).`
            }
          />
        </div>
      )}
    </div>
  );
}
