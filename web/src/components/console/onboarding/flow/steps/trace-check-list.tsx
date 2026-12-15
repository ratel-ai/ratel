import { cn } from "@ratel/design-system/cn";
import { Circle, CircleCheck } from "lucide-react";
import Link from "next/link";
import { type FirstLook, firstLookLine } from "@/lib/console/onboarding/flow/first-look";
import type { TraceCheckItem } from "@/lib/console/onboarding/flow/trace-check";

/**
 * Under the first trace: what it lets Ratel read, line by line (`traceCheck`), then how far the
 * project is from its first reading (`firstLook`). A line that is not there says what to change
 * and what that adds. Quiet lines, no box: the step is one surface.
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
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs font-medium text-fg-subtle">What this trace lets me read</p>
      <ul className="flex flex-col gap-2.5">
        {items.map((item) => {
          const Icon = item.ok ? CircleCheck : Circle;
          return (
            <li key={item.id} className="flex items-start gap-2">
              <Icon
                aria-hidden
                strokeWidth={1.75}
                className={cn("mt-px size-4 shrink-0", item.ok ? "text-success" : "text-fg-faint")}
              />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-ui font-medium text-fg">
                  {item.label}
                  <span className="sr-only">{item.ok ? ": yes" : ": not yet"}</span>
                </span>
                <span className="text-pretty text-xs text-fg-subtle">{item.detail}</span>
              </span>
            </li>
          );
        })}
      </ul>
      {look ? (
        <p className="border-t border-line pt-3 text-pretty text-sm text-fg-subtle">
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
