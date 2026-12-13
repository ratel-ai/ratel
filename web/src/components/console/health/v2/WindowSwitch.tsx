import { cn } from "@ratel/design-system/cn";
import { LinkPending } from "@ratel/design-system/link-pending";
import { SELECTION_SCOPE, selectionLink } from "@ratel/design-system/link-selection";
import { Tooltip } from "@ratel/design-system/tooltip";
import { Lock } from "lucide-react";
import Link from "next/link";
import { planName, planWithWindow } from "@/lib/platform/entitlements";
import {
  agentHealthHref,
  type WindowDays,
  type WindowOption,
} from "@/lib/readings/trace-signals/view";
import { withSourceParam } from "@/lib/views/sources/param";

/**
 * 7, 30 or 90 days, as links (the window is URL state, `?days=`), in the segmented look every
 * page uses. A window the organization's limits exclude is not a link: it says which plan has
 * it. Owned (ADR-0004): the plan comes from the edition's plans; without them, the window is
 * said to be outside the limits.
 */
export function WindowSwitch({
  projectId,
  windowDays,
  options,
  source = null,
}: {
  projectId: string;
  windowDays: WindowDays;
  options: readonly WindowOption[];
  /** The page's `?source=` value (FCI-85), kept by each window's link; null for the whole project. */
  source?: string | null;
}) {
  if (options.length === 0) return null;
  const item =
    "inline-flex h-6 items-center gap-1 rounded-[4px] px-2 text-ui font-medium whitespace-nowrap outline-none transition-colors duration-120 focus-visible:ring-2 focus-visible:ring-focus";
  return (
    <nav
      aria-label="Time window"
      className={cn(
        "inline-flex items-center gap-0.5 rounded-md bg-selected/60 p-0.5",
        SELECTION_SCOPE,
      )}
      data-health-window={windowDays}
    >
      {options.map((option) => {
        if (option.locked) {
          const plan = planWithWindow(option.days);
          const name = plan ? planName(plan) : null;
          return (
            <Tooltip
              key={option.days}
              content={
                name
                  ? `${option.days} days are on ${name}`
                  : `${option.days} days are outside this project's limits`
              }
            >
              <span
                tabIndex={0}
                aria-disabled="true"
                className={cn(item, "cursor-not-allowed text-fg-faint")}
                data-health-window-locked={option.days}
              >
                {option.days} days
                <Lock aria-hidden className="size-3" />
                <span className="sr-only">{name ? `, on ${name}` : ", not included"}</span>
              </span>
            </Tooltip>
          );
        }
        const active = option.days === windowDays;
        return (
          <Link
            key={option.days}
            href={withSourceParam(agentHealthHref(projectId, option.days), source)}
            scroll={false}
            aria-current={active ? "true" : undefined}
            className={cn(
              item,
              active ? "bg-segment text-fg shadow-control" : "text-fg-muted hover:text-fg",
              selectionLink(active),
            )}
          >
            {option.days} days
            <LinkPending reach="body" />
          </Link>
        );
      })}
    </nav>
  );
}
