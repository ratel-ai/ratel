import { DotMeter } from "@ratel/design-system/dot-matrix";
import Link from "next/link";
import type { CostSplit } from "@/lib/ingest/cost-split";
import { fmtCount } from "@/lib/platform/format";
import { formatSharePercent } from "@/lib/readings/trace-signals/claims";
import { costLabel } from "@/lib/synthesis/traces/v2/cost-label";
import { formatMoney } from "@/lib/synthesis/traces/v2/format";
import { type SpendPart, spendParts, spendTotal } from "@/lib/views/home/spend-parts";

/**
 * What the Spend stat paid for: cache writes, cache reads, the rest of the input and the output.
 * The parts add up to the stat. The model calls with no price are outside it, and say so with the
 * way to set one. Also drawn by the `show` card (mcp-apps/views/show).
 */
export function SpendBreakdown({
  split,
  unpricedCalls,
  settingsHref,
}: {
  split: CostSplit;
  unpricedCalls: number;
  /** Where Model pricing is. */
  settingsHref: string;
}) {
  const total = spendTotal(split);
  if (total <= 0 && unpricedCalls === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-fg-muted">
        <span className="font-medium text-fg tabular-nums">{costLabel(total, unpricedCalls)}</span>
        {total > 0 ? " spent on model calls." : null}
      </p>
      {total > 0 ? (
        <ul className="flex flex-col gap-3">
          {spendParts(split).map((part) => (
            <Part key={part.key} part={part} />
          ))}
        </ul>
      ) : null}
      {unpricedCalls > 0 ? (
        <p className="text-xs text-pretty text-fg-muted">
          <span className="tabular-nums">{fmtCount(unpricedCalls)}</span> model{" "}
          {unpricedCalls === 1 ? "call has" : "calls have"} no price, so{" "}
          {unpricedCalls === 1 ? "its" : "their"} cost is not counted.{" "}
          <Link
            href={settingsHref}
            className="text-fg underline decoration-line-strong underline-offset-4 hover:decoration-fg"
          >
            Set it in Settings › Model pricing
          </Link>
        </p>
      ) : null}
    </div>
  );
}

function Part({ part: { key, label, usd, share } }: { part: SpendPart }) {
  return (
    <li className="grid grid-cols-[6.5rem_minmax(0,1fr)_4.5rem_2.75rem] items-center gap-x-3 gap-y-1">
      <span className="truncate text-ui font-medium text-fg">{label}</span>
      {usd === null ? (
        <span className="col-start-2 col-end-5 text-right text-xs text-fg-subtle">
          not reported
        </span>
      ) : (
        <>
          <DotMeter
            value={share ?? 0}
            cells={36}
            tone="neutral"
            label={`${label}: share of spend`}
          />
          <span className="text-right text-xs text-fg-subtle tabular-nums">{formatMoney(usd)}</span>
          <span className="text-right text-ui font-medium text-fg tabular-nums">
            {share === null ? null : formatSharePercent(share)}
          </span>
        </>
      )}
      {key === "unsplit" ? (
        <p className="col-start-2 col-end-5 text-xs text-fg-muted">
          Cost sent with calls whose model has no price here, or that reported no tokens.
        </p>
      ) : null}
    </li>
  );
}
