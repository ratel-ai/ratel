import { Badge, StatusDot } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import { Callout } from "@ratel/design-system/states";
import Link from "next/link";
import type { AskCopy } from "@/lib/views/project-profile/copy";
import type { SessionRun, SessionRuns } from "@/lib/views/session-chat/runs-model";
import { clockTime } from "./format";

/**
 * A conversation of an agent host or a tool server, as its runs (RTL-410):
 * no person or reply bubbles, since the person's message went to the calling
 * agent. Each run says who called, how it ended and how long it took, and
 * draws its tool calls on its own time axis, with the share of the run spent
 * in your tools. Each run opens its trace. No em dashes.
 */

export interface SessionRunsViewProps {
  projectId: string;
  runs: SessionRuns;
  /** Where the ask lives, said once above the runs; null says nothing. */
  note: AskCopy | null;
}

function duration(ms: number): string {
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(Math.round(ms / 100) / 10).toFixed(1)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1_000);
  return seconds > 0 ? `${minutes} min ${seconds} s` : `${minutes} min`;
}

function percent(share: number): string {
  if (share <= 0) return "0%";
  if (share < 0.01) return "<1%";
  return `${Math.round(share * 100)}%`;
}

export function SessionRunsView({ projectId, runs, note }: SessionRunsViewProps) {
  const total = runs.runs.length + runs.hiddenRuns;
  return (
    <div className="flex flex-col gap-4" data-session-runs>
      {note ? <Callout title={note.title}>{note.detail}</Callout> : null}
      <p className="text-ui text-fg-muted tabular-nums">
        {total === 1 ? "1 run" : `${total} runs`}
        {runs.failedRuns > 0 ? `, ${runs.failedRuns} failed` : ", none failed"}
        {`, ${runs.totalCalls} tool ${runs.totalCalls === 1 ? "call" : "calls"}`}
      </p>
      {runs.runs.length === 0 ? (
        <p className="text-ui text-fg-subtle">No runs of this conversation were stored.</p>
      ) : (
        <ol className="flex flex-col gap-3">
          {runs.runs.map((run) => (
            <RunRow key={run.traceId} projectId={projectId} run={run} />
          ))}
        </ol>
      )}
      {runs.hiddenRuns > 0 ? (
        <p className="text-ui text-fg-subtle">
          {runs.hiddenRuns} later {runs.hiddenRuns === 1 ? "run is" : "runs are"} not shown.
        </p>
      ) : null}
    </div>
  );
}

function RunRow({ projectId, run }: { projectId: string; run: SessionRun }) {
  const href = `/project/${encodeURIComponent(projectId)}/traces/${encodeURIComponent(run.traceId)}`;
  return (
    <li
      className="flex flex-col gap-2 rounded-xl border border-line bg-raised px-4 py-3"
      data-session-run={run.failed ? "failed" : "ok"}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sm font-medium text-fg tabular-nums">Run {run.index}</span>
        <StatusDot
          tone={run.failed ? "danger" : "success"}
          label={run.failed ? (run.errorType ? `Failed · ${run.errorType}` : "Failed") : "Ok"}
        />
        {run.caller ? <Badge>{run.caller}</Badge> : null}
        {run.version ? <Badge>{run.version}</Badge> : null}
        <span className="text-ui text-fg-muted tabular-nums">
          {clockTime(run.startedAt)} · {duration(run.durationMs)}
          {run.calls.length > 0 ? ` · ${percent(run.toolShare)} in your tools` : ""}
        </span>
        <Link
          href={href}
          className="ml-auto text-ui text-fg-muted underline underline-offset-2 hover:text-fg"
        >
          Open trace
        </Link>
      </div>
      {run.calls.length > 0 ? <CallAxis run={run} /> : null}
    </li>
  );
}

/** The run's calls on its own time axis: where each started, and a list under it. */
function CallAxis({ run }: { run: SessionRun }) {
  const span = Math.max(1, run.durationMs);
  return (
    <div className="flex flex-col gap-1.5">
      <div
        className="relative h-2 w-full rounded-full bg-hover"
        role="img"
        aria-label={`${run.calls.length} tool calls over ${duration(run.durationMs)}`}
      >
        {run.calls.map((call) => (
          <span
            key={call.spanId}
            className={cn(
              "absolute top-0 h-2 min-w-1 rounded-full",
              call.failed ? "bg-danger" : "bg-info",
            )}
            style={{
              left: `${Math.min(100, (call.startOffsetMs / span) * 100)}%`,
              width: `${Math.max(0.5, Math.min(100, (call.durationMs / span) * 100))}%`,
            }}
          />
        ))}
      </div>
      <ul className="flex flex-col gap-0.5">
        {run.calls.map((call) => (
          <li
            key={call.spanId}
            className="flex items-center gap-2 text-ui tabular-nums"
            data-session-run-call={call.failed ? "failed" : "ok"}
          >
            <span className="w-24 shrink-0 whitespace-nowrap text-fg-subtle tabular-nums">
              +{duration(call.startOffsetMs)}
            </span>
            <span className={cn("truncate font-mono", call.failed ? "text-danger" : "text-fg")}>
              {call.tool}
            </span>
            <span className="text-fg-muted">{duration(call.durationMs)}</span>
            {call.failed ? <Badge tone="danger">{call.errorType ?? "failed"}</Badge> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
