import { cn } from "@ratel/design-system/cn";
import type { ReactNode } from "react";
import type { BudgetMeter } from "@/lib/agents/usage/meter";

const SEGMENTS = 40;

/**
 * The agent's weekly budget as a meter, on the Overview: a title and the reset
 * day, a bar of segments with the share used, and the edition's upsell under it.
 */
export function AgentBudgetMeter({ meter, upsell }: { meter: BudgetMeter; upsell?: ReactNode }) {
  const filled = Math.max(1, Math.round((meter.percent / 100) * SEGMENTS));
  return (
    <section
      aria-label={meter.title}
      className="rounded-lg border border-line bg-raised/60 px-4 pt-3 pb-3.5"
    >
      <div className="flex items-baseline justify-between gap-4 text-ui">
        <span className="font-medium text-fg">{meter.title}</span>
        {meter.resets ? <span className="text-fg-subtle tabular-nums">{meter.resets}</span> : null}
      </div>
      <div className="mt-2.5 flex items-center gap-3">
        <meter
          className="sr-only"
          aria-label={`${meter.title} used`}
          min={0}
          max={100}
          value={meter.percent}
        />
        <div aria-hidden className="flex h-2.5 min-w-0 flex-1 gap-[3px]">
          {Array.from({ length: SEGMENTS }, (_, index) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: the segments never move.
              key={index}
              className={cn(
                "h-full flex-1 rounded-[2px]",
                index < filled ? (meter.tone === "danger" ? "bg-danger" : "bg-warning") : "bg-line",
              )}
            />
          ))}
        </div>
        <span
          className={cn(
            "shrink-0 font-mono text-ui tabular-nums",
            meter.tone === "danger" ? "text-danger" : "text-fg",
          )}
        >
          {meter.status}
        </span>
      </div>
      {/* A note that the person closed draws nothing: its place goes with it. */}
      <div className="mt-2.5 empty:hidden [&_p]:text-xs">{upsell}</div>
    </section>
  );
}
