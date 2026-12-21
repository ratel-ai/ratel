"use client";

import { Badge, StatusDot } from "@ratel/design-system/badge";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Section } from "@ratel/design-system/section";
import { StatRow } from "@ratel/design-system/stat-row";
import { Callout, EmptyState } from "@ratel/design-system/states";
import { BellRing, Compass, LayoutDashboard, ListFilter } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { alertsCrumbs } from "@/lib/console/crumbs";
import { formatTimestamp } from "@/lib/synthesis/traces/v2/format";
import { conditionText, measuredText, unitOf, WINDOW_LABELS } from "@/lib/views/alerts/format";
import type { IncidentPage } from "@/lib/views/incidents/page";
import type { AlertIncident } from "@/lib/views/incidents/types";
import { type IncidentMoment, incidentDurationText } from "@/lib/views/incidents/view";
import { RelativeTime } from "../traces/cells";

/** What each moment of the timeline is called, and its tone. */
const MOMENTS: Record<IncidentMoment["kind"], { label: string; tone: MomentTone }> = {
  fire: { label: "Fired", tone: "danger" },
  peak: { label: "Peaked", tone: "danger" },
  no_data: { label: "No data", tone: "warning" },
  data: { label: "Data again", tone: "danger" },
  recovery: { label: "Recovered", tone: "success" },
  rule_deleted: { label: "Rule deleted", tone: "neutral" },
};
type MomentTone = "danger" | "warning" | "success" | "neutral";
const MOMENT_DOT: Record<MomentTone, string> = {
  danger: "bg-danger",
  warning: "bg-warning",
  success: "bg-success",
  neutral: "bg-fg-faint",
};

/**
 * One incident, as Sentry shows an issue: what fired and how bad it got, the rule's measure
 * around it (`chart`), the traces that fail the rule's check (`matches`), every trace of its
 * window, its timeline and the dashboards to look at, each opened on its window.
 */
