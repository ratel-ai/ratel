import { BellOff, BellPlus, BellRing, ChevronRight, CircleCheck } from "lucide-react";
import Link from "next/link";
import { JustCreated } from "@/components/console/agent/page-effects";
import { EmptyAction, WidgetEmpty } from "@/components/console/home/focused/WidgetEmpty";
import type { FocusedAlerts } from "@/lib/views/home/focused-load";

/**
 * The alert rules that alert now, newest change first; with the setup, the rules added this week
 * that do not, under them. Each row opens its alert.
 */
export function AlertsWidget({ alerts }: { alerts: FocusedAlerts }) {
  const { items } = alerts;
  const added = alerts.added ?? [];
  const listed = [...items, ...added].map(({ id }) => `alert:${id}`);
  if (items.length === 0 && added.length === 0)
    return (
      <JustCreated kind="alert" hasRows={false} listed={listed}>
        {empty(alerts)}
      </JustCreated>
    );
  return (
    <JustCreated kind="alert" hasRows listed={listed}>
      <ul className="min-h-0 flex-1 divide-y divide-line overflow-y-auto">
        {items.map(({ id, name, value, condition, since, href }) => (
          <li key={id} data-entity={`alert:${id}`}>
            <Link href={href} className={ROW}>
              <BellRing aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-danger" />
              <span className="sr-only">Alerting: </span>
              {/* The name above, the value and its threshold under it: a long name or a long number
                  wraps in its own line instead of squeezing the other. */}
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-ui font-medium break-words text-fg">{name}</span>
                <span className="text-xs text-fg-subtle">
                  <span className="font-medium text-fg tabular-nums">{value}</span>
                  {` ${condition}`}
                  {since ? ` · ${since}` : ""}
                </span>
              </span>
              <ChevronRight
                aria-hidden
                className="size-4 shrink-0 text-fg-subtle group-hover:text-fg"
              />
            </Link>
          </li>
        ))}
        {added.map(({ id, name, status, href }) => (
          <li key={id} data-entity={`alert:${id}`}>
            <Link href={href} className={ROW}>
              <BellPlus aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-fg-subtle" />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-ui font-medium break-words text-fg">{name}</span>
                <span className="text-xs text-fg-subtle">{status}</span>
              </span>
              <ChevronRight
                aria-hidden
                className="size-4 shrink-0 text-fg-subtle group-hover:text-fg"
              />
            </Link>
          </li>
        ))}
      </ul>
    </JustCreated>
  );
}

const ROW =
  "group flex min-h-11 items-center gap-3 px-4 py-2.5 outline-none transition-colors duration-120 hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset";

/** No rule alerts: none exists yet, or they are quiet, paused or without data. */
function empty({ newHref, href, rules }: FocusedAlerts) {
  return rules?.total === 0 ? (
    <WidgetEmpty
      name="alerts-none"
      icon={BellPlus}
      title="No alerts yet"
      description="An alert tells you when a number crosses its threshold."
      action={<EmptyAction href={newHref}>Create alert</EmptyAction>}
    />
  ) : (
    <WidgetEmpty {...quiet(rules)} action={<EmptyAction href={href}>Open Alerts</EmptyAction>} />
  );
}

/** Rules exist, as far as is known, and none fires. Paused and without data are not "all is well". */
function quiet(rules: FocusedAlerts["rules"]) {
  if (rules && rules.on === 0)
    return {
      name: "alerts-paused",
      icon: BellOff,
      title: "All alerts are paused",
      description: "A paused alert checks nothing. Turn one on to see it here when it fires.",
    };
  if (rules && rules.noData === rules.on)
    return {
      name: "alerts-no-data",
      icon: BellRing,
      title: "No data to check yet",
      description: "Alerts are on, but their numbers have no data. Send traces to start them.",
    };
  return {
    name: "alerts-quiet",
    icon: CircleCheck,
    title: "No alert fires now",
    description: "An alert rule that crosses its threshold shows up here.",
  };
}
