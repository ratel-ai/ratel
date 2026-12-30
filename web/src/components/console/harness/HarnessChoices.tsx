import { StatusDot } from "@ratel/design-system/badge";
import { cn } from "@ratel/design-system/cn";
import Link from "next/link";
import type { PartChoice } from "@/lib/views/harness/home-model";
import type { CandidateKind } from "@/lib/views/harness/types";

/** The two parts that a run can train, each with its score and its state in one line. */
export function HarnessChoices({
  choices,
  current,
}: {
  choices: readonly PartChoice[];
  current: CandidateKind | null;
}) {
  return (
    <nav aria-label="Parts of the agent" className="grid gap-2 sm:grid-cols-2" data-choices="">
      {choices.map(({ part, title, href, score, state }) => {
        const active = part === current;
        return (
          <Link
            key={part}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 rounded-lg border px-4 py-2.5 text-ui outline-none transition-colors duration-120 focus-visible:ring-2 focus-visible:ring-focus",
              active
                ? "border-line-active bg-selected"
                : "border-line bg-raised hover:border-line-strong hover:bg-hover",
            )}
          >
            <span className="text-sm font-semibold text-fg">{title}</span>
            {score ? (
              <span className="text-fg tabular-nums">
                {score.before} <span aria-hidden>→</span>
                <span className="sr-only">to</span> {score.after}
              </span>
            ) : null}
            <StatusDot tone={state.tone} label={state.label} />
          </Link>
        );
      })}
    </nav>
  );
}
