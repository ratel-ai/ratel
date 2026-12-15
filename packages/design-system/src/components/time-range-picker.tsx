"use client";

import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Clock } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { cn } from "../cn";
import { Button, IconButton } from "./button";
import { addMonths, dayInput, endDayOf, monthGrid, monthLabel, withDay } from "./calendar-model";
import { Input } from "./input";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

/** A quick range of the list: a key the caller knows it by, its name, and a short hint. */
export interface TimeRangeQuick {
  key: string;
  label: string;
  /** Shown beside the name, quietly: its From and To (`now-6h to now`). */
  hint?: string;
}

export interface TimeRangePickerProps {
  /** The range in words, on the button: "Last 6 hours". */
  label: string;
  /** The exact instants, on the button's tooltip. */
  detail?: string;
  /** The time zone every time is read and shown in; it says so on the button and in the popover. */
  timeZone?: string;
  /** The From and To fields as they open: relative expressions or absolute times. */
  from: string;
  to: string;
  quickRanges: readonly TimeRangeQuick[];
  /** The quick range the current range is, if any. */
  selectedKey?: string | null;
  /** Narrows the quick ranges to a search; the caller knows what a range matches. */
  searchQuickRanges?: (text: string) => readonly TimeRangeQuick[];
  onQuickRange: (key: string) => void;
  /** Applies a From and a To; returns why they cannot be applied, or null when they were. */
  onApply: (from: string, to: string) => string | null;
  /** The button's name for the agent's page tools (`data-agent-anchor`). */
  anchor?: string;
  className?: string;
}

/**
 * A Grafana-style time range picker (RTL-25): a button with a clock and the range, and an
 * anchored popover with a From and a To (each a relative expression such as `now-6h`, or an
 * absolute time, with a calendar), Apply, and the searchable quick ranges beside them. Every
 * time is in one time zone, which the button and the popover name. On a narrow screen the two
 * columns stack. The caller owns what a range means: it parses, validates and applies.
 */
