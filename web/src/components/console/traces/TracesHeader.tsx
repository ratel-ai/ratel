"use client";

import { Button } from "@ratel/design-system/button";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ratel/design-system/menu";
import { TabNav, TabNavSkeleton } from "@ratel/design-system/tabs";
import { CalendarRange, Check, ChevronDown } from "lucide-react";
import { ExploreLink } from "@/components/console/explore/ExploreLink";
import { useConsoleLocation } from "@/components/console/shell/console-location";
import { RANGE_PRESETS, type RangePreset } from "@/lib/synthesis/dashboard";
import { tabSearch } from "@/lib/synthesis/traces/v2/filters";
import { formatDayRange } from "@/lib/synthesis/traces/v2/format";
import type { TraceTimeWindow } from "@/lib/synthesis/traces/v2/time-range";
import { useTraceNavigation } from "./navigation";
import { TRACES_TAB_LABELS, TRACES_TABS, type TracesTab } from "./TracesSkeletons";
import { TracesTimePicker } from "./TracesTimePicker";

export interface TimeWindow {
  preset: RangePreset | "custom";
  from: string;
  to: string;
  /** The request's UTC day, so "Today" reads the same on the server and the client. */
  today: string;
}

/**
 * The Traces tabs, under the title every tab's page draws (RC-503: Sessions first, then Turns).
 * Tabs carry the window and the filters, so moving between them keeps the question the reader is
 * asking. They link from the address the shell has (`console-location`), so the page draws them
 * before any read; outside the shell (a prerender) they are the same row, not yet links.
 */
export function TracesTabs({ tab }: { tab: TracesTab }) {
  const { projectId, search = "" } = useConsoleLocation();
  if (!projectId)
    return (
      <TabNavSkeleton
        label="Traces sections"
        labels={TRACES_TABS.map((key) => TRACES_TAB_LABELS[key])}
        active={TRACES_TABS.indexOf(tab)}
      />
    );
  const root = `/project/${encodeURIComponent(projectId)}/traces`;
  const carried = tabSearch(search);
  return (
    <TabNav
      label="Traces sections"
      tabs={[
        { href: `${root}${carried}`, label: TRACES_TAB_LABELS.sessions, exact: true },
        { href: `${root}/turns${carried}`, label: TRACES_TAB_LABELS.turns },
        { href: `${root}/spans${carried}`, label: TRACES_TAB_LABELS.spans },
        { href: `${root}/logs${carried}`, label: TRACES_TAB_LABELS.logs },
      ]}
    />
  );
}

/**
 * The right side of a Traces tab's header (RTL-25): the time range picker, then Explore. The
 * picker navigates through the page's `TraceNavigationProvider`, so the body dims while the next
 * window loads.
 */
export function TracesHeaderActions({
  timeWindow,
  exploreHref,
}: {
  timeWindow: TraceTimeWindow;
  /** The same traces in Explore. */
  exploreHref: string;
}) {
  const { go } = useTraceNavigation();
  return (
    <>
      <TracesTimePicker timeWindow={timeWindow} onSearchChange={go} />
      <ExploreLink href={exploreHref} />
    </>
  );
}

/** "Today" is the current UTC day, and says so: every window is whole UTC days. */
export const TODAY_LABEL = "Today (UTC)";

/** Today is a one-day window on the same day-based URL as a zoom (`range=custom`). */
export function isToday(timeWindow: TimeWindow): boolean {
  return (
    timeWindow.preset === "custom" &&
    timeWindow.from === timeWindow.today &&
    timeWindow.to === timeWindow.today
  );
}

export function timeWindowLabel(timeWindow: TimeWindow): string {
  if (isToday(timeWindow)) return TODAY_LABEL;
  if (timeWindow.preset === "custom")
    return formatDayRange(timeWindow.from, timeWindow.to, timeWindow.today);
  return RANGE_PRESETS.find((preset) => preset.id === timeWindow.preset)?.label ?? "Last 7 days";
}

/** Presets as rows (data-viz: nobody fights a calendar for "last 30 days"); a zoomed window shows its days. */
export function TimeWindowMenu({
  timeWindow,
  onToday,
  onSelect,
  anchor,
  align = "end",
}: {
  timeWindow: TimeWindow;
  onToday: () => void;
  onSelect: (preset: RangePreset) => void;
  /** Which edge of the button the menu lines up with. */
  align?: "start" | "end";
  /** The menu's name for the agent's page tools (`data-agent-anchor`), on its button. */
  anchor?: string;
}) {
  const label = timeWindowLabel(timeWindow);
  const today = isToday(timeWindow);
  const zoomed = timeWindow.preset === "custom" && !today;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Time window: ${label}`}
            data-agent-anchor={anchor}
          />
        }
      >
        <CalendarRange className="size-3.5 text-fg-subtle" aria-hidden />
        <span className="tabular-nums">{label}</span>
        <ChevronDown className="size-3.5 text-fg-subtle" aria-hidden />
      </MenuTrigger>
      <MenuContent align={align} className="min-w-52">
        {zoomed ? (
          <>
            <MenuItem icon={<Check />} disabled>
              {label}
            </MenuItem>
            <MenuSeparator />
          </>
        ) : null}
        <MenuItem icon={today ? <Check /> : <Spacer />} onClick={onToday}>
          {TODAY_LABEL}
        </MenuItem>
        {RANGE_PRESETS.map((preset) => (
          <MenuItem
            key={preset.id}
            icon={preset.id === timeWindow.preset ? <Check /> : <Spacer />}
            onClick={() => onSelect(preset.id)}
          >
            {preset.label}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

function Spacer() {
  return <span aria-hidden className="size-3.5" />;
}
