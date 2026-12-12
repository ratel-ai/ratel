import { Badge } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import { LinkPending } from "@ratel/design-system/link-pending";
import { SELECTION_SCOPE, selectionLink } from "@ratel/design-system/link-selection";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { DIM_FOR_REGION, PENDING_REGION } from "@ratel/design-system/pending-reach";
import { TabNav } from "@ratel/design-system/tabs";
import Link from "next/link";
import type { ReactNode } from "react";
import type { AgentUsageResult } from "@/lib/agents/usage/actions";
import { limitMessage } from "@/lib/agents/usage/gate";
import type { AgentBudgetAnswer } from "@/lib/contracts/entitlements";

type Usage = Extract<AgentUsageResult, { ok: true }>["usage"];

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 4,
});
const whole = new Intl.NumberFormat("en-US");

/**
 * The Agent tab's Usage section: the limit state for the reader, the edition's upsell beside it
 * when a cap warns or refused, and (for organization admins) tokens and cost per agent.
 */
export function AgentUsageView({
  projectId,
  projectName,
  sections,
  windowDays,
  limit,
  usage,
  upsell,
}: {
  projectId: string;
  projectName: string;
  sections: readonly { id: string; label: string; href: string; exact: boolean }[];
  windowDays: 7 | 30;
  limit: AgentBudgetAnswer;
  usage: Usage;
  upsell: ReactNode;
}) {
  const base = `/project/${projectId}/agent/usage`;
  return (
    <Page>
      <PageHeader
        title="Agent"
        description={`The ${projectName} project's agent answers with the project's data.`}
        tabs={<TabNav label="Agent sections" tabs={sections} />}
      />
      <PageBody>
        <section className="flex flex-col gap-3" aria-label="Limit">
          <h2 className="text-base font-semibold text-fg">Limit</h2>
          <LimitState limit={limit} />
          {upsell}
        </section>
        <section
          className={cn("mt-8 flex flex-col gap-3", PENDING_REGION)}
          aria-label="Usage per agent"
        >
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-base font-semibold text-fg">Usage per agent</h2>
            <nav className={cn("flex gap-1 text-ui", SELECTION_SCOPE)} aria-label="Window">
              {([7, 30] as const).map((days) => (
                <Link
                  key={days}
                  href={days === 7 ? base : `${base}?window=30`}
                  aria-current={days === windowDays ? "page" : undefined}
                  className={cn(
                    "rounded-md px-2 py-1 text-fg-muted hover:bg-hover",
                    days === windowDays && "bg-selected text-fg",
                    selectionLink(days === windowDays),
                  )}
                >
                  {days} days
                  <LinkPending reach="region" />
                </Link>
              ))}
            </nav>
          </div>
          {usage ? (
            <div className={DIM_FOR_REGION}>
              <UsageTable usage={usage} />
            </div>
          ) : (
            <p className="text-ui text-fg-muted">
              Tokens and cost per agent are for organization admins.
            </p>
          )}
        </section>
      </PageBody>
    </Page>
  );
}

export function LimitState({ limit }: { limit: AgentBudgetAnswer }) {
  if (!limit.allowed) return <LimitLine tone="danger" label="Stopped" text={limitMessage(limit)} />;
  if (limit.warning) {
    const reset = limit.warning.resetsAt
      ? ` It resets on ${resetDay(limit.warning.resetsAt)}.`
      : "";
    return (
      <LimitLine
        tone="warning"
        label="Near the limit"
        text={`${Math.round(limit.warning.usedShare * 100)}% of the ${limit.warning.cap === "user" ? "personal" : "organization"} budget is used.${reset}`}
      />
    );
  }
  return (
    <LimitLine tone="success" label="Available" text="The agent has budget for its next calls." />
  );
}

/**
 * The state's badge at the start of its sentence, in the line: a long sentence wraps under the
 * badge, as text does, instead of standing in a column next to it.
 */
function LimitLine({
  tone,
  label,
  text,
}: {
  tone: "danger" | "warning" | "success";
  label: string;
  text: string;
}) {
  return (
    <p className="text-ui text-pretty text-fg">
      <Badge tone={tone} className="mr-2 align-[1px]">
        {label}
      </Badge>
      {text}
    </p>
  );
}

/** The day a budget resets, the same on the server and in the browser: "Wed 16 Dec". */
function resetDay(at: string | Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(at));
}

function UsageTable({ usage }: { usage: NonNullable<Usage> }) {
  if (usage.agents.length === 0) {
    return <p className="text-ui text-fg-muted">No agent model call in this window.</p>;
  }
  const head = "px-3 py-2 text-left text-xs font-medium text-fg-subtle";
  const cell = "px-3 py-2 text-ui tabular-nums text-fg";
  return (
    <table className="w-full border-collapse overflow-hidden rounded-md border border-line">
      <thead className="bg-raised">
        <tr>
          <th className={head}>Agent</th>
          <th className={cn(head, "text-right")}>Calls</th>
          <th className={cn(head, "text-right")}>Input tokens</th>
          <th className={cn(head, "text-right")}>Output tokens</th>
          <th className={cn(head, "text-right")}>Cost</th>
        </tr>
      </thead>
      <tbody>
        {usage.agents.map((row) => (
          <tr key={`${row.agent}-${row.projectId}`} className="border-t border-line">
            <td className={cell}>
              {row.agent === "project" ? "Project agent" : row.agent}
              {row.projectName ? (
                <span className="text-fg-subtle"> · {row.projectName}</span>
              ) : null}
            </td>
            <td className={cn(cell, "text-right")}>{whole.format(row.calls)}</td>
            <td className={cn(cell, "text-right")}>{whole.format(row.inputTokens)}</td>
            <td className={cn(cell, "text-right")}>{whole.format(row.outputTokens)}</td>
            <td className={cn(cell, "text-right")}>{usd.format(row.costUsd)}</td>
          </tr>
        ))}
        <tr className="border-t border-line bg-raised font-medium">
          <td className={cell}>Total</td>
          <td className={cn(cell, "text-right")}>{whole.format(usage.totals.calls)}</td>
          <td className={cn(cell, "text-right")}>{whole.format(usage.totals.inputTokens)}</td>
          <td className={cn(cell, "text-right")}>{whole.format(usage.totals.outputTokens)}</td>
          <td className={cn(cell, "text-right")}>{usd.format(usage.totals.costUsd)}</td>
        </tr>
      </tbody>
    </table>
  );
}
