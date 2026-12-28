import { Badge } from "@ratel/design-system/badge";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { DIM_FOR_REGION, PENDING_REGION } from "@ratel/design-system/pending-reach";
import { Section } from "@ratel/design-system/section";
import { Callout, EmptyState } from "@ratel/design-system/states";
import { MessageSquareWarning } from "lucide-react";
import Link from "next/link";
import { FeedbackTargets } from "@/components/console/agent-feedback/FeedbackTargets";
import { plural } from "@/components/console/sentiment/copy";
import {
  evidenceTraceHref,
  type WindowDays,
  windowPhrase,
} from "@/lib/readings/trace-signals/view";
import { formatRelativeTime, formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import type { FeedbackItem, FeedbackPage } from "@/lib/views/agent-feedback/model";
import { agentFeedbackHref } from "@/lib/views/agent-feedback/paths";
import { catalogToolHref } from "@/lib/views/fixes/href";
import { sessionReplayHref } from "@/lib/views/session-replay/view";

export const AGENT_FEEDBACK_DESCRIPTION =
  "What your agents report about their own tools: errors, confusing results and missing features.";

export type AgentFeedbackModel = {
  projectId: string;
  windowDays: WindowDays;
  /** The target the page is narrowed to. */
  target?: string;
  /** Null: the read failed. */
  page: FeedbackPage | null;
  capped: boolean;
};

/** Insights › Agent feedback: the reports by tool, a tool narrowing the list, then each report. */
export function AgentFeedbackView({ model, now }: { model: AgentFeedbackModel; now: string }) {
  const { projectId, windowDays, target, page, capped } = model;
  if (!page)
    return (
      <Callout tone="danger" title="Couldn't load agent feedback">
        Try again in a moment.
      </Callout>
    );
  if (page.targets.length === 0)
    return (
      <EmptyState
        icon={MessageSquareWarning}
        title={`No agent feedback ${windowPhrase(windowDays)}`}
        description="Some MCP servers give agents a give_feedback tool. When your agent calls it to report a problem with a tool, the report shows here."
      />
    );
  const shown = page.targets.find(
    (row) => target !== undefined && (row.target?.toolId === target || row.target?.name === target),
  );
  return (
    <div className={`flex flex-col gap-8 ${PENDING_REGION}`}>
      <Section
        title="Tools"
        description="The tools the reports are about. Pick one to see only its reports."
      >
        <FeedbackTargets
          now={now}
          rows={page.targets.map((row) => {
            const id = row.target ? (row.target.toolId ?? row.target.name) : null;
            const active = id !== null && id === target;
            return {
              ...row,
              active,
              href: id
                ? agentFeedbackHref(projectId, {
                    days: windowDays,
                    target: active ? undefined : id,
                  })
                : null,
            };
          })}
        />
      </Section>
      <Section
        title={target ? `Reports about ${shown?.target?.name ?? target}` : "Reports"}
        description={`${plural(page.total, "report")} ${windowPhrase(windowDays)}, newest first.`}
        actions={
          target ? (
            <Link
              href={agentFeedbackHref(projectId, { days: windowDays })}
              className={buttonVariants({ variant: "secondary", size: "sm" })}
              scroll={false}
            >
              Show all
            </Link>
          ) : undefined
        }
      >
        {page.items.length === 0 ? (
          <EmptyState
            icon={MessageSquareWarning}
            title="No reports here"
            description="No report in this window is about this tool. Pick a longer window or another tool."
          />
        ) : (
          <ul
            className={`divide-y divide-line rounded-lg border border-line bg-raised shadow-card ${DIM_FOR_REGION}`}
          >
            {page.items.map((item) => (
              <Report
                key={`${item.traceId}:${item.spanId}`}
                item={item}
                projectId={projectId}
                now={now}
              />
            ))}
          </ul>
        )}
        {page.total > page.items.length || capped ? (
          <p className="text-xs text-fg-subtle">
            {page.total > page.items.length
              ? `The newest ${page.items.length} reports show here. `
              : null}
            {capped ? "This window has more reports than Ratel reads at once. " : null}
            Pick a tool or a shorter window to see the others.
          </p>
        ) : null}
      </Section>
    </div>
  );
}

/** One report. Its words are the agent's, so they show as plain text. */
function Report({ item, projectId, now }: { item: FeedbackItem; projectId: string; now: string }) {
  const labels = [item.category, item.severity].filter((label) => label !== null);
  const link = "font-medium text-fg-muted underline-offset-2 hover:text-fg hover:underline";
  return (
    <li className="flex flex-col gap-2 px-4 py-3" data-feedback-item={item.spanId}>
      <div className="flex flex-wrap items-center gap-2">
        {item.target?.toolId ? (
          <Link
            href={catalogToolHref(projectId, item.target.name)}
            className="font-mono text-sm break-all text-fg underline-offset-2 hover:underline"
          >
            {item.target.name}
          </Link>
        ) : (
          <span className="font-mono text-sm break-all text-fg">
            {item.target?.name ?? <span className="font-sans text-fg-muted">No tool named</span>}
          </span>
        )}
        {labels.map((label) => (
          <Badge key={label}>
            <span className="max-w-48 truncate">{label.replaceAll("_", " ")}</span>
          </Badge>
        ))}
        {item.failed ? <Badge tone="warning">Not delivered</Badge> : null}
        <time
          dateTime={item.at}
          title={formatTimestamp(item.at)}
          className="ml-auto text-xs text-fg-subtle tabular-nums"
        >
          {formatRelativeTime(item.at, now)}
        </time>
      </div>
      <p className="text-sm wrap-anywhere whitespace-pre-wrap text-fg">
        {item.message ?? (
          <span className="text-fg-muted">
            {item.captured
              ? "This report has no message."
              : "The details of this call were not captured."}
          </span>
        )}
      </p>
      {item.extra.length > 0 ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          {item.extra.map(({ name, value }) => (
            <div key={name} className="contents">
              <dt className="font-mono text-fg-subtle">{name}</dt>
              <dd className="wrap-anywhere text-fg-muted">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-subtle">
        <Link href={evidenceTraceHref(projectId, item.traceId)} className={link}>
          Open trace
        </Link>
        {item.sessionId ? (
          <Link href={sessionReplayHref(projectId, item.sessionId)} className={link}>
            Open session
          </Link>
        ) : null}
        <span>
          Sent with <code className="font-mono">{item.tool}</code>
          {item.server ? ` of ${item.server}` : null}
          {item.agent ? ` by ${item.agent}` : null}
        </span>
      </div>
    </li>
  );
}
