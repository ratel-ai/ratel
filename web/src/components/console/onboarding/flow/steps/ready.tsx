import { buttonVariants } from "@ratel/design-system/button-variants";
import { DotLoader } from "@ratel/design-system/dot-matrix";
import { LinkPending } from "@ratel/design-system/link-pending";
import { ChevronLeft, CircleCheck } from "lucide-react";
import Link from "next/link";
import { type FirstLook, firstLookLine } from "@/lib/console/onboarding/flow/first-look";
import type { ReadyRow } from "@/lib/console/onboarding/flow/ready";

/**
 * The closing screen of the first run: what is set, each as one row with a check mark, the first
 * run still awaited as a row that waits, where the first reading stands, and the way into the
 * project. The walk ends here instead of dropping the person on a page: they see that it is done
 * and what comes next. Quiet rows, no box, as the steps.
 */
export function ReadyPanel({
  title,
  rows,
  look,
}: {
  title: string;
  rows: readonly ReadyRow[];
  /** Null before the first trace, or when it cannot be read. */
  look: FirstLook | null;
}) {
  return (
    <section aria-labelledby="step-ready" className="flex flex-col gap-5">
      <h1
        id="step-ready"
        className="font-display text-2xl font-semibold tracking-tight text-balance text-fg"
      >
        {title}
      </h1>
      <ul className="flex flex-col gap-2.5">
        {rows.map((row) => (
          <li key={row.id} className="flex items-center gap-2.5 text-ui text-fg-muted">
            {row.state === "done" ? (
              <CircleCheck
                aria-hidden
                strokeWidth={1.75}
                className="size-4 shrink-0 text-success"
              />
            ) : (
              <DotLoader size="sm" />
            )}
            <span className="min-w-0 [overflow-wrap:anywhere]">{row.label}</span>
            {row.href ? (
              <Link
                href={row.href}
                className="shrink-0 text-fg-muted underline decoration-line-strong underline-offset-4 hover:text-fg"
              >
                {row.action}
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
      {look ? <p className="text-sm text-fg-subtle tabular-nums">{firstLookLine(look)}</p> : null}
    </section>
  );
}

/** Under the closing screen: Back to the last step, and the one way on, into the project. */
export function ReadyActions({ prevHref, projectHref }: { prevHref: string; projectHref: string }) {
  return (
    <div className="flex items-center gap-5">
      <Link
        href={prevHref}
        className="-ml-1 inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-ui text-fg-subtle transition-colors duration-120 hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
      >
        <ChevronLeft aria-hidden className="size-4" />
        Back
        <LinkPending reach="region" />
      </Link>
      <span aria-hidden className="flex-1" />
      <Link href={projectHref} className={buttonVariants({ variant: "primary" })}>
        Open your project
        <LinkPending reach="region" />
      </Link>
    </div>
  );
}