export function IncidentDetail({
  projectId,
  page,
  now,
  chart,
  matches,
}: {
  projectId: string;
  page: IncidentPage;
  now: string;
  chart: ReactNode;
  matches: ReactNode;
}) {
  const { incident, links, timeline, related } = page;
  const unit = unitOf(incident.query);
  const end = incident.resolvedAt ?? new Date(now);
  const duration = incidentDurationText(end.getTime() - incident.openedAt.getTime());
  return (
    <Page>
      <PageHeader
        crumbs={[
          ...alertsCrumbs(projectId),
          ...(links.alert ? [{ label: incident.ruleName, href: links.alert }] : []),
        ]}
        title={`Incident: ${incident.ruleName}`}
        description={conditionText(incident, incident)}
        actions={
          <>
            {links.explore ? (
              <Link
                href={links.explore}
                className={buttonVariants({ variant: "secondary", size: "sm" })}
              >
                <Compass className="size-3.5" aria-hidden />
                Open in Explore
              </Link>
            ) : null}
            {links.alert ? (
              <Link href={links.alert} className={buttonVariants({ size: "sm" })}>
                <BellRing className="size-3.5" aria-hidden />
                Open the alert
              </Link>
            ) : null}
          </>
        }
      />
      <PageBody wide>
        <StatusStrip incident={incident} now={now} duration={duration} />
        <StatRow
          stats={[
            {
              label: "Fired at",
              value: measuredText(incident.fireValue, unit),
              hint: formatTimestamp(incident.openedAt),
            },
            {
              label: incident.operator === "above" ? "Peak" : "Lowest",
              value: measuredText(incident.peakValue, unit),
              hint: formatTimestamp(incident.peakAt),
            },
            {
              label: "Threshold",
              value: measuredText(incident.threshold, unit),
              hint: `${incident.operator === "above" ? "Above" : "Below"} it over ${WINDOW_LABELS[incident.windowMinutes]}`,
            },
            {
              label: incident.resolvedAt ? "Lasted" : "Open for",
              value: duration,
              hint: incident.resolvedAt
                ? `Resolved ${formatTimestamp(incident.resolvedAt)}`
                : "Still open",
            },
          ]}
        />
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="flex min-w-0 flex-col gap-8">
            <Section
              title="The measure around the incident"
              description="The shaded span is the incident; the dashed line is the threshold."
            >
              {chart}
            </Section>
            <Section
              title="Matching traces"
              description={
                links.check
                  ? `${links.check} of the incident's window: they fail the rule's check.`
                  : "The rule's stored query needs attention: no trace can be checked."
              }
              actions={
                <>
                  {links.matching ? (
                    <Link
                      href={links.matching}
                      className={buttonVariants({ variant: "secondary", size: "sm" })}
                    >
                      <ListFilter className="size-3.5" aria-hidden />
                      See the matching traces
                    </Link>
                  ) : null}
                  {links.matchingExplore ? (
                    <Link
                      href={links.matchingExplore}
                      className={buttonVariants({ variant: "secondary", size: "sm" })}
                    >
                      <Compass className="size-3.5" aria-hidden />
                      Explore
                    </Link>
                  ) : null}
                </>
              }
            >
              {matches}
            </Section>
            <Section
              title="Traces of the incident"
              description={`Every trace of the window with the rule's filter, from ${formatTimestamp(page.window.from)} to ${formatTimestamp(page.window.to)}.`}
              actions={
                <>
                  {links.traces ? (
                    <Link
                      href={links.traces}
                      className={buttonVariants({ variant: "secondary", size: "sm" })}
                    >
                      <ListFilter className="size-3.5" aria-hidden />
                      See the traces
                    </Link>
                  ) : null}
                  {links.tracesExplore ? (
                    <Link
                      href={links.tracesExplore}
                      className={buttonVariants({ variant: "secondary", size: "sm" })}
                    >
                      <Compass className="size-3.5" aria-hidden />
                      Explore
                    </Link>
                  ) : null}
                </>
              }
            >
              {null}
            </Section>
          </div>
          <aside className="flex min-w-0 flex-col gap-8">
            <Section title="Timeline">
              <Timeline moments={timeline} unit={unit} now={now} />
            </Section>
            <Section
              title="Related dashboards"
              description="Pinned on the rule, then those on its measure. Each opens on the incident's window."
            >
              {related.length === 0 ? (
                <EmptyState
                  icon={LayoutDashboard}
                  title="No related dashboard"
                  description="Pin dashboards on the alert to see them here."
                />
              ) : (
                <ul className="flex flex-col gap-1">
                  {related.map((dashboard) => (
                    <li key={dashboard.id}>
                      <Link
                        href={dashboard.href}
                        className="flex items-center gap-2 rounded-md px-2 py-1.5 text-ui text-fg outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus"
                      >
                        <LayoutDashboard className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                        <span className="min-w-0 flex-1 truncate">{dashboard.name}</span>
                        <Badge tone={dashboard.reason === "pinned" ? "accent" : "neutral"}>
                          {dashboard.reason === "pinned" ? "Pinned" : "Same measure"}
                        </Badge>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </aside>
        </div>
      </PageBody>
    </Page>
  );
}

/** The incident's state in one line, with an edge in its tone: open, or resolved and why. */
function StatusStrip({
  incident,
  now,
  duration,
}: {
  incident: AlertIncident;
  now: string;
  duration: string;
}) {
  const open = incident.resolvedAt === null;
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-line border-l-4 bg-raised px-4 py-3 shadow-card",
        open ? "border-l-danger" : "border-l-success",
      )}
    >
      <StatusDot
        tone={open ? "danger" : "success"}
        label={
          <span className="font-medium text-fg">
            {open ? "Open" : incident.resolution === "rule_deleted" ? "Closed" : "Resolved"}
          </span>
        }
      />
      <span className="text-ui text-fg-muted">
        {open
          ? `Firing for ${duration}. It resolves when the rule recovers.`
          : incident.resolution === "rule_deleted"
            ? `The rule was deleted after ${duration}.`
            : `The rule recovered after ${duration}.`}
      </span>
      <span className="ml-auto text-xs text-fg-subtle">
        Opened <RelativeTime value={incident.openedAt.toISOString()} now={now} />
      </span>
    </div>
  );
}

/** The moments of the incident on a rail, oldest first. */
function Timeline({
  moments,
  unit,
  now,
}: {
  moments: readonly IncidentMoment[];
  unit: ReturnType<typeof unitOf>;
  now: string;
}) {
  return (
    <ol className="relative flex flex-col gap-4 pl-5 before:absolute before:top-1.5 before:bottom-1.5 before:left-[5px] before:w-px before:bg-line-strong">
      {moments.map((moment) => {
        const { label, tone } = MOMENTS[moment.kind];
        return (
          <li key={`${moment.kind}-${moment.at.toISOString()}`} className="relative">
            <span
              aria-hidden
              className={cn(
                "absolute top-1.5 -left-5 size-[11px] rounded-full ring-4 ring-app",
                MOMENT_DOT[tone],
              )}
            />
            <p className="flex items-baseline gap-2 text-ui">
              <span className="font-medium text-fg">{label}</span>
              {moment.value === null ? null : (
                <span className="text-fg-muted tabular-nums">
                  {measuredText(moment.value, unit)}
                </span>
              )}
            </p>
            <p className="text-xs text-fg-subtle">
              <RelativeTime value={moment.at.toISOString()} now={now} />
            </p>
          </li>
        );
      })}
    </ol>
  );
}

/** Where the incident's chart or matching traces could not be read. */
export function IncidentReadFailed({ what }: { what: string }) {
  return (
    <Callout tone="warning" title={`The ${what} could not be read now`}>
      Try again later, or open the links above.
    </Callout>
  );
}
