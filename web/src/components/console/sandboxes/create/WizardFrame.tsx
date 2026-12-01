import { cn } from "@ratel/design-system/cn";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import type { wizardTrail } from "@/lib/console/sandboxes/create-wizard";

/**
 * One step of the `Create simulated agent` wizard: the trail of the four steps, one title, at most
 * one line of text, the step's body, and a footer with the one main button on the right.
 */
export function WizardFrame({
  trail,
  title,
  line,
  children,
  footer,
}: {
  trail: ReturnType<typeof wizardTrail>;
  title: string;
  /** At most one line under the title. */
  line?: ReactNode;
  children?: ReactNode;
  /** Secondary actions, then the main button last. */
  footer?: ReactNode;
}) {
  return (
    <div className="mx-auto flex w-full max-w-[42rem] flex-col gap-6 px-6 py-10">
      <nav aria-label="Steps" className="border-t border-line pt-4">
        <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-ui">
          {trail.map((item, index) => (
            <li key={item.step} className="flex items-center gap-2">
              {index > 0 ? <ChevronRight aria-hidden className="size-3.5 text-fg-faint" /> : null}
              {item.href ? (
                <Link
                  href={item.href}
                  className="rounded-md text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
                >
                  {item.label}
                </Link>
              ) : (
                <span
                  aria-current={item.state === "current" ? "step" : undefined}
                  className={cn(item.state === "current" ? "font-medium text-fg" : "text-fg-faint")}
                >
                  {item.label}
                </span>
              )}
            </li>
          ))}
        </ol>
      </nav>
      <header className="flex flex-col gap-1.5">
        <h2 className="text-xl font-semibold tracking-tight text-fg">{title}</h2>
        {line ? <p className="text-sm text-fg-muted">{line}</p> : null}
      </header>
      {children}
      {footer ? (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
          {footer}
        </div>
      ) : null}
    </div>
  );
}
