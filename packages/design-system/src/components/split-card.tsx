"use client";

import { ChevronDown, Maximize2, Minus } from "lucide-react";
import {
  type ComponentProps,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "../cn";
import { IconButton } from "./button";

/**
 * A card with its proof beside it: the message at the left, the evidence at the right, on one
 * surface with a thin divider (DESIGN.md, Split card). It answers to its own width, not the
 * window's: under 870 px the evidence goes under the message, and the divider turns.
 *
 * It knows nothing about what it shows. `children` is the message (`SplitCardTopic`,
 * `SplitCardTitle`, `SplitCardText`), `actions` its row of buttons, `evidence` the right half
 * (`SplitCardEvidence`). With no evidence the card is as wide as its message.
 *
 * In one column, evidence taller than 280 px waits behind "Show the evidence". With a `preview`,
 * the one-column card shows that small picture of the evidence over the actions, and a button
 * opens the evidence in its place. The keyboard goes message, actions, evidence in every form.
 */

/** In one column, evidence up to this height shows at once. */
const OPEN_UP_TO_PX = 280;

export type SplitCardProps = Omit<ComponentProps<"article">, "children"> & {
  /** The message: its topic, title and text. */
  children: ReactNode;
  /** Over the message, from edge to edge: the strip of a card of Ratel's own (DESIGN.md, Illustrations). */
  art?: ReactNode;
  actions?: ReactNode;
  /** The right half; absent, the card is as wide as its message. */
  evidence?: ReactNode;
  /** One column at any width, for a floating panel. */
  compact?: boolean;
  /** One column: a small picture of the evidence, which a button opens in place. */
  preview?: ReactNode;
  /** One column: tall evidence may wait behind a button. Off when it is the task itself, such as a form. */
  foldable?: boolean;
  /** One column: whether tall evidence is expected, so the first draw is closed already. */
  tall?: boolean;
  /** The card is behind another one now: its opened evidence closes. */
  away?: boolean;
  /** Told when the reader opens or closes the evidence in one column. */
  onEvidenceOpenChange?: (open: boolean) => void;
};

export function SplitCard({
  children,
  art,
  actions,
  evidence,
  compact = false,
  preview,
  foldable = true,
  tall = false,
  away = false,
  onEvidenceOpenChange,
  className,
  ...article
}: SplitCardProps) {
  const evidenceId = useId();
  const [opened, setOpened] = useState(false);
  if (away && opened) setOpened(false);
  const content = useRef<HTMLDivElement>(null);
  const previewed = preview !== undefined && preview !== null;
  // What grows in view was asked for (such as more details in it): it stays open.
  const { isTall: over, measured } = useTall(content, tall, () => {
    if (!previewed) setOpened(true);
  });
  const isTall = foldable && over;
  // Two columns always show it: the classes that close it stop at that width.
  const closed = !opened && (previewed || isTall);
  const change = (open: boolean) => {
    setOpened(open);
    onEvidenceOpenChange?.(open);
  };
  const split = Boolean(evidence);
  return (
    <article
      className={cn(
        "surface-split @container/split w-full overflow-clip outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
        !split && !compact && SPLIT_CARD_NARROW,
        className,
      )}
      data-split-card={compact ? "compact" : "large"}
      {...article}
    >
      <div
        className={cn(
          "flex h-full flex-col",
          split &&
            !compact &&
            "@min-[870px]/split:grid @min-[870px]/split:grid-cols-[clamp(370px,38%,460px)_minmax(0,1fr)] @min-[870px]/split:grid-rows-[1fr_auto]",
        )}
      >
        <div className="flex min-w-0 flex-1 flex-col">
          {art}
          <div
            className={cn(
              "flex min-w-0 flex-1 flex-col",
              compact
                ? "px-5 pt-4 pb-3"
                : "px-5 pt-5 pb-5 @min-[440px]/split:px-7 @min-[440px]/split:pt-6",
            )}
          >
            {children}
          </div>
        </div>
        {actions ? (
          <div
            className={cn(
              compact
                ? "sticky bottom-0 z-1 order-last bg-raised px-5 pb-3"
                : "px-5 pb-1 @min-[440px]/split:px-7 @min-[870px]/split:col-start-1",
              !split && !compact && "pb-1",
            )}
          >
            <div
              className={cn(
                "flex items-center",
                compact ? "min-h-9" : "min-h-16 border-t border-line",
              )}
            >
              {actions}
            </div>
          </div>
        ) : null}
        {split ? (
          <div
            className={cn(
              "relative flex min-w-0 flex-col",
              compact
                ? "mx-5 mb-3 border-y border-line"
                : "border-t border-line @min-[870px]/split:col-start-2 @min-[870px]/split:row-span-2 @min-[870px]/split:row-start-1 @min-[870px]/split:border-t-0 @min-[870px]/split:border-l",
            )}
            data-split-evidence=""
          >
            {previewed ? (
              <>
                {/* One button for both ways, so the focus stays on it. */}
                <IconButton
                  label={opened ? "Hide the evidence" : "Show the evidence"}
                  size="icon-sm"
                  variant="ghost"
                  className="absolute top-4 right-0 z-1 text-fg-muted"
                  icon={opened ? <Minus aria-hidden /> : <Maximize2 aria-hidden />}
                  aria-expanded={opened}
                  aria-controls={evidenceId}
                  onClick={() => change(!opened)}
                />
                <Fold open={!opened} wide={false} still={!measured}>
                  <div className="flex min-h-18 flex-col justify-center py-3 pr-11">{preview}</div>
                </Fold>
              </>
            ) : isTall ? (
              <button
                type="button"
                className="flex h-12 w-full items-center gap-2 px-5 text-left text-ui font-medium text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset @min-[440px]/split:px-7 @min-[870px]/split:hidden"
                aria-expanded={opened}
                aria-controls={evidenceId}
                onClick={() => change(!opened)}
              >
                {opened ? "Hide the evidence" : "Show the evidence"}
                <ChevronDown
                  aria-hidden
                  className={cn(
                    "size-4 transition-transform duration-200 motion-reduce:transition-none",
                    opened && "rotate-180",
                  )}
                />
              </button>
            ) : null}
            <Fold
              id={evidenceId}
              open={!closed}
              wide={!compact}
              still={!measured}
              className="flex-1"
            >
              <div
                ref={content}
                className={cn(
                  "flex h-full flex-col",
                  compact ? "" : "px-5 @min-[440px]/split:px-7",
                  // Room for its button, in the corner.
                  previewed && "[&_[data-split-evidence-head]]:pr-9",
                )}
              >
                {evidence}
              </div>
            </Fold>
          </div>
        ) : null}
      </div>
    </article>
  );
}

/** The width of a card with no evidence: its message alone. For a frame around the card. */
export const SPLIT_CARD_NARROW = "max-w-[460px]";

/** The line over the title: a dot and two short words. `label` says the dot's color in words. */
export function SplitCardTopic({
  words,
  dot = "bg-fg-faint",
  label,
  className,
}: {
  words: readonly string[];
  /** The dot's class: a semantic background color. */
  dot?: string;
  /** What the dot's color means, for a reader who does not see it. */
  label?: string;
  className?: string;
}) {
  const [first, second] = words;
  return (
    <p className={cn("flex min-w-0 items-center gap-2 text-ui text-fg-muted", className)}>
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dot)} />
      {label ? <span className="sr-only">{label}: </span> : null}
      <span className="shrink-0">{first}</span>
      {second ? (
        <>
          <span aria-hidden className="text-fg-faint">
            /
          </span>
          <span className="min-w-0 truncate" title={second}>
            {second}
          </span>
        </>
      ) : null}
    </p>
  );
}

