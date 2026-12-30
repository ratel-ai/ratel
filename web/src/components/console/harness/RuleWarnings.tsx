import { Callout } from "@ratel/design-system/states";
import Link from "next/link";
import { fmtPercent } from "@/lib/views/harness/percent";
import type { RuleWarning } from "@/lib/views/harness/rule-rates";

/** The rules that pass too few live tasks, each with its rate and the way to change it. */
export function LowRules({ low }: { low: NonNullable<RuleWarning["low"]> }) {
  return (
    <Callout tone="warning" title={low.title}>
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
    </Callout>
  );
}
