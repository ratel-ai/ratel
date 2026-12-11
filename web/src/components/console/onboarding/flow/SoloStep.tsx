import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

/** Prototype: only the current step on screen, its title the one heading. */
export type SoloStyle = "top" | "below" | "bare";

export function isSoloStyle(value: unknown): value is SoloStyle {
  return value === "top" || value === "below" || value === "bare";
}

/** The step's own title is the page's heading: a size up from the frame's. */
const TITLE = "[&>section>header>h2]:text-2xl [&>section>header>h2]:font-bold";

/** A card with no border: one soft shadow on the raised surface, and room around the content. */
const SOFT_CARD =
  "card-enter sm:rounded-2xl sm:bg-raised sm:p-10 sm:shadow-[0_32px_80px_-40px_color-mix(in_srgb,var(--ds-shadow-ink,black)_95%,transparent)]";

function Count({ index, total }: { index: number; total: number }) {
  return (
    <span className="shrink-0 text-xs whitespace-nowrap text-fg-faint tabular-nums">
      {index} / {total}
    </span>
  );
}

export function SoloStep({
  style,
  projectName,
  dashboardHref,
  index,
  total,
  prevHref,
  nextHref,
  panel,
  actions,
}: {
  style: SoloStyle;
  projectName: string;
  dashboardHref: string;
  /** 1-based place of the step among the shown ones. */
  index: number;
  total: number;
  prevHref: string | null;
  nextHref: string | null;
  panel: ReactNode;
  actions: ReactNode;
}) {
  const body = (
    <div className="flex min-w-0 flex-col gap-8">
      <div className={cn(TITLE, style === "below" && "[&>section>header>h2]:pr-10")}>{panel}</div>
      {actions}
    </div>
  );

  if (style === "top") {
    return (
      <div className="mx-auto w-full max-w-xl">
        <div className="mb-6 flex items-baseline justify-between gap-4 sm:mb-3 sm:px-1">
          <Link
            href={dashboardHref}
            className="min-w-0 truncate text-xs text-fg-subtle transition-colors duration-120 hover:text-fg"
          >
            {projectName}
          </Link>
          <Count index={index} total={total} />
        </div>
        <div className={SOFT_CARD}>{body}</div>
      </div>
    );
  }

  if (style === "below") {
    return (
      <div className="mx-auto w-full max-w-xl">
        <div className={cn(SOFT_CARD, "relative")}>
          <Link
            href={dashboardHref}
            aria-label="Close setup"
            title="Close setup"
            className={cn(
              buttonVariants({ variant: "ghost", size: "sm" }),
              "absolute -top-1 -right-2 size-8 p-0 text-fg-subtle sm:top-4 sm:right-4",
            )}
          >
            <X aria-hidden className="size-4" />
          </Link>
          {body}
        </div>
        <nav
          aria-label="Setup steps"
          className="mt-5 flex items-center justify-center gap-2 text-fg-faint"
        >
          <StepArrow href={prevHref} label="Previous step" icon="prev" />
          <Count index={index} total={total} />
          <StepArrow href={nextHref} label="Next step" icon="next" />
        </nav>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-lg pt-4 sm:pt-[8vh]">
      <p className="mb-6 flex min-w-0 items-baseline gap-2 text-xs text-fg-faint">
        <Link
          href={dashboardHref}
          className="min-w-0 truncate text-fg-subtle transition-colors duration-120 hover:text-fg"
        >
          {projectName}
        </Link>
        <span aria-hidden>·</span>
        <span className="shrink-0 tabular-nums">
          {index} / {total}
        </span>
      </p>
      {body}
    </div>
  );
}

function StepArrow({
  href,
  label,
  icon,
}: {
  href: string | null;
  label: string;
  icon: "prev" | "next";
}) {
  const Icon = icon === "prev" ? ChevronLeft : ChevronRight;
  if (!href) return <Icon aria-hidden className="size-4 opacity-30" />;
  return (
    <Link
      href={href}
      aria-label={label}
      title={label}
      className="rounded-md p-1 transition-colors duration-120 hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:outline-none"
    >
      <Icon aria-hidden className="size-4" />
    </Link>
  );
}
