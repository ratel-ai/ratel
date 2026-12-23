"use client";

import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { ToolPin } from "@ratel/design-system/entity";
import { LinkPending } from "@ratel/design-system/link-pending";
import { usePeek } from "@ratel/design-system/panel";
import { DIMMING_REGION } from "@ratel/design-system/pending-reach";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { Suspense, use } from "react";
import {
  money,
  NO_CAUSE_LABEL,
  percent,
  plural,
  STATUS_COLOR,
  tokensLabel,
} from "@/components/console/sentiment/copy";
import { SeeMoreList } from "@/components/console/turn-panel/SeeMoreList";
import type { useTurnPanel } from "@/components/console/turn-panel/useTurnPanel";
import { formatCount } from "@/lib/readings/trace-signals/claims";
import { formatRelativeTime, formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { RootCauseIssues } from "@/lib/views/health/task-issues/root-cause-issues";
import { CAUSE_LABEL, CAUSE_MEANING } from "@/lib/views/traces/sentiment/page-kinds";
import {
  type ReasonGroupView,
  type ReasonRowView,
  rootCauseKey,
  type TaskExampleView,
} from "@/lib/views/traces/sentiment/page-links";
import type { UnmetSearchView } from "@/lib/views/traces/sentiment/unmet-search";

const LINK =
  "rounded-sm text-ui font-medium text-fg-muted outline-none hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus";

/**
 * One root cause, opened from its row in Root causes by reason: what it is
 * (the cause, its meaning, the reason, how often it happened and the tool),
 * and its tasks, newest first, five at a time: each one's first request,
 * time, turns, cost and cause, and every one of its turns, the failing one
 * marked. A turn opens in this same panel.
 */
export function RootCauseDetail({
  group,
  row,
  now,
  issues = null,
  onOpenTurn,
}: {
  group: ReasonGroupView;
  row: ReasonRowView;
  now: string;
  /** The issues each root cause opens, read on their own; absent, none shows. */
  issues?: Promise<RootCauseIssues | null> | null;
  onOpenTurn: ReturnType<typeof useTurnPanel>["onOpen"];
}) {
  const share = group.tasks === 0 ? 0 : row.tasks / group.tasks;
  return (
    <div className={cn("flex flex-col gap-6", DIMMING_REGION)} data-root-cause-panel={row.key}>
      {/* What it is. */}
      <section className="flex flex-col gap-3" aria-label="What it is">
        <p className="text-sm text-fg">
          {row.cause
            ? CAUSE_MEANING[row.cause]
            : "No call failed and no model named what went wrong in these tasks: the reason is all there is."}
        </p>
        <dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 text-ui">
          <dt className="text-fg-subtle">Reason</dt>
          <dd className="flex items-center gap-2 text-fg">
            <span
              aria-hidden
              className={cn("size-2 rounded-[2px]", STATUS_COLOR[group.result].bg)}
            />
            {group.label}
          </dd>
          <dt className="text-fg-subtle">How often</dt>
          <dd
            className="flex flex-wrap items-baseline gap-x-2 text-fg"
            data-root-cause-frequency=""
          >
            <span className="tabular-nums">{plural(row.tasks, "time")}</span>
            <span className="text-fg-subtle tabular-nums">{`${percent(share)} of the tasks with this reason`}</span>
          </dd>
          <dt className="text-fg-subtle">Tool</dt>
          <dd className="flex min-w-0 flex-wrap items-center gap-3">
            {row.toolName && row.toolHref ? (
              <>
                <span className="flex max-w-[14rem] min-w-0">
                  <ToolPin name={row.toolName} kind={row.toolKind} href={row.toolHref} />
                </span>
                {row.catalogHref ? (
                  <Link href={row.catalogHref} className={LINK}>
                    Open in Catalog
                  </Link>
                ) : null}
              </>
            ) : (
              <span className="text-fg-subtle">None</span>
            )}
          </dd>
          {issues ? (
            <Suspense fallback={null}>
              <IssuesOfCause issues={issues} causeKey={rootCauseKey(group, row)} />
            </Suspense>
          ) : null}
        </dl>
      </section>

      {/* Its tasks: each one's request, time, turns, cost and cause, and every turn, the failing one marked. */}
      <section className="flex flex-col gap-3" aria-label="Tasks">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="text-sm font-semibold text-fg">Tasks</h3>
          <span className="text-xs text-fg-subtle">
            {row.tasks > row.examples.length
              ? `The newest ${formatCount(row.examples.length)} of ${plural(row.tasks, "task")}`
              : plural(row.examples.length, "task")}
          </span>
        </div>
        <SeeMoreList
          key={rootCauseKey(group, row)}
          items={row.examples}
          itemKey={(example) => example.taskId}
          step={TASKS_STEP}
          data-root-cause-where=""
        >
          {(example) => <TaskItem example={example} now={now} onOpenTurn={onOpenTurn} />}
        </SeeMoreList>
        {row.causeHref ? (
          <Link href={row.causeHref} scroll={false} className={cn(LINK, "self-start")}>
            Show only this cause
            <LinkPending reach="region" />
          </Link>
        ) : null}
      </section>
    </div>
  );
}

/** The issues behind the cause, each opening its panel on the page; nothing where none is listed. */
function IssuesOfCause({
  issues,
  causeKey,
}: {
  issues: Promise<RootCauseIssues | null>;
  causeKey: string;
}) {
  const own = use(issues)?.[causeKey] ?? [];
  const peek = usePeek();
  if (own.length === 0) return null;
  return (
    <>
      <dt className="text-fg-subtle">{own.length === 1 ? "Issue" : "Issues"}</dt>
      <dd className="flex min-w-0 flex-col gap-1" data-root-cause-issues="">
        {own.map((issue) => (
          <span key={issue.id} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <Link
              href={issue.href}
              scroll={false}
              prefetch={false}
              className={cn(LINK, "text-fg")}
              data-root-cause-issue={issue.id}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                // The issue is on this page: its panel takes the place of this one, with no reload.
                event.preventDefault();
                peek.open(issue.id);
              }}
            >
              {issue.title}
            </Link>
            <span className="text-xs text-fg-subtle tabular-nums">
              {plural(issue.tasks, "task")}
            </span>
          </span>
        ))}
      </dd>
    </>
  );
}