export function TimeRangePicker({
  label,
  detail,
  timeZone = "UTC",
  from,
  to,
  quickRanges,
  selectedKey = null,
  searchQuickRanges,
  onQuickRange,
  onApply,
  anchor,
  className,
}: TimeRangePickerProps) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            variant="secondary"
            size="sm"
            aria-label={`Time range: ${label}, ${timeZone}`}
            title={detail}
            data-agent-anchor={anchor}
            className={cn("max-w-full", className)}
          />
        }
        data-time-range-picker
      >
        <Clock className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
        <span className="truncate tabular-nums">{label}</span>
        <span className="shrink-0 text-xs text-fg-subtle" aria-hidden>
          {timeZone}
        </span>
        <ChevronDown className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        title="Time range"
        className="w-[min(40rem,calc(100vw-1.5rem))] max-md:max-h-[80vh] max-md:overflow-y-auto"
      >
        {/* Mounted only while open, so the fields start from the current range each time. */}
        <PickerBody
          key={`${from}|${to}`}
          timeZone={timeZone}
          from={from}
          to={to}
          quickRanges={quickRanges}
          selectedKey={selectedKey}
          searchQuickRanges={searchQuickRanges}
          onQuickRange={(key) => {
            setOpen(false);
            onQuickRange(key);
          }}
          onApply={(nextFrom, nextTo) => {
            const error = onApply(nextFrom, nextTo);
            if (!error) setOpen(false);
            return error;
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function PickerBody({
  timeZone,
  from: initialFrom,
  to: initialTo,
  quickRanges,
  selectedKey,
  searchQuickRanges,
  onQuickRange,
  onApply,
}: Pick<
  TimeRangePickerProps,
  "timeZone" | "from" | "to" | "quickRanges" | "selectedKey" | "searchQuickRanges" | "onApply"
> & { onQuickRange: (key: string) => void }) {
  const id = useId();
  const [from, setFrom] = useState(initialFrom);
  const [to, setTo] = useState(initialTo);
  const [error, setError] = useState<string | null>(null);
  const [calendar, setCalendar] = useState<"from" | "to" | null>(null);
  const [search, setSearch] = useState("");
  const shown = searchQuickRanges
    ? searchQuickRanges(search)
    : quickRanges.filter((range) => range.label.toLowerCase().includes(search.toLowerCase()));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setError(onApply(from, to));
  };
  return (
    <div className="flex flex-col gap-4 md:flex-row md:gap-5">
      <form
        onSubmit={submit}
        aria-label="Absolute or relative time range"
        className="flex min-w-0 flex-1 flex-col gap-3"
      >
        <TimeField
          id={`${id}-from`}
          label="From"
          value={from}
          onChange={setFrom}
          calendarOpen={calendar === "from"}
          onToggleCalendar={() => setCalendar(calendar === "from" ? null : "from")}
          invalid={error !== null}
          describedBy={`${id}-note`}
        />
        <TimeField
          id={`${id}-to`}
          label="To"
          value={to}
          onChange={setTo}
          calendarOpen={calendar === "to"}
          onToggleCalendar={() => setCalendar(calendar === "to" ? null : "to")}
          invalid={error !== null}
          describedBy={`${id}-note`}
        />
        {calendar ? (
          <Calendar
            picked={calendar === "from" ? dayInput(from) : endDayOf(to)}
            onPick={(day) => {
              if (calendar === "from") setFrom(withDay(from, day));
              else setTo(withDay(to, day, { end: true }));
              setCalendar(null);
            }}
          />
        ) : null}
        <p id={`${id}-note`} className="text-xs text-fg-subtle">
          A time such as <code className="font-mono">2026-12-09 06:00</code>, or one relative to
          now: <code className="font-mono">now-6h</code>, <code className="font-mono">now/d</code>.
          The end is not included.
        </p>
        <p role="alert" className="min-h-4 text-xs text-danger">
          {error}
        </p>
        <div className="flex items-center justify-between gap-3">
          <span className="text-xs text-fg-subtle" data-time-zone>
            Time zone: {timeZone}
          </span>
          <Button type="submit" variant="primary" size="sm">
            Apply time range
          </Button>
        </div>
      </form>
      <div className="flex min-w-0 flex-col gap-2 border-line max-md:border-t max-md:pt-3 md:w-56 md:border-l md:pl-5">
        <Input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search quick ranges"
          aria-label="Search quick ranges"
        />
        <ul aria-label="Quick ranges" className="flex max-h-72 flex-col overflow-y-auto">
          {shown.map((range) => {
            const current = range.key === selectedKey;
            return (
              <li key={range.key}>
                <button
                  type="button"
                  aria-pressed={current}
                  title={range.hint}
                  onClick={() => onQuickRange(range.key)}
                  className={cn(
                    "flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-ui text-fg outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus",
                    current && "bg-selected font-medium",
                  )}
                >
                  {current ? (
                    <Check className="size-3.5 shrink-0" aria-hidden />
                  ) : (
                    <span aria-hidden className="size-3.5 shrink-0" />
                  )}
                  <span className="truncate">{range.label}</span>
                </button>
              </li>
            );
          })}
          {shown.length === 0 ? (
            <li className="px-2 py-1.5 text-ui text-fg-subtle">No quick range matches.</li>
          ) : null}
        </ul>
      </div>
    </div>
  );
}

function TimeField({
  id,
  label,
  value,
  onChange,
  calendarOpen,
  onToggleCalendar,
  invalid,
  describedBy,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  calendarOpen: boolean;
  onToggleCalendar: () => void;
  invalid: boolean;
  describedBy: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-ui font-medium text-fg">
        {label}
      </label>
      <div className="flex gap-1.5">
        <Input
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          spellCheck={false}
          autoComplete="off"
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className="font-mono"
        />
        <IconButton
          label={`${calendarOpen ? "Close" : "Open"} the calendar for ${label}`}
          size="icon"
          icon={<CalendarDays />}
          aria-expanded={calendarOpen}
          onClick={onToggleCalendar}
        />
      </div>
    </div>
  );
}

/** A month in UTC; the arrow keys move between days, Enter or a click picks one. */
function Calendar({ picked, onPick }: { picked: string | null; onPick: (day: string) => void }) {
  const [month, setMonth] = useState(() => (picked ?? new Date().toISOString()).slice(0, 7));
  // The day the arrow keys moved to: focused once it is drawn (it may be in the next month).
  const [focusDay, setFocusDay] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusDay)
      (
        grid.current?.querySelector(`[data-day="${focusDay}"]`) as HTMLButtonElement | null
      )?.focus();
  }, [focusDay]);
  const weeks = monthGrid(month);
  // Arrow keys move between days. Listened to on the calendar itself: the popover handles arrow
  // keys above it and stops them before React sees them.
  useEffect(() => {
    const node = grid.current;
    if (!node) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      const day = (event.target as HTMLElement | null)?.dataset?.day;
      const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
      if (!day || !step) return;
      event.preventDefault();
      event.stopPropagation();
      const next = new Date(Date.parse(`${day}T00:00:00Z`) + step * 86_400_000)
        .toISOString()
        .slice(0, 10);
      setMonth(next.slice(0, 7));
      setFocusDay(next);
    };
    node.addEventListener("keydown", onKey);
    return () => node.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div ref={grid} data-calendar className="flex flex-col gap-2 rounded-lg border border-line p-2">
      <div className="flex items-center justify-between">
        <IconButton
          label="Previous month"
          size="icon-sm"
          icon={<ChevronLeft />}
          onClick={() => setMonth(addMonths(month, -1))}
        />
        <span className="text-ui font-medium text-fg" aria-live="polite">
          {monthLabel(month)}
        </span>
        <IconButton
          label="Next month"
          size="icon-sm"
          icon={<ChevronRight />}
          onClick={() => setMonth(addMonths(month, 1))}
        />
      </div>
      <table className="w-full table-fixed text-center text-xs" aria-label={monthLabel(month)}>
        <thead>
          <tr className="text-fg-subtle">
            {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((day) => (
              <th key={day} scope="col" className="py-1 font-normal">
                {day}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]?.day}>
              {week.map(({ day, inMonth }) => (
                <td key={day} className="p-0.5">
                  <button
                    type="button"
                    data-day={day}
                    aria-label={day}
                    aria-pressed={day === picked}
                    onClick={() => onPick(day)}
                    className={cn(
                      "h-7 w-full rounded-md tabular-nums outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus",
                      inMonth ? "text-fg" : "text-fg-faint",
                      day === picked && "bg-accent font-medium text-accent-fg hover:bg-accent",
                    )}
                  >
                    {Number(day.slice(8))}
                  </button>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