/** The conclusion, on two lines at most. */
export function SplitCardTitle({
  compact = false,
  className,
  ...props
}: ComponentProps<"h3"> & { compact?: boolean }) {
  return (
    <h3
      className={cn(
        "line-clamp-2 font-semibold tracking-[-0.02em] text-balance text-fg [overflow-wrap:anywhere]",
        compact
          ? "text-[19px] leading-6"
          : "text-[22px] leading-7 @min-[440px]/split:text-[26px] @min-[440px]/split:leading-8",
        className,
      )}
      {...props}
    />
  );
}

/** Why, in one or two short sentences, on three lines at most. */
export function SplitCardText({
  compact = false,
  open = false,
  className,
  ...props
}: ComponentProps<"p"> & {
  compact?: boolean;
  /** All of it, for a card that opens its text in place. */
  open?: boolean;
}) {
  return (
    <p
      className={cn(
        "text-pretty text-fg-muted [overflow-wrap:anywhere]",
        compact ? "text-sm leading-5" : "text-[15px] leading-[23px]",
        !open && "line-clamp-3",
        className,
      )}
      {...props}
    />
  );
}

/**
 * The right half: what it is, one fact about it, its body, and a last line. The body takes the room
 * and stands in its middle; the head and the last line keep their places, level with the message's
 * first line and its actions.
 */
