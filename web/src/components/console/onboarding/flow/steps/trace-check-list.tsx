import { Circle, CircleCheck } from "lucide-react";
import Link from "next/link";
import { type FirstLook, firstLookLine } from "@/lib/console/onboarding/flow/first-look";
import type { TraceCheckItem } from "@/lib/console/onboarding/flow/trace-check";

/**
 * Under the first trace: what it lets Ratel read (`traceCheck`), then how far the project is from
 * its first reading (`firstLook`). What the trace carries is one row of names with a check mark;
 * only what it lacks gets a line, the one that says what to change. Quiet lines, no box: the step
 * is one surface.
 */
export function TraceCheckList({
  items,
  look,
  healthHref,
}: {
  items: readonly TraceCheckItem[];
  /** Null when it could not be read: the check still shows. */
  look: FirstLook | null;
  healthHref: string;
}) {
  const carried = items.filter((item) => item.ok);
  const missing = items.filter((item) => !item.ok);
  return (
    <div className="flex flex-col gap-3">
      {carried.length > 0 ? (
        <ul aria-label="In this trace" className="flex flex-wrap gap-x-4 gap-y-1.5">
          {carried.map((item) => (
            <li key={item.id} className="flex items-center gap-1.5 text-ui text-fg-muted">
              <CircleCheck
                aria-hidden
                strokeWidth={1.75}
                className="size-4 shrink-0 text-success"
              />
              {item.label}
            </li>
          ))}
        </ul>
      ) : null}
      {missing.length > 0 ? (
        <ul aria-label="Not in this trace" className="flex flex-col gap-2">
          {missing.map((item) => (
            <li key={item.id} className="flex items-start gap-1.5">
              <Circle
                aria-hidden
                strokeWidth={1.75}
                className="mt-px size-4 shrink-0 text-fg-faint"
              />
              <span className="flex min-w-0 flex-col">
                <span className="text-ui text-fg">{item.label}</span>
                {item.fix ? (
                  <span className="text-pretty text-xs text-fg-subtle">{item.fix}</span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {look ? (
        <p className="text-sm text-fg-subtle tabular-nums">
          {firstLookLine(look)}{" "}
          {look.kind === "ready" ? (
            <Link
              href={healthHref}
              className="text-fg-muted underline decoration-line-strong underline-offset-4 hover:text-fg"
            >
              Open Agent health
            </Link>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
