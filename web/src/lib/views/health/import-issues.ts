import type { ImportSummary } from "@/lib/contracts/imported-runs";

/**
 * A history import that failed or stopped, as an Agent health issue (RP-1802). Until now only
 * our team heard of it (the edition's alert); the customer read a reading without those days.
 *
 * Per source, the latest import that settled (completed, failed or held for our team, status
 * `received`) decides: failed or held makes one issue with the days it was to read; completed
 * makes none, so a later import that succeeds clears it. One still running clears nothing yet.
 */

const DAY_MS = 86_400_000;

export interface ImportIssue {
  /** The import's id: one issue per import. */
  importId: string;
  source: string;
  status: "failed" | "received";
  /** The days the import was to read: its window, up to when it started. */
  window: { since: string; until: string };
  /** The edition's failure code (`interrupted`, `auth`); null when it gave none. */
  failure: string | null;
  claim: string;
  fix: string;
}

type Settled = ImportSummary & { status: "completed" | "failed" | "received" };

/** The open import issues of a project's imports, newest first; none when they could not be read. */
export function importIssues(
  imports: readonly ImportSummary[] | null,
  sourceLabels: Readonly<Record<string, string>> = {},
): ImportIssue[] {
  const latest = new Map<string, Settled>();
  for (const item of imports ?? []) {
    if (!isSettled(item)) continue;
    const seen = latest.get(item.source);
    if (!seen || startedMs(item) > startedMs(seen)) latest.set(item.source, item);
  }
  return [...latest.values()]
    .filter(
      (item): item is Settled & { status: "failed" | "received" } => item.status !== "completed",
    )
    .sort((a, b) => startedMs(b) - startedMs(a))
    .map((item) => issueOf(item, sourceLabels[item.source] ?? labelOf(item.source)));
}

function issueOf(
  item: ImportSummary & { status: "failed" | "received" },
  label: string,
): ImportIssue {
  const until = new Date(startedMs(item));
  const since = new Date(until.getTime() - item.windowDays * DAY_MS);
  const days = dayRange(since, until);
  const failed = item.status === "failed";
  return {
    importId: item.id,
    source: item.source,
    status: item.status,
    window: { since: since.toISOString(), until: until.toISOString() },
    failure: item.failure,
    claim: failed
      ? `The ${label} import of ${days} failed. Agent health is missing the runs of those days.`
      : `The ${label} import of ${days} stopped before it finished. Agent health is missing some runs of those days.`,
    fix: failed
      ? "Run the import again from Agent health. The issue goes away when an import succeeds."
      : "Nothing to do: the runs read so far are saved, and our team finishes the import. The issue goes away when it is complete.",
  };
}

function isSettled(item: ImportSummary): item is Settled {
  return item.status === "completed" || item.status === "failed" || item.status === "received";
}

function startedMs(item: Pick<ImportSummary, "startedAt">): number {
  const ms = Date.parse(item.startedAt);
  return Number.isFinite(ms) ? ms : 0;
}

/** "Oct 21 to Nov 20, 2026", in UTC as the import's window is. */
function dayRange(since: Date, until: Date): string {
  const day = (date: Date, year: boolean) =>
    date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      ...(year ? { year: "numeric" } : {}),
      timeZone: "UTC",
    });
  const sameYear = since.getUTCFullYear() === until.getUTCFullYear();
  return `${day(since, !sameYear)} to ${day(until, true)}`;
}

/** A source without an edition's name: its id, capitalized. */
function labelOf(source: string): string {
  return source.charAt(0).toUpperCase() + source.slice(1);
}
