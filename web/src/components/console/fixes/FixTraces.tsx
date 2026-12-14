"use client";

import { Button } from "@ratel/design-system/button";
import { Skeleton } from "@ratel/design-system/states";
import { ArrowUpRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { type ExamplesCache, useExamples } from "@/components/console/health/v2/IssueExamples";
import { IssueTurn } from "@/components/console/health/v2/IssueTurn";
import { formatCount } from "@/lib/readings/trace-signals/claims";
import type { EvidenceTurn } from "@/lib/readings/trace-signals/view";
import { shortId } from "@/lib/synthesis/traces/v2/format";
import type { Fix, FixIssueRef } from "@/lib/views/fixes/types";
import type { IssueExamples as IssueExamplesModel } from "@/lib/views/health/issue-examples";

/**
 * The traces behind a fix, in its Panel (`sessionIssues`), so nobody has to go back to Agent health
 * to see them: an Agent health issue's example turns, read when the Panel opens (a turn can hold
 * what a user typed, so never with the page), and a session issue's sessions, each opening with
 * the issue's calls marked.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** As many issues as one examples request reads. */
const MAX_ISSUES = 30;
const PAGE = 5;

const LINK =
  "inline-flex min-w-0 items-center gap-1 rounded-md text-ui text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus";

/** The Agent health issues of a fix whose turns can be read: its own, not a session issue's. */
export function healthIssueIds(issues: readonly FixIssueRef[]): string[] {
  return issues
    .filter((issue) => !issue.problemId && UUID.test(issue.id))
    .map((issue) => issue.id)
    .slice(0, MAX_ISSUES);
}

/** The session issues of a fix that name sessions to open. */
export function sessionIssueTraces(issues: readonly FixIssueRef[]): FixIssueRef[] {
  return issues.filter((issue) => (issue.sessions?.length ?? 0) > 0);
}

export function FixTraces({ projectId, fix }: { projectId: string; fix: Fix }) {
  const ids = healthIssueIds(fix.issues);
  const sessions = sessionIssueTraces(fix.issues);
  const [cache] = useState<ExamplesCache>(() => new Map());
  if (ids.length === 0 && sessions.length === 0) return null;
  return (
    <section aria-label="Traces" className="flex flex-col gap-2" data-fix-traces="">
      <h3 className="text-xs font-medium text-fg-subtle">Traces</h3>
      {ids.length > 0 ? <HealthTurns projectId={projectId} ids={ids} cache={cache} /> : null}
      {sessions.length > 0 ? (
        <SessionLinks issues={sessions} named={fix.issues.length > 1} />
      ) : null}
    </section>
  );
}

type Told = IssueExamplesModel & Required<Pick<IssueExamplesModel, "kind" | "subject">>;

interface Item {
  issue: Told;
  turn: EvidenceTurn;
}

function HealthTurns({
  projectId,
  ids,
  cache,
}: {
  projectId: string;
  ids: readonly string[];
  cache: ExamplesCache;
}) {
  const [state, retry] = useExamples(projectId, ids, true, cache);
  const [shown, setShown] = useState(PAGE);
  if (state.status === "loading")
    return (
      <div aria-busy="true" className="flex flex-col gap-3 py-1" data-fix-traces-turns="loading">
        <span className="sr-only" role="status">
          Loading traces…
        </span>
        {[0, 1, 2].map((index) => (
          <div key={index} aria-hidden className="flex flex-col gap-1.5">
            <Skeleton className="h-3.5 w-4/5" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        ))}
      </div>
    );
  if (state.status === "error")
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-ui text-fg-muted">
        <span>{state.message}</span>
        <Button size="sm" variant="ghost" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  if (state.locked)
    return (
      <p className="text-ui text-fg-muted" data-fix-traces-turns="locked">
        Example turns are outside this project&apos;s limits.
      </p>
    );
  const told = state.examples.filter(
    (issue): issue is Told => issue.kind !== undefined && issue.subject !== undefined,
  );
  const items: Item[] = told
    .flatMap((issue) => issue.turns.map((turn) => ({ issue, turn })))
    .sort((a, b) => b.turn.startedAt.localeCompare(a.turn.startedAt));
  if (items.length === 0)
    return (
      <p className="text-ui text-fg-muted" data-fix-traces-turns="none">
        No example turns were kept for these issues.
      </p>
    );
  const total = Math.max(
    items.length,
    told.reduce((sum, issue) => sum + issue.total, 0),
  );
  const several = told.length > 1;
  return (
    <div className="flex flex-col gap-1" data-fix-traces-turns={items.length}>
      <p className="text-xs text-fg-subtle tabular-nums">
        {formatCount(items.length)} of {formatCount(total)} {total === 1 ? "turn" : "turns"}, newest
        first
      </p>
      <ul className="flex flex-col">
        {items.slice(0, shown).map(({ issue, turn }) => (
          <IssueTurn
            key={`${issue.id}:${turn.turnId}`}
            projectId={projectId}
            turn={turn}
            kind={issue.kind}
            subject={issue.subject}
            toolLabel={several ? issue.subject.names.join(" + ") : null}
          />
        ))}
      </ul>
      {items.length > shown ? (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          onClick={() => setShown(items.length)}
        >
          Show all {formatCount(items.length)} turns
        </Button>
      ) : null}
    </div>
  );
}

/** A session issue's sessions, each opening with its calls marked; under its title when the fix resolves several. */
function SessionLinks({ issues, named }: { issues: readonly FixIssueRef[]; named: boolean }) {
  return (
    <div className="flex flex-col gap-2" data-fix-traces-sessions="">
      {issues.map((issue) => (
        <div key={issue.id} className="flex flex-col gap-1">
          {named ? <p className="text-xs text-fg-subtle">{issue.title}</p> : null}
          <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
            {(issue.sessions ?? []).map((session) => (
              <li key={session.id} className="px-3 py-1.5">
                <Link
                  href={session.href}
                  prefetch={false}
                  className={LINK}
                  data-fix-trace-session={session.id}
                >
                  <span className="truncate font-mono text-xs">
                    Session {shortId(session.id, 18, 6)}
                  </span>
                  <ArrowUpRight aria-hidden className="size-3 shrink-0" />
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
