"use client";

import { StatusDot } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import { StatRow } from "@ratel/design-system/stat-row";
import { formatDuration, formatInteger } from "@/lib/synthesis/traces/v2/format";
import { type RunTimeline as RunTimelineModel, shareLabel } from "@/lib/views/traces/run-timeline";
import { KIND_DOT } from "./kind";

const GRID = "grid grid-cols-[minmax(10rem,30%)_minmax(0,1fr)_4.5rem] items-center gap-x-3";

const OUTCOME_HINT: Readonly<Record<NonNullable<RunTimelineModel["outcomeSource"]>, string>> = {
  status: "The run's root span reported an error",
  outcome: "As the run's ratel.run.outcome says",
};

/**
 * An agent host's or a tool server's run (RTL-410): who called, how the run
 * ended, its release, and each call to your tools on the run's time axis. It
 * stands where a chat's Conversation tab would: the person's words went to the
 * calling agent, never here. Picking a call selects its span.
 */
export function RunTimeline({
  timeline,
  onSelect,
  selectedSpanId,
  compact = false,
  summary = true,
}: {
  timeline: RunTimelineModel;
  onSelect?: (spanId: string) => void;
  selectedSpanId?: string | null;
  /** Only the summary and the calls, for a narrow preview (the onboarding's traces step). */
  compact?: boolean;
  /** False leaves the summary sentence out: the calls alone, where the bars say it. */
  summary?: boolean;
}) {
  const failed = timeline.outcome === "failed";
  return (
    <div className="flex max-w-5xl flex-col gap-5" data-run-timeline>
      {compact ? null : (
        <StatRow
          stats={[
            {
              label: "Caller",
              value: timeline.caller ?? "Not named",
              hint: timeline.caller
                ? undefined
                : "Send gen_ai.agent.name to name the calling agent",
            },
            {
              label: "Outcome",
              value: (
                <StatusDot
                  tone={failed ? "danger" : "success"}
                  label={failed ? "Failed" : "Ended"}
                />
              ),
              hint: timeline.outcomeSource
                ? OUTCOME_HINT[timeline.outcomeSource]
                : "No failure reported by the run",
            },
            ...(timeline.version ? [{ label: "Release", value: timeline.version }] : []),
            {
              label: "Calls to your tools",
              value: formatInteger(timeline.calls.length),
              hint:
                timeline.failedCalls > 0
                  ? `${formatInteger(timeline.failedCalls)} failed`
                  : undefined,
            },
            ...(timeline.toolShare !== null
              ? [
                  {
                    label: "Time in your tools",
                    value: shareLabel(timeline.toolShare),
                    hint: `${formatDuration(timeline.toolMs)} of ${formatDuration(timeline.runMs)}`,
                  },
                ]
              : []),
          ]}
        />
      )}
      {summary ? (
        <p className="text-ui text-fg-muted" data-run-timeline-summary>
          {timeline.summary}
        </p>
      ) : null}
      {timeline.calls.length > 0 ? (
        <div className="rounded-lg border border-line bg-raised">
          <div
            aria-hidden
            className={cn(GRID, "border-b border-line px-3 py-2 text-xs text-fg-subtle")}
          >
            <span>Tool</span>
            <span>When in the run</span>
            <span className="text-right">Duration</span>
          </div>
          <ol aria-label="Calls to your tools">
            {timeline.calls.map((call) => {
              const selected = call.spanId === selectedSpanId;
              return (
                <li key={call.spanId}>
                  <button
                    type="button"
                    onClick={() => onSelect?.(call.spanId)}
                    data-run-call={call.tool}
                    data-failed={call.failed || undefined}
                    className={cn(
                      GRID,
                      "w-full px-3 py-1.5 text-left text-ui hover:bg-hover",
                      selected && "bg-selected",
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        aria-hidden
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          call.failed ? "bg-danger" : KIND_DOT.tool,
                        )}
                      />
                      <span className="min-w-0 truncate text-fg">{call.tool}</span>
                      {call.failed ? (
                        <span className="shrink-0 text-xs text-danger">{call.errorType}</span>
                      ) : null}
                    </span>
                    <span className="relative h-4">
                      <span aria-hidden className="absolute inset-x-0 top-1/2 h-px bg-line" />
                      <span
                        aria-hidden
                        className={cn(
                          "absolute top-1/2 h-2 -translate-y-1/2 rounded-[2px]",
                          call.failed ? "bg-danger" : KIND_DOT.tool,
                        )}
                        style={{
                          left: `${call.offsetRatio * 100}%`,
                          width: `max(3px, ${call.durationRatio * 100}%)`,
                        }}
                        title={`${formatDuration(call.offsetMs)} in`}
                      />
                    </span>
                    <span
                      className={cn(
                        "text-right text-xs tabular-nums",
                        call.failed ? "text-fg" : "text-fg-muted",
                      )}
                    >
                      {formatDuration(call.durationMs)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}
    </div>
  );
}
