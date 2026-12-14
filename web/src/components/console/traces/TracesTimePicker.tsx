"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { Field, Input } from "@ratel/design-system/input";
import { Popover, PopoverContent, PopoverTrigger } from "@ratel/design-system/popover";
import { CalendarRange, Check, ChevronDown } from "lucide-react";
import { type FormEvent, useState } from "react";
import {
  fromUtcInput,
  isTraceToday,
  TRACE_QUICK_RANGES,
  TRACE_TODAY_LABEL,
  type TraceTimeWindow,
  toUtcInput,
  traceTimeWindowLabel,
  withExactRange,
  withQuickRange,
} from "@/lib/synthesis/traces/v2/time-range";
import { withSelectedDays } from "@/lib/synthesis/traces/v2/volume";
import type { SearchUpdate } from "./navigation";

/**
 * The one time control of every Traces tab (RTL-25): the quick ranges, Today, and any start and
 * end in UTC. Each choice writes `range`, `from` and `to`, which the tabs carry, and starts the
 * list again; the page resolves them into the one interval its summary, chart and list read.
 */
export function TracesTimePicker({
  timeWindow,
  onSearchChange,
}: {
  timeWindow: TraceTimeWindow;
  /** Applies a new query string (the page owns navigation and its pending state). */
  onSearchChange: (next: SearchUpdate) => void;
}) {
  const [open, setOpen] = useState(false);
  const label = traceTimeWindowLabel(timeWindow);
  const today = isTraceToday(timeWindow);
  const choose = (next: SearchUpdate) => {
    setOpen(false);
    onSearchChange(next);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={<Button variant="secondary" size="sm" aria-label={`Time window: ${label}`} />}
        data-traces-time-picker
      >
        <CalendarRange className="size-3.5 text-fg-subtle" aria-hidden />
        <span className="tabular-nums">{label}</span>
        <ChevronDown className="size-3.5 text-fg-subtle" aria-hidden />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        title="Time window"
        className="flex w-[min(20rem,calc(100vw-2rem))] flex-col gap-3"
      >
        <div role="group" aria-label="Quick ranges" className="flex flex-col">
          <QuickRange
            label={TRACE_TODAY_LABEL}
            current={today}
            onChoose={() =>
              choose((current) =>
                withSelectedDays(current, { from: timeWindow.today, to: timeWindow.today }),
              )
            }
          />
          {TRACE_QUICK_RANGES.map((range) => (
            <QuickRange
              key={range.id}
              label={range.label}
              current={range.id === timeWindow.preset}
              onChoose={() => choose((current) => withQuickRange(current, range.id))}
            />
          ))}
        </div>
        <CustomRange
          timeWindow={timeWindow}
          onApply={(since, until) => choose((current) => withExactRange(current, since, until))}
        />
      </PopoverContent>
    </Popover>
  );
}

function QuickRange({
  label,
  current,
  onChoose,
}: {
  label: string;
  current: boolean;
  onChoose: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={current}
      onClick={onChoose}
      className={cn(
        "flex h-8 items-center gap-2 rounded-md px-2 text-left text-ui text-fg outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus",
        current && "font-medium",
      )}
    >
      {current ? (
        <Check className="size-3.5 shrink-0" aria-hidden />
      ) : (
        <span aria-hidden className="size-3.5 shrink-0" />
      )}
      {label}
    </button>
  );
}

/** Any two instants, entered and read in UTC: the start is in, the end is out. */
function CustomRange({
  timeWindow,
  onApply,
}: {
  timeWindow: TraceTimeWindow;
  onApply: (since: Date, until: Date) => void;
}) {
  const [start, setStart] = useState(() => toUtcInput(new Date(timeWindow.since)));
  const [end, setEnd] = useState(() => toUtcInput(new Date(timeWindow.until)));
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const since = fromUtcInput(start);
    const until = fromUtcInput(end);
    if (!since || !until) return setError("Enter a date and a time for both.");
    if (until.getTime() <= since.getTime()) return setError("The end must be after the start.");
    setError(null);
    onApply(since, until);
  };
  return (
    <form
      onSubmit={submit}
      aria-label="Custom range"
      className="flex flex-col gap-2 border-t border-line pt-3"
    >
      <p className="text-xs text-fg-subtle">Custom range, in UTC. The end is not included.</p>
      <Field label="Start">
        {(control) => (
          <Input
            {...control}
            aria-invalid={error ? true : undefined}
            type="datetime-local"
            value={start}
            onChange={(event) => setStart(event.target.value)}
          />
        )}
      </Field>
      <Field label="End">
        {(control) => (
          <Input
            {...control}
            aria-invalid={error ? true : undefined}
            type="datetime-local"
            value={end}
            onChange={(event) => setEnd(event.target.value)}
          />
        )}
      </Field>
      <p role="alert" className="min-h-4 text-xs text-danger">
        {error}
      </p>
      <Button type="submit" variant="primary" size="sm" className="self-end">
        Apply
      </Button>
    </form>
  );
}
