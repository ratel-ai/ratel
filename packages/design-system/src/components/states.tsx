import type { LucideIcon } from "lucide-react";
import { CircleAlert, CircleCheck, Info, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../cn";
import { DotEmblem, DotLoader } from "./dot-matrix";

/**
 * No data yet, nothing matches, or not set up. Sits inside the area that would
 * hold the data: an icon, one line, one sentence, one action (DESIGN.md, Empty
 * states). No illustrations outside onboarding.
 */
export function EmptyState({
  icon: Icon,
  emblem = false,
  working = false,
  title,
  description,
  action,
  secondary,
  className,
}: {
  icon?: LucideIcon;
  /** The brand's resting dot mark instead of an icon: first-run and "nothing here yet" moments. */
  emblem?: boolean;
  /** Not empty, still being worked out: the dot mark moves. Wins over `emblem` and `icon`. */
  working?: boolean;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  /** A docs link or a quieter second action. */
  secondary?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn("flex flex-col items-center px-6 py-12 text-center", className)}
      data-empty-working={working ? "" : undefined}
    >
      {working ? <DotLoader label={title} className="mb-4" /> : null}
      {!working && emblem ? <DotEmblem className="mb-4" /> : null}
      {!working && !emblem && Icon ? (
        <Icon className="mb-3 size-5 text-fg-subtle" strokeWidth={1.5} aria-hidden />
      ) : null}
      <p className="text-sm font-semibold text-fg">{title}</p>
      {description ? (
        <p className="mt-1 max-w-sm text-sm text-pretty text-fg-muted">{description}</p>
      ) : null}
      {action || secondary ? (
        <div className="mt-4 flex items-center gap-3">
          {action}
          {secondary}
        </div>
      ) : null}
    </div>
  );
}

/** Widths of the outline's bars, so its rows look like real rows and not a grid. */
const OUTLINE_WIDTHS = ["w-3/4", "w-1/2", "w-2/3", "w-2/5", "w-3/5"] as const;

/**
 * Gian's `WillArrive`: an empty list that says what arrives and shows its shape. Under the title
 * and the action, the list's own columns head a few faint rows with no numbers in them, so a reader
 * sees what fills the page without reading a fake figure. Not a skeleton: nothing is loading.
 */
export function WillArrive({
  title,
  description,
  action,
  secondary,
  columns,
  rows = 3,
  className,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  secondary?: ReactNode;
  /** The headers of the list that arrives, in order. */
  columns: readonly string[];
  /** Outline rows under the headers. */
  rows?: number;
  className?: string;
}) {
  return (
    <div
      className={cn("overflow-hidden rounded-lg border border-line bg-raised", className)}
      data-will-arrive=""
    >
      <div aria-hidden className="relative">
        <div
          className="grid h-9 items-center gap-4 border-b border-line bg-band px-4 text-xs font-medium text-fg-subtle"
          style={{ gridTemplateColumns: `2fr repeat(${Math.max(0, columns.length - 1)}, 1fr)` }}
          data-will-arrive-columns={columns.length}
        >
          {columns.map((column) => (
            <span key={column} className="truncate">
              {column}
            </span>
          ))}
        </div>
        {Array.from({ length: rows }, (_, row) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: outline rows have no identity.
            key={row}
            className="grid h-10 items-center gap-4 border-b border-line px-4 last:border-b-0"
            style={{ gridTemplateColumns: `2fr repeat(${Math.max(0, columns.length - 1)}, 1fr)` }}
          >
            {columns.map((column, cell) => (
              <span
                key={column}
                className={cn(
                  "h-2 rounded-full bg-chart-track",
                  OUTLINE_WIDTHS[(row + cell) % OUTLINE_WIDTHS.length],
                )}
              />
            ))}
          </div>
        ))}
        {/* The outline fades into the words under it. */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-linear-to-b from-transparent to-raised" />
      </div>
      <EmptyState
        title={title}
        description={description}
        action={action}
        secondary={secondary}
        className="pt-6 pb-10"
      />
    </div>
  );
}

/** Loading that mirrors the final layout, so nothing shifts when data lands. */
export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn("animate-pulse rounded-md bg-hover motion-reduce:animate-none", className)}
    />
  );
}

/**
 * A skeleton inside text (a title, a crumb, a headline): phrasing content, one line of its parent's
 * size. The page's own words stay in place around it; only the data waits.
 */
export function TextPlaceholder({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block h-[1em] w-32 max-w-full animate-pulse rounded-md bg-hover align-middle motion-reduce:animate-none",
        className,
      )}
    />
  );
}

const CALLOUT_TONE = {
  info: { icon: Info, className: "border-line bg-raised", iconClass: "text-info" },
  success: { icon: CircleCheck, className: "border-line bg-raised", iconClass: "text-success" },
  warning: {
    icon: TriangleAlert,
    className: "border-warning/30 bg-warning-subtle",
    iconClass: "text-warning",
  },
  danger: {
    icon: CircleAlert,
    className: "border-danger/30 bg-danger-subtle",
    iconClass: "text-danger",
  },
} as const;

/**
 * One important notice per page at most: what is going on and what to do. A
 * failed section shows one in its place while the rest of the page still works.
 */
export function Callout({
  tone = "info",
  title,
  children,
  action,
  className,
}: {
  tone?: keyof typeof CALLOUT_TONE;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  const { icon: Icon, className: toneClass, iconClass } = CALLOUT_TONE[tone];
  return (
    <div
      role={tone === "danger" ? "alert" : "note"}
      className={cn(
        "flex flex-wrap items-start gap-x-3 gap-y-2 rounded-lg border px-4 py-3",
        toneClass,
        className,
      )}
    >
      <Icon className={cn("mt-0.5 size-4 shrink-0", iconClass)} aria-hidden />
      {/* Wide enough to read before the action moves under it on narrow screens. */}
      <div className="min-w-0 flex-1 basis-56 text-sm">
        {title ? <p className="font-medium text-fg">{title}</p> : null}
        {children ? <div className={cn("text-fg-muted", title && "mt-0.5")}>{children}</div> : null}
      </div>
      {action ? <div className="shrink-0 max-sm:ml-7">{action}</div> : null}
    </div>
  );
}