export function SplitCardEvidence({
  icon,
  title,
  fact,
  footer,
  className,
  children,
  ...section
}: Omit<ComponentProps<"section">, "title"> & {
  icon?: ReactNode;
  title: string;
  /** One fact, at the right of the title: a count, a window. Or the switch of what the body shows. */
  fact?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section aria-label={title} className={cn("flex flex-1 flex-col", className)} {...section}>
      <header
        className="mt-4 flex h-7 min-w-0 items-center gap-2.5 @min-[870px]/split:mt-6"
        data-split-evidence-head=""
      >
        {icon ? (
          <span aria-hidden className="shrink-0 text-fg-subtle [&_svg]:size-4">
            {icon}
          </span>
        ) : null}
        <h4 className="min-w-0 flex-1 truncate text-sm font-medium text-fg" title={title}>
          {title}
        </h4>
        {fact ? <div className="shrink-0 text-xs text-fg-subtle tabular-nums">{fact}</div> : null}
      </header>
      <div className={cn("flex flex-1 flex-col justify-center pt-4", footer ? "pb-4" : "pb-6")}>
        {children}
      </div>
      {footer ? (
        <footer className="mb-1 flex min-h-12 items-center gap-2.5 border-t border-line text-ui text-fg-muted @min-[870px]/split:min-h-16">
          {footer}
        </footer>
      ) : null}
    </section>
  );
}

/** Content that opens and closes by its height. Closed, it is out of reach of the keyboard too. */
function Fold({
  id,
  open,
  wide,
  still,
  className,
  children,
}: {
  id?: string;
  open: boolean;
  /** Always open in two columns. */
  wide: boolean;
  /** Not measured yet: it takes its place with no movement. */
  still: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      id={id}
      className={cn(
        "grid min-w-0",
        !still &&
          "transition-[grid-template-rows,visibility] duration-200 ease-enter motion-reduce:transition-none",
        open ? "visible grid-rows-[1fr]" : "invisible grid-rows-[0fr]",
        wide && "@min-[870px]/split:visible @min-[870px]/split:grid-rows-[1fr]",
        className,
      )}
    >
      <div className="min-h-0 min-w-0 overflow-clip">{children}</div>
    </div>
  );
}

/**
 * Whether the evidence is taller than what a one-column card shows at once. `measured` is true from
 * the frame after the first measure. `onGrow` runs when evidence that was short gets tall later.
 */
function useTall(
  content: React.RefObject<HTMLElement | null>,
  first: boolean,
  onGrow: () => void,
): { isTall: boolean; measured: boolean } {
  const [isTall, setTall] = useState(first);
  const [measured, setMeasured] = useState(false);
  const last = useRef<boolean | null>(null);
  const grow = useRef(onGrow);
  grow.current = onGrow;
  useLayoutEffect(() => {
    const node = content.current;
    if (!node) return;
    const measure = () => {
      const next = node.scrollHeight > OPEN_UP_TO_PX;
      if (next && last.current === false) grow.current();
      last.current = next;
      setTall(next);
    };
    measure();
    const frame = requestAnimationFrame(() => setMeasured(true));
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [content]);
  return { isTall, measured };
}
