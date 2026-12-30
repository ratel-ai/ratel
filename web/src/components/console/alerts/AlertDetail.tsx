"use client";

import { StatusDot } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { type Column, DataTable } from "@ratel/design-system/data-table";
import { ConfirmDialog } from "@ratel/design-system/dialog";
import { Section } from "@ratel/design-system/section";
import { Callout, EmptyState } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { ListFilter } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { changeAlertAction } from "@/app/(console)/project/[projectId]/alerts/actions";
import type { MetricUnit } from "@/lib/synthesis/metrics/catalog";
import { formatTimestamp, MISSING } from "@/lib/synthesis/traces/v2/format";
import { measuredText, unitOf, WINDOW_LABELS } from "@/lib/views/alerts/format";
import {
  alertExploreHref,
  alertsHref,
  alertTracesHref,
  incidentHref,
} from "@/lib/views/alerts/links";
import type { AlertEvent } from "@/lib/views/alerts/store";
import { alertTraceCheck } from "@/lib/views/alerts/trace-check";
import type { AlertIncident } from "@/lib/views/incidents/types";
import { incidentDurationText } from "@/lib/views/incidents/view";
import { ExploreLink } from "../explore/ExploreLink";
import { RelativeTime } from "../traces/cells";
import { type AlertItem, PauseSwitch, RuleState, StateBadge } from "./parts";

export type AlertEventItem = Omit<AlertEvent, "at"> & { at: string };

/** One incident of the rule, as the page lists it. */
export type AlertIncidentItem = Pick<
  AlertIncident,
  "id" | "resolution" | "fireValue" | "peakValue" | "operator"
> & {
  openedAt: string;
  resolvedAt: string | null;
  /** The unit of the incident's own measure (`unitOf` its query). */
  unit: MetricUnit | null;
};

/**
 * One alert's body, under the header its page draws: its open incident on top, its state, its
 * matching traces now, its form (`children`), what changed before it fired (`changes`), its
 * incidents and each state change, a fire with its own matching traces.
 */
export function AlertDetail({
  projectId,
  alert,
  waits,
  events,
  incidents,
  now,
  changes,
  children,
}: {
  projectId: string;
  alert: AlertItem;
  /** Why it has no data yet. */
  waits: string | null;
  events: readonly AlertEventItem[];
  /** The open one first, then the newest. */
  incidents: readonly AlertIncidentItem[];
  now: string;
  changes?: ReactNode;
  children: ReactNode;
}) {
  const unit = unitOf(alert.query);
  const columns: Column<AlertEventItem>[] = [
    {
      id: "at",
      header: "When",
      width: "9rem",
      cell: (row) => (
        <span title={formatTimestamp(row.at)}>
          <RelativeTime value={row.at} now={now} />
        </span>
      ),
    },
    {
      id: "state",
      header: "State",
      width: "7rem",
      cell: (row) => <StateBadge state={row.toState} />,
    },
    {
      id: "value",
      header: "Value",
      align: "right",
      width: "6rem",
      cell: (row) => (row.value === null ? MISSING : measuredText(row.value, unit)),
    },
    {
      id: "condition",
      header: "Condition",
      width: "14rem",
      hiddenBelow: "md",
      cell: (row) => (
        <span className="whitespace-nowrap text-fg-muted">
          {`${row.operator} ${measuredText(row.threshold, unit)} over ${WINDOW_LABELS[row.windowMinutes]}`}
        </span>
      ),
    },
    {
      id: "message",
      header: "Message",
      className: "w-full",
      cell: (row) => <span className="text-fg-muted">{messageText(row)}</span>,
    },
    {
      id: "traces",
      header: "Traces",
      width: "9rem",
      cell: (row) => {
        const href =
          row.notice === "fire"
            ? alertTracesHref(projectId, {
                ...row,
                query: alert.query,
                at: new Date(row.at),
                kind: "fire",
              })
            : null;
        return href ? (
          <Link href={href} className="whitespace-nowrap text-fg hover:underline">
            Matching traces
          </Link>
        ) : (
          MISSING
        );
      },
    },
  ];
  return (
    <>
      {alert.problem ? (
        <Callout tone="warning" title="This alert needs attention">
          {`${alert.problem} It is not checked. Pick what it measures and save it.`}
        </Callout>
      ) : alert.lastError ? (
        <Callout tone="danger" title="This alert is failing">
          {`${alert.lastError} It does not fire until its query reads again.`}
        </Callout>
      ) : waits ? (
        <Callout title="This alert waits for new scores">{waits}</Callout>
      ) : null}
      <OpenIncident projectId={projectId} incidents={incidents} now={now} />
      <MatchingTraces projectId={projectId} alert={alert} now={now} />
      {changes}
      {children}
      <Incidents projectId={projectId} incidents={incidents} now={now} />
      <Section title="History" description="Each change of the state, newest first.">
        <DataTable
          caption="History"
          columns={columns}
          rows={events}
          rowKey={(row) => row.id}
          empty={
            <EmptyState
              emblem
              title="No change yet"
              description="The first check is in about a minute."
            />
          }
        />
      </Section>
    </>
  );
}

/**
 * The alert's header actions: its state, its switch and Delete. The page draws its header before
 * it reads the alert, so these come in their own Suspense once it has.
 */
export function AlertHeaderActions({ projectId, alert }: { projectId: string; alert: AlertItem }) {
  return (
    <>
      <RuleState alert={alert} />
      <PauseSwitch projectId={projectId} alert={alert} label="On" />
      <DeleteAlert projectId={projectId} alert={alert} />
    </>
  );
}

