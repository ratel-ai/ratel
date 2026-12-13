import { cn } from "@ratel/design-system/cn";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import {
  type CycleKey,
  type CycleNumbers,
  cardsHeadline,
  cycleSteps,
} from "@/lib/views/home/cards-top";

/**
 * The Overview's top with `consoleRevamp` (FCI-42): the headline in card words with the way to
 * the agent on its right, then the cycle row (Runs read, Problems found, Waiting for you,
 * Shipped). The card stack follows it, unchanged. The cycle row is one line of about 40 px when
 * it has room (576 px and up, a container query: the block can sit in a narrow grid cell), and a
 * 2 by 2 grid on a phone.
 */
export function CardsTop({
  window,
  cycle,
  ask,
  className,
}: {
  window: number;
  cycle: CycleNumbers;
  /** The way to the agent ("Ask the agent ⌘E"), on the headline's right. */
  ask?: ReactNode;
  className?: string;
}) {
  const { title, line } = cardsHeadline({ waiting: cycle.waiting, window });
  return (
    <div className={cn("@container flex flex-col gap-4", className)} data-overview-cards-top="">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="text-lg font-semibold text-fg">{title}</h2>
          <p className="text-ui text-fg-muted">{line}</p>
        </div>
        {ask ? <div className="shrink-0">{ask}</div> : null}
      </div>
      <CycleRow cycle={cycle} />
    </div>
  );
}

/** One line when there is room, else a 2 by 2 grid; arrows between the steps on one line only. */
function CycleRow({ cycle }: { cycle: CycleNumbers }) {
  const steps = cycleSteps(cycle);
  return (
    <ol
      aria-label="This window, from runs to shipped cards"
      className="grid grid-cols-2 gap-x-4 gap-y-3 border-line border-y py-3 @xl:flex @xl:h-10 @xl:items-center @xl:gap-0 @xl:py-0"
      data-overview-cycle=""
    >
      {steps.map((step, index) => (
        <li key={step.key} className="flex items-center @xl:flex-1">
          {/* In the grid the number goes under its label; on one line, beside it. */}
          <span className="flex min-w-0 flex-col gap-0.5 @xl:flex-row @xl:items-center @xl:gap-2">
            <span className="flex min-w-0 items-center gap-2">
              <CycleMark kind={step.key} />
              <span className="text-[13px] leading-4 text-fg-muted @xl:whitespace-nowrap">
                {step.label}
              </span>
            </span>
            <span className="pl-5 text-[16px] leading-5 font-medium text-fg tabular-nums @xl:pl-0">
              {step.value}
            </span>
          </span>
          {index < steps.length - 1 ? (
            <ChevronRight
              aria-hidden
              className="mx-auto hidden size-3.5 shrink-0 text-fg-faint @xl:block"
            />
          ) : null}
        </li>
      ))}
    </ol>
  );
}

/**
 * Each step's small pixel mark: a few square dots on a 4 by 4 grid, in the brand's dot-matrix
 * style. What waits wears the accent; the rest stay quiet.
 */
const MARK_DOTS: Readonly<Record<CycleKey, readonly (readonly [number, number])[]>> = {
  // A ring: the runs Ratel read.
  runs: [
    [1, 0],
    [2, 0],
    [0, 1],
    [3, 1],
    [0, 2],
    [3, 2],
    [1, 3],
    [2, 3],
  ],
  // A cross: what goes wrong.
  problems: [
    [0, 0],
    [3, 0],
    [1, 1],
    [2, 1],
    [1, 2],
    [2, 2],
    [0, 3],
    [3, 3],
  ],
  // A spark: what waits for a decision.
  waiting: [
    [1, 0],
    [2, 0],
    [0, 1],
    [1, 1],
    [2, 1],
    [3, 1],
    [1, 2],
    [2, 2],
    [1, 3],
    [2, 3],
  ],
  // Rising steps: what shipped.
  shipped: [
    [3, 0],
    [2, 1],
    [3, 1],
    [1, 2],
    [2, 2],
    [3, 2],
    [0, 3],
    [1, 3],
    [2, 3],
    [3, 3],
  ],
};

function CycleMark({ kind }: { kind: CycleKey }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 8 8"
      className={cn("size-3 shrink-0", kind === "waiting" ? "text-accent" : "text-fg-subtle")}
    >
      {MARK_DOTS[kind].map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x * 2} y={y * 2} width="1.5" height="1.5" fill="currentColor" />
      ))}
    </svg>
  );
}