/** Tasks shown at first and added by each "See more". */
export const TASKS_STEP = 5;

/** What a task's request line says when there is no request to show. */
function noRequest(example: TaskExampleView): string {
  if (example.requestWithheld) return "Request not shown: you may not read people's text here";
  return "No request sent";
}

/** One task: its first request, when, its turns, what it spent and its cause; then every turn, the failing one marked. */
export function TaskItem({
  example,
  now,
  onOpenTurn,
}: {
  example: TaskExampleView;
  now: string;
  onOpenTurn: ReturnType<typeof useTurnPanel>["onOpen"];
}) {
  const spent =
    example.tokens === null
      ? null
      : `${tokensLabel(example.tokens)}${example.costUsd !== null ? ` · ${money(example.costUsd)}` : ""}`;
  return (
    <div
      className="flex flex-col gap-2 border-b border-line py-2.5"
      data-root-cause-task={example.taskId}
    >
      <div className="flex items-start justify-between gap-3">
        <p
          className={cn(
            "line-clamp-2 min-w-0 text-ui [overflow-wrap:anywhere]",
            example.request ? "text-fg" : "text-fg-subtle",
          )}
          data-root-cause-request=""
        >
          {example.request ? <>&ldquo;{example.request}&rdquo;</> : noRequest(example)}
        </p>
        <Link
          href={example.traceHref}
          className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "shrink-0")}
          data-root-cause-open-trace=""
          onClick={onOpenTurn({ turnId: example.turnId, eventId: null })}
        >
          {example.cause ? "Open failing turn" : "Open last turn"}
          <ArrowRight aria-hidden />
        </Link>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
        <time
          dateTime={example.startedAt}
          title={formatRelativeTime(example.startedAt, now)}
          className="tabular-nums"
        >
          {formatTimestamp(example.startedAt)}
        </time>
        <span className="tabular-nums">{plural(example.turns, "turn")}</span>
        <span className="tabular-nums" data-root-cause-spent="">
          {spent ?? "Cost not sent"}
        </span>
        <span className={example.cause ? "text-fg" : "text-fg-subtle"}>
          {example.cause ? CAUSE_LABEL[example.cause] : NO_CAUSE_LABEL}
        </span>
      </div>
      {example.turns > 1 ? (
        <ol className="flex flex-wrap gap-1.5" aria-label="Its turns" data-root-cause-turns="">
          {example.turnLinks.map((turn) => (
            <li key={turn.turnId}>
              <Link
                href={turn.href}
                onClick={onOpenTurn({ turnId: turn.turnId, eventId: null })}
                aria-current={turn.failing ? "step" : undefined}
                data-failing={turn.failing ? "" : undefined}
                title={
                  turn.failing
                    ? example.cause
                      ? `Turn ${turn.ordinal}: where ${CAUSE_LABEL[example.cause]} happened`
                      : `Turn ${turn.ordinal}: the last turn`
                    : `Turn ${turn.ordinal}`
                }
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-sm border px-1.5 text-xs tabular-nums outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus",
                  turn.failing && example.cause
                    ? "border-danger text-danger"
                    : "border-line text-fg-muted",
                )}
              >
                {turn.failing && example.cause ? (
                  <span aria-hidden className="size-1.5 rounded-full bg-danger" />
                ) : null}
                {`Turn ${turn.ordinal}`}
              </Link>
            </li>
          ))}
        </ol>
      ) : null}
      {example.search ? <UnmetSearch search={example.search} /> : null}
    </div>
  );
}

/** What happened where no tool fitted: what the agent searched for, what it was offered, what was missing. */
function UnmetSearch({ search }: { search: UnmetSearchView }) {
  return (
    <dl
      className="grid w-full grid-cols-[7rem_1fr] gap-x-3 gap-y-1 pt-1.5 pb-1 text-ui"
      data-unmet-search=""
    >
      <dt className="text-fg-subtle">Searched</dt>
      <dd className="text-fg [overflow-wrap:anywhere]">
        {search.query ? (
          <>&ldquo;{search.query}&rdquo;</>
        ) : (
          <span className="text-fg-subtle">Search text not sent</span>
        )}
      </dd>
      <dt className="text-fg-subtle">Offered</dt>
      <dd className="text-fg [overflow-wrap:anywhere]">
        {search.offered.length === 0 ? (
          <span className="text-fg-subtle">Nothing</span>
        ) : (
          <>
            <span className="font-mono text-xs">{search.offered.join(", ")}</span>
            {search.more > 0 ? (
              <span className="text-fg-subtle">{` and ${formatCount(search.more)} more`}</span>
            ) : null}
          </>
        )}
      </dd>
      <dt className="text-fg-subtle">Missing</dt>
      <dd className="text-fg">{search.missing}</dd>
    </dl>
  );
}
