import { Dialog, DialogContent, DialogTrigger } from "@ratel/design-system/dialog";
import { Callout } from "@ratel/design-system/states";
import Link from "next/link";
import { fmtPercent } from "@/lib/views/harness/percent";
import type { RuleWarning } from "@/lib/views/harness/rule-rates";

type LowRulesProps = { low: NonNullable<RuleWarning["low"]> };

/** The rules that pass too few live tasks, for the person who turns a part on. */
export function LowRules({ low }: LowRulesProps) {
  return (
    <Callout tone="warning" title={low.title}>
      <LowRulesList low={low} />
    </Callout>
  );
}

/**
 * The same on the page: one line that opens the details. It is the last child of a column with `gap-3`:
 * its margins take back its height and that gap, so the result keeps its place.
 */
export function LowRulesLine({ low }: LowRulesProps) {
  return (
    <Dialog>
      <DialogTrigger
        data-low-rules=""
        className="-mt-2 -mb-6 h-5 max-w-full self-start truncate rounded-md text-ui text-warning underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-focus"
      >
        {low.title}
      </DialogTrigger>
      <DialogContent title={low.title} className="w-[min(36rem,calc(100vw-2rem))]">
        <div className="text-ui text-fg-muted">
          <LowRulesList low={low} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

function LowRulesList({ low }: LowRulesProps) {
  return (
    <>
      <p>{low.why}</p>
      <ul className="mt-2 flex flex-col gap-1">
        {low.rules.map(({ id, name, href, scored, passRate }) => (
          <li key={id} className="flex flex-wrap items-baseline gap-x-2">
            <Link
              href={href}
              className="min-w-0 rounded-md font-medium text-fg underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-focus"
            >
              {name}
            </Link>
            <span className="tabular-nums">
              passes {fmtPercent(passRate)} of {scored} scored tasks
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
