"use client";

import { ChevronDown, Maximize2, Minus } from "lucide-react";
import {
  type ComponentProps,
  createContext,
  type ReactNode,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "../cn";
import { IconButton } from "./button";
import { Pictogram } from "./dot-matrix";
import { PAPERS, type Paper, paperStyle } from "./paper";

/**
 * A card with its proof beside it: the message at the left, on its `paper`, and the evidence at the
 * right, on the neutral surface (DESIGN.md, Split card). It answers to its own width, not the
 * window's: under 870 px the evidence goes under the message.
 *
 * It knows nothing about what it shows. `head` is the first line (`SplitCardTopic` and what stands
 * at its end), `picture` a band from edge to edge under it, `children` the rest of the message
 * (`SplitCardTitle`, `SplitCardText`), `actions` its row of buttons, `evidence` the right half
 * (`SplitCardEvidence`). With no evidence the card is as wide as its message.
 *
 * In one column, evidence taller than 280 px waits behind "Show the evidence". A `compact` card
 * shows its `picture`, or a `preview` of the evidence, over the actions, and a button opens the
 * evidence in its place. The keyboard goes message, actions, evidence in every form.
 */

/** In one column, evidence up to this height shows at once. */
const OPEN_UP_TO_PX = 280;

export type SplitCardProps = Omit<ComponentProps<"article">, "children"> & {
  /** The message: its title and text. */
  children: ReactNode;
  /** The ground of the message and its actions; the neutral surface when absent. */
  paper?: Paper;
  /** The first line of the message. */
  head?: ReactNode;
  /** From edge to edge between the first line and the title; over the actions when `compact`. */
  picture?: ReactNode;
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
  paper,
  head,
  picture,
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
  const band = compact && Boolean(picture);
  const previewed = band || (preview !== undefined && preview !== null);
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
  const ground = paper ? { "data-paper": paper, style: paperStyle(paper) } : {};
  // The whole card is its message: its corners, and its edge in a pile, are paper too.
  const whole = paper && (compact || !split);
  return (
    <article
      className={cn(
        // No `outline-none` here: it would take the style of the focus outline too.
        "surface-split @container/split w-full overflow-clip focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
        !split && !compact && SPLIT_CARD_NARROW,
        className,
      )}
      data-split-card={compact ? "compact" : "large"}
      data-ground={whole ? paper : undefined}
      style={
        whole
          ? { backgroundColor: PAPERS[paper].paper, borderColor: PAPERS[paper].edge }
          : undefined
      }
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
        <div
          className={cn("flex min-w-0 flex-1 flex-col", paper && PAPER)}
          data-split-message=""
          {...ground}
        >
          {head ? (
            <div className={cn(compact ? "px-5 pt-3.5" : "px-5 pt-5 @min-[440px]/split:px-7")}>
              {head}
            </div>
          ) : null}
          {picture && !band ? (
            <div className={cn("shrink-0", head && "mt-1.5")}>{picture}</div>
          ) : null}
          <div
            className={cn(
              "flex min-w-0 flex-1 flex-col",
              compact
                ? cn("px-5 pb-3", head ? "pt-2.5" : "pt-4")
                : cn(
                    "px-5 @min-[440px]/split:px-7",
                    !head
                      ? "pt-5 pb-5 @min-[440px]/split:pt-6"
                      : cn("pb-4", picture ? "pt-4" : "pt-7"),
                  ),
            )}
          >
            {children}
          </div>
        </div>
        {actions ? (
          <div
            className={cn(
              compact
                ? cn("sticky bottom-0 z-1 order-last bg-raised px-5", paper ? "pb-2" : "pb-3")
                : "px-5 pb-1 @min-[440px]/split:px-7 @min-[870px]/split:col-start-1",
              paper && "transition-colors duration-500 motion-reduce:transition-none",
            )}
            {...ground}
          >
            <div
              className={cn(
                "flex items-center",
                !compact ? "min-h-16" : paper ? "min-h-11" : "min-h-9",
                !paper && !compact && "border-t border-line",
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
                ? !paper && "mx-5 mb-3 border-y border-line"
                : cn(
                    "@min-[870px]/split:col-start-2 @min-[870px]/split:row-span-2 @min-[870px]/split:row-start-1",
                    paper
                      ? EVIDENCE_SURFACE
                      : "border-t border-line @min-[870px]/split:border-t-0 @min-[870px]/split:border-l",
                  ),
            )}
            data-split-evidence=""
          >
            {previewed ? (
              <>
                {/* One button for both ways, so the focus stays on it. */}
                <span
                  className={cn(
                    "absolute z-1 rounded-full bg-transparent!",
                    paper ? "right-4" : "right-0",
                    band && !opened ? "bottom-2" : "top-4",
                  )}
                  {...(opened ? {} : ground)}
                >
                  <IconButton
                    label={opened ? "Hide the evidence" : "Show the evidence"}
                    size="icon-sm"
                    variant={band && !opened ? "secondary" : "ghost"}
                    className={cn("text-fg-muted", paper && "rounded-full")}
                    icon={opened ? <Minus aria-hidden /> : <Maximize2 aria-hidden />}
                    aria-expanded={opened}
                    aria-controls={evidenceId}
                    onClick={() => change(!opened)}
                  />
                </span>
                <Fold open={!opened} wide={false} still={!measured}>
                  <div {...ground}>
                    {band ? (
                      picture
                    ) : (
                      <div
                        className={cn(
                          "flex min-h-18 flex-col justify-center py-3 pr-11",
                          paper && "mx-5 border-t border-line",
                        )}
                      >
                        {preview}
                      </div>
                    )}
                  </div>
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
                  compact ? paper && cn(EVIDENCE_SURFACE, "px-5") : "px-5 @min-[440px]/split:px-7",
                  // Room for its button, in the corner.
                  previewed && "[&_[data-split-evidence-head]]:pr-9",
                )}
              >
                <OnPaper value={paper !== undefined}>{evidence}</OnPaper>
              </div>
            </Fold>
          </div>
        ) : null}
      </div>
    </article>
  );
}

/** Whether the message beside the evidence stands on a paper: the evidence is then level with it. */
const OnPaper = createContext(false);

/** The one place that says what the evidence stands on. */
const EVIDENCE_SURFACE = "bg-raised";

/** The message on its paper: a light on its top edge, and one slow change from night to day. */
const PAPER =
  "shadow-[inset_0_1px_0_var(--paper-edge)] transition-colors duration-500 motion-reduce:transition-none";

/** The width of a card with no evidence: its message alone. For a frame around the card. */
export const SPLIT_CARD_NARROW = "max-w-[460px]";

/**
 * What the card is about: its type, then its subject in a quiet color. The type has a shape
 * (`pictogram`, or a dot) and a word. `label` says what a dot's color means.
 */
export function SplitCardTopic({
  words,
  pictogram,
  dot = "bg-fg-faint",
  label,
  className,
}: {
  words: readonly string[];
  /** Five rows of five characters (`Pictogram`). */
  pictogram?: readonly string[];
  /** The dot's class, with no pictogram: a semantic background color. */
  dot?: string;
  /** For a reader who does not see the color. */
  label?: string;
  className?: string;
}) {
  const [first, second] = words;
  return (
    <p className={cn("flex min-w-0 items-center gap-2 text-ui text-fg-muted", className)}>
      {pictogram ? (
        <Pictogram rows={pictogram} className="mr-0.5 text-fg" />
      ) : (
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dot)} />
      )}
      {label ? <span className="sr-only">{label}: </span> : null}
      {pictogram ? (
        // One line of text: where the room is short, the subject gives way before the type.
        <span className="min-w-0 truncate" title={words.join(" ")}>
          <span className="font-medium text-fg">{first}</span>
          {second ? <span className="ml-2">{second}</span> : null}
        </span>
      ) : (
        <>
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
        </>
      )}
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

const StageContext = createContext(false);

/**
 * The place of the evidence beside a deck card: the page itself, with no box. `SplitCardEvidence` in
 * it has large type and thin lines, so a card that knows only the split card is at home in a deck.
 */
export function SplitCardStage({ className, ...props }: ComponentProps<"div">) {
  return (
    <StageContext.Provider value={true}>
      <div className={cn("@container/split flex min-w-0 flex-col", className)} {...props} />
    </StageContext.Provider>
  );
}

/**
 * The right half: what it is, one fact about it, its body, and a last line. The head and the last
 * line keep their places, level with the message's first line and its actions. Beside a paper the
 * body starts at one height on each card, else it stands in the middle of its room.
 */
export function SplitCardEvidence({
  icon,
  title,
  heading,
  fact,
  footer,
  className,
  children,
  ...section
}: Omit<ComponentProps<"section">, "title"> & {
  icon?: ReactNode;
  title: string;
  /** On a stage, in the place of the title and the fact: a switch that is the title itself. */
  heading?: ReactNode;
  /** One fact, at the right of the title: a count, a window. Or the switch of what the body shows. */
  fact?: ReactNode;
  footer?: ReactNode;
}) {
  const onPaper = useContext(OnPaper);
  const onStage = useContext(StageContext);
  if (onStage) {
    return (
      <section
        aria-label={title}
        className={cn("flex flex-1 flex-col", className)}
        data-stage-evidence=""
        {...section}
      >
        <header className="flex min-h-7 min-w-0 shrink-0 flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
          {heading ?? (
            <>
              <h4 className="min-w-0 text-[21px] leading-7 font-semibold tracking-[-0.03em] text-fg [overflow-wrap:anywhere]">
                {title}
              </h4>
              {fact ? (
                <div className="shrink-0 text-ui text-fg-subtle tabular-nums">{fact}</div>
              ) : null}
            </>
          )}
        </header>
        {/* A thin line that swells in the middle. */}
        <svg
          aria-hidden="true"
          viewBox="0 0 100 3"
          preserveAspectRatio="none"
          className="mt-4 block h-[3px] w-full shrink-0 fill-fg opacity-30"
        >
          <path d="M0 1.5Q50 0 100 1.5Q50 3 0 1.5Z" />
        </svg>
        <div className="flex flex-1 flex-col pt-7">{children}</div>
        {footer ? (
          <footer className="mt-6 flex min-h-8 items-center gap-2.5 text-[15px] leading-[23px] tracking-[-0.012em] text-fg-muted">
            {footer}
          </footer>
        ) : null}
      </section>
    );
  }
  return (
    <section aria-label={title} className={cn("flex flex-1 flex-col", className)} {...section}>
      <header
        className={cn(
          "mt-4 flex h-7 min-w-0 items-center gap-2.5",
          onPaper ? "@min-[870px]/split:mt-5" : "@min-[870px]/split:mt-6",
        )}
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
      <div
        className={cn(
          "flex flex-1 flex-col pt-4",
          footer ? "pb-4" : "pb-6",
          !onPaper && "justify-center",
        )}
      >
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
