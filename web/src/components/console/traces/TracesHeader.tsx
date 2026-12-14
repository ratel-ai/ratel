"use client";

import { Button } from "@ratel/design-system/button";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ratel/design-system/menu";
import { PageHeader } from "@ratel/design-system/page-header";
import { TabNav } from "@ratel/design-system/tabs";
import { CalendarRange, Check, ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { RANGE_PRESETS, type RangePreset } from "@/lib/synthesis/dashboard";
import { tabSearch, withRangePreset } from "@/lib/synthesis/traces/v2/filters";
import { formatDayRange } from "@/lib/synthesis/traces/v2/format";
import { withSelectedDays } from "@/lib/synthesis/traces/v2/volume";
import type { SearchUpdate } from "./navigation";
import { TRACES_HEADER_CLASS, TRACES_TAB_LABELS, TRACES_TITLE } from "./TracesSkeletons";

export interface TimeWindow {
  preset: RangePreset | "custom";
  from: string;
  to: string;
  /** The request's UTC day, so "Today" reads the same on the server and the client. */
  today: string;
}

/**
 * The Traces frame shared by Sessions, Turns, Spans and Logs: one title, Explore on the right,
 * and the tabs below. Each tab's time control sits in its summary card (RTL-25), not here. Tabs
 * carry the window and the filters, so moving between them keeps the question the reader is asking.
 */
export function TracesHeader({
  projectId,
  search,
  actions,
}: {
  projectId: string;
  /** The current query string, with its `?`. */
  search: string;
  /** The header's right side: Explore. */
  actions?: ReactNode;
}) {
  const root = `/project/${encodeURIComponent(projectId)}/traces`;
  const carried = tabSearch(search);
  // RC-503: Sessions is the first tab and Turns the second.
  const first = [
    { href: `${root}${carried}`, label: TRACES_TAB_LABELS.sessions, exact: true },
    { href: `${root}/turns${carried}`, label: TRACES_TAB_LABELS.turns },
  ];
  return (
    <PageHeader
      title={TRACES_TITLE}
      className={TRACES_HEADER_CLASS}
      actions={actions}
      tabs={
        <TabNav
          label="Traces sections"
          tabs={[
            ...first,
            { href: `${root}/spans${carried}`, label: TRACES_TAB_LABELS.spans },
            { href: `${root}/logs${carried}`, label: TRACES_TAB_LABELS.logs },
          ]}
        />
      }
    />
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

/** A tab's list time window, as the summary card's time control: Today and the presets. */
export function ListTimeWindowMenu({
  timeWindow,
  onSearchChange,
}: {
  timeWindow: TimeWindow;
  /** Applies a new query string (the page owns navigation and its pending state). */
  onSearchChange: (next: SearchUpdate) => void;
}) {
  return (
    <TimeWindowMenu
      timeWindow={timeWindow}
      align="start"
      onToday={() =>
        onSearchChange((current) =>
          withSelectedDays(current, { from: timeWindow.today, to: timeWindow.today }),
        )
      }
      onSelect={(preset) => onSearchChange((current) => withRangePreset(current, preset))}
    />
  );
}

function Spacer() {
  return <span aria-hidden className="size-3.5" />;
}
