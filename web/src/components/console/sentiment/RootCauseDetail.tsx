"use client";

import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { ToolPin } from "@ratel/design-system/entity";
import { LinkPending } from "@ratel/design-system/link-pending";
import { DIMMING_REGION } from "@ratel/design-system/pending-reach";
import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { percent, plural, STATUS_COLOR } from "@/components/console/sentiment/copy";
import type { useTurnPanel } from "@/components/console/turn-panel/useTurnPanel";
import { formatCount } from "@/lib/readings/trace-signals/claims";
import { formatRelativeTime, formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import { CAUSE_MEANING } from "@/lib/views/traces/sentiment/page-kinds";
import type { ReasonGroupView, ReasonRowView } from "@/lib/views/traces/sentiment/page-links";
import type { UnmetSearchView } from "@/lib/views/traces/sentiment/unmet-search";

const LINK =
  "rounded-sm text-ui font-medium text-fg-muted outline-none hover:text-fg hover:underline focus-visible:ring-2 focus-visible:ring-focus";

export const rootCauseKey = (group: ReasonGroupView, row: ReasonRowView) =>
  `${group.key}:${row.key}`;

/**
 * One root cause, opened from its row in Root causes by reason: what it is
 * (the cause, its meaning, the reason, how often it happened and the tool),
 * and where it happened (its newest tasks, each a date and its turn, which
 * opens in this same panel).
 */
export function RootCauseDetail({
  group,
  row,
  now,
  onOpenTurn,
}: {
  group: ReasonGroupView;
  row: ReasonRowView;
  now: string;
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
        </dl>
      </section>

      {/* Where it happened: one row per task, its date and the way to the turn in Traces. */}
      <section className="flex flex-col gap-3" aria-label="Where it happened">
        <div className="flex items-baseline justify-between gap-3">
          <h3 className="text-sm font-semibold text-fg">Where it happened</h3>
          <span className="text-xs text-fg-subtle">
            {row.tasks > row.examples.length
              ? `The newest ${formatCount(row.examples.length)} of ${plural(row.tasks, "task")}`
              : plural(row.examples.length, "task")}
          </span>
        </div>
        <ul className="flex flex-col border-t border-line" data-root-cause-where="">
          {row.examples.map((example) => (
            <li
              key={example.taskId}
              className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 border-b border-line py-1.5"
            >
              <time
                dateTime={example.endedAt}
                title={formatRelativeTime(example.endedAt, now)}
                className="text-ui text-fg tabular-nums"
              >
                {formatTimestamp(example.endedAt)}
              </time>
              <Link
                href={example.traceHref}
                className={buttonVariants({ variant: "secondary", size: "sm" })}
                data-root-cause-open-trace=""
                onClick={onOpenTurn({ turnId: example.turnId, eventId: null })}
              >
                Open in Traces
                <ArrowRight aria-hidden />
              </Link>
              {example.search ? <UnmetSearch search={example.search} /> : null}
            </li>
          ))}
        </ul>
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
