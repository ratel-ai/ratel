import type { CostSplit } from "@/lib/ingest/cost-split";

/** One part of the spend, as the Spend panel and the `show` card list it. A leaf, so an MCP App view can import it. */
export interface SpendPart {
  key: "cacheWrite" | "cacheRead" | "uncachedInput" | "output" | "unsplit";
  label: string;
  /** Null when no call reported it: "not reported", never $0. */
  usd: number | null;
  /** 0 to 1, of the whole spend; null for a part with no figure, or with no spend. */
  share: number | null;
}

/** The parts of the spend, in a fixed order. The cost outside the split has a row only when there is some. */
export function spendParts(split: CostSplit): SpendPart[] {
  const total = spendTotal(split);
  const part = (key: SpendPart["key"], label: string, usd: number | null): SpendPart => ({
    key,
    label,
    usd,
    share: usd === null || total <= 0 ? null : usd / total,
  });
  return [
    part("cacheWrite", "Cache writes", split.cacheWriteCost),
    part("cacheRead", "Cache reads", split.cacheReadCost),
    part("uncachedInput", "Uncached input", split.uncachedInputCost),
    part("output", "Output", split.outputCost),
    ...(split.unsplitCost > 0 ? [part("unsplit", "Not split", split.unsplitCost)] : []),
  ];
}

export function spendTotal(split: CostSplit): number {
  return (
    (split.cacheReadCost ?? 0) +
    (split.cacheWriteCost ?? 0) +
    split.uncachedInputCost +
    split.outputCost +
    split.unsplitCost
  );
}