/** The traces of the current window that fail the rule's check, on Traces and in Explore. */
function MatchingTraces({
  projectId,
  alert,
  now,
}: {
  projectId: string;
  alert: AlertItem;
  now: string;
}) {
  const rule = { ...alert, at: new Date(now) };
  const check = alertTraceCheck(rule);
  const traces = alertTracesHref(projectId, rule);
  const explore = alertExploreHref(projectId, rule);
  if (!check || !traces || !explore) return null;
  // A scorer's results are in Explore only: the Traces filter has no scorer.
  const onTraces = check.table === "traces";
  return (
    <Section
      title="Matching traces"
      description={
        check.rql
          ? `${check.said} of the current window: they fail the rule's check.`
          : `${check.said} of the current window: no per-trace check says this rule.`
      }
      actions={
        <>
          {onTraces ? (
            <Link href={traces} className={buttonVariants({ variant: "secondary", size: "sm" })}>
              <ListFilter className="size-3.5" aria-hidden />
              See the traces
            </Link>
          ) : null}
          <ExploreLink href={explore} />
        </>
      }
    >
      {null}
    </Section>
  );
}

/** The rule's open incident, at the top: what fired, how bad it got, and the way to its page. */
function OpenIncident({
  projectId,
  incidents,
  now,
}: {
  projectId: string;
  incidents: readonly AlertIncidentItem[];
  now: string;
}) {
  const open = incidents.find(({ resolvedAt }) => resolvedAt === null);
  if (!open) return null;
  return (
    <Callout
      tone="danger"
      title={
        <>
          {"Incident open since "}
          <RelativeTime value={open.openedAt} now={now} className="text-fg" />
        </>
      }
      action={
        <Link
          href={incidentHref(projectId, open.id)}
          className={buttonVariants({ variant: "secondary", size: "sm" })}
        >
          Open the incident
        </Link>
      }
    >
      {`It fired at ${measuredText(open.fireValue, open.unit)}; the ${open.operator === "above" ? "highest" : "lowest"} value since is ${measuredText(open.peakValue, open.unit)}.`}
    </Callout>
  );
}

/** Each incident of the rule: one fire, open until its recovery. */
function Incidents({
  projectId,
  incidents,
  now,
}: {
  projectId: string;
  incidents: readonly AlertIncidentItem[];
  now: string;
}) {
  const columns: Column<AlertIncidentItem>[] = [
    {
      id: "opened",
      header: "Opened",
      width: "9rem",
      cell: (row) => (
        <Link href={incidentHref(projectId, row.id)} className="hover:underline">
          <RelativeTime value={row.openedAt} now={now} className="text-fg" />
        </Link>
      ),
    },
    {
      id: "status",
      header: "Status",
      width: "8rem",
      cell: (row) => (
        <StatusDot
          tone={row.resolvedAt ? "success" : "danger"}
          label={
            row.resolvedAt ? (row.resolution === "rule_deleted" ? "Closed" : "Resolved") : "Open"
          }
        />
      ),
    },
    {
      id: "duration",
      header: "Duration",
      width: "8rem",
      cell: (row) =>
        incidentDurationText(Date.parse(row.resolvedAt ?? now) - Date.parse(row.openedAt)),
    },
    {
      id: "fire",
      header: "Fired at",
      align: "right",
      width: "6rem",
      cell: (row) => measuredText(row.fireValue, row.unit),
    },
    {
      id: "peak",
      header: "Peak",
      align: "right",
      width: "6rem",
      cell: (row) => measuredText(row.peakValue, row.unit),
    },
    {
      id: "open",
      header: "",
      className: "w-full text-right",
      cell: (row) => (
        <Link
          href={incidentHref(projectId, row.id)}
          className="whitespace-nowrap text-fg hover:underline"
        >
          Open the incident
        </Link>
      ),
    },
  ];
  return (
    <Section
      title="Incidents"
      description="Each fire, open until the rule recovers. The open one first."
    >
      <DataTable
        caption="Incidents"
        columns={columns}
        rows={incidents}
        rowKey={(row) => row.id}
        empty={
          <EmptyState
            emblem
            title="No incident yet"
            description="A fire opens one; the recovery resolves it."
          />
        }
      />
    </Section>
  );
}

function messageText(event: AlertEventItem): string {
  if (!event.notice) return MISSING;
  const name = event.notice === "fire" ? "Alert" : "Recovery";
  if (event.delivery === "failed") return `${name} not sent. ${event.error ?? ""}`;
  if (event.delivery === "pending")
    return event.attempts === 0
      ? `${name} is being sent`
      : `${name} is tried again. ${event.error ?? ""}`;
  return event.sentTo.length === 0 ? `${name}, no destination` : `${name} sent`;
}

function DeleteAlert({
  projectId,
  alert,
}: {
  projectId: string;
  alert: Pick<AlertItem, "id" | "name">;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);

  async function remove() {
    const result = await changeAlertAction({ projectId, action: "delete", ruleId: alert.id });
    if (!result.ok) {
      toast({ title: result.error, tone: "danger" });
      return;
    }
    toast({ title: `Deleted ${alert.name}` });
    router.push(alertsHref(projectId));
  }

  return (
    <>
      <Button className="text-danger" onClick={() => setOpen(true)}>
        Delete…
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Delete ${alert.name}?`}
        description="The alert and its history are deleted for good."
        confirmLabel="Delete alert"
        requireText={alert.name}
        onConfirm={remove}
      />
    </>
  );
}
