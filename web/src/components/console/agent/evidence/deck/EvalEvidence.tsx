import { cn } from "@ratel/design-system/cn";
import type { CardEvidenceData } from "@/lib/views/home/card-evidence";
import { Hero, LABEL, LINE_TEXT, Swell } from "./frame";

/** The evidence that is one run of an eval: how many cases pass, each scorer, and each case. */

const SCORERS = 4;
/** More cases than this are only a number: under one or two scorers, and under more of them. */
const SQUARES = { few: 160, many: 40 };

export function EvalEvidence({
  data: { counts, unit, running, scorers },
}: {
  data: Extract<CardEvidenceData, { kind: "eval" }>;
}) {
  const { pass, fail, invalid } = counts;
  const total = pass + fail;
  const units = `${unit}${total === 1 ? "" : "s"}`;
  const shown = scorers.slice(0, SCORERS);
  const more = scorers.length - shown.length;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-7">
      <Hero
        figure={String(pass)}
        what={`of ${total} ${units} ${pass === 1 && total === 1 ? "passes" : "pass"}${running ? " so far" : ""}`}
        detail={[
          `${fail} failed`,
          ...(invalid > 0 ? [`${invalid} more gave no valid result`] : []),
        ].join(", ")}
      />
      {shown.length > 0 ? (
        <ul aria-label="Scorers" className="flex shrink-0 flex-col gap-4">
          {shown.map((scorer) => (
            <li key={scorer.name} className="flex flex-col gap-1.5">
              <span className={cn("flex items-baseline justify-between gap-6", LINE_TEXT)}>
                <span className="min-w-0 truncate text-fg" title={scorer.name}>
                  {scorer.name}
                </span>
                {scorer.rated > 0 ? (
                  <span className="shrink-0 text-fg-subtle tabular-nums">
                    <span className="font-medium text-fg">{scorer.pass}</span> of {scorer.rated}
                  </span>
                ) : (
                  <span className="shrink-0 text-fg-subtle">Not scored</span>
                )}
              </span>
              <span aria-hidden className="flex h-2.5 overflow-clip rounded-full bg-mark-track">
                <span
                  className="rounded-r-[4px] bg-accent"
                  style={{
                    width: `${scorer.rated > 0 ? (scorer.pass / scorer.rated) * 100 : 0}%`,
                  }}
                />
              </span>
            </li>
          ))}
          {more > 0 ? (
            <li className="text-ui text-fg-subtle">
              and {more} more {more === 1 ? "scorer" : "scorers"}
            </li>
          ) : null}
        </ul>
      ) : null}
      {total > 0 && total <= (shown.length > 2 ? SQUARES.many : SQUARES.few) ? (
        // Only where there is room under the scorers: the numbers over it say the same.
        <div
          aria-hidden
          className={cn(
            "mt-auto flex flex-col gap-4",
            shown.length > 2 && "[@container_stage_(height<560px)]:hidden",
          )}
        >
          <Swell className="mb-1" />
          <p className={cn("flex gap-6", LABEL)}>
            {pass > 0 ? <Name className="bg-accent">Passed</Name> : null}
            {fail > 0 ? <Name className="bg-accent-mark">Failed</Name> : null}
          </p>
          <Squares pass={pass} total={total} />
        </div>
      ) : null}
    </div>
  );
}

function Name({ className, children }: { className: string; children: string }) {
  return (
    <span className="flex items-center gap-2">
      <span className={cn("size-2.5 rounded-[2px]", className)} />
      {children}
    </span>
  );
}

function Squares({ pass, total }: { pass: number; total: number }) {
  const size = total <= 40 ? "size-6 rounded-[4px]" : "size-3.5 rounded-[3px]";
  return (
    <div className="flex flex-wrap gap-1.5">
      {Array.from({ length: total }, (_, index) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: a square is its place.
          key={index}
          className={cn(size, index < pass ? "bg-accent/85" : "bg-accent-mark")}
        />
      ))}
    </div>
  );
}
