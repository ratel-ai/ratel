"use client";

import { ChevronDown } from "lucide-react";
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
import { Pictogram } from "./dot-matrix";
import { PAPERS, type Paper, paperStyle } from "./paper";

/**
 * A card with its proof beside it: the message at the left, on its `paper`, and the evidence at the
 * right, on the neutral surface (DESIGN.md, Split card). It answers to its own width, not the
 * window's: under 870 px the evidence goes under the message.
 *
 * It knows nothing about what it shows. `head` is the first line (`SplitCardTopic` and what stands
 * at its end), `children` the rest of the message (`SplitCardTitle`, `SplitCardText`), `actions` its
 * row of buttons, `evidence` the right half (`SplitCardEvidence`). With no evidence the card is as
 * wide as its message.
 *
 * In one column, evidence taller than 280 px waits behind "Show the evidence". The keyboard goes
 * message, actions, evidence in every form.
 */

/** In one column, evidence up to this height shows at once. */
const OPEN_UP_TO_PX = 280;

export type SplitCardProps = Omit<ComponentProps<"article">, "children"> & {
  /** The message: its title and text. */
  children: ReactNode;
  /** The ground of the message and its actions. */
  paper: Paper;
  /** The first line of the message. */
  head: ReactNode;
  actions?: ReactNode;
  /** The right half; absent, the card is as wide as its message. */
  evidence?: ReactNode;
};

export function SplitCard({
  children,
  paper,
  head,
  actions,
  evidence,
  className,
  ...article
}: SplitCardProps) {
  const evidenceId = useId();
  const [opened, setOpened] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  // What grows in view was asked for (such as more details in it): it stays open.
  const { isTall, measured } = useTall(content, () => setOpened(true));
  // Two columns always show it: the classes that close it stop at that width.
  const closed = !opened && isTall;
  const split = Boolean(evidence);
  const ground = { "data-paper": paper, style: paperStyle(paper) };
  return (
    <article
      className={cn(
        // No `outline-none` here: it would take the style of the focus outline too.
        "surface-split @container/split w-full overflow-clip focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
        !split && SPLIT_CARD_NARROW,
        className,
      )}
      // A card that is only its message: its corners are paper too.
      data-ground={split ? undefined : paper}
      style={
        split
          ? undefined
          : { backgroundColor: PAPERS[paper].paper, borderColor: PAPERS[paper].edge }
      }
      {...article}
    >
      <div
        className={cn(
          "flex h-full flex-col",
          split &&
            "@min-[870px]/split:grid @min-[870px]/split:grid-cols-[clamp(370px,38%,460px)_minmax(0,1fr)] @min-[870px]/split:grid-rows-[1fr_auto]",
        )}
      >
        <div className={cn("flex min-w-0 flex-1 flex-col", PAPER)} {...ground}>
          <div className="px-5 pt-5 @min-[440px]/split:px-7">{head}</div>
          <div className="flex min-w-0 flex-1 flex-col px-5 pt-7 pb-4 @min-[440px]/split:px-7">
            {children}
          </div>
        </div>
        {actions ? (
          <div
            className="px-5 pb-1 transition-colors duration-500 motion-reduce:transition-none @min-[440px]/split:px-7 @min-[870px]/split:col-start-1"
            {...ground}
          >
            <div className="flex min-h-16 items-center">{actions}</div>
          </div>
        ) : null}
        {split ? (
          <div
            className="relative flex min-w-0 flex-col bg-raised @min-[870px]/split:col-start-2 @min-[870px]/split:row-span-2 @min-[870px]/split:row-start-1"
            data-split-evidence=""
          >
            {isTall ? (
              <button
                type="button"
                className="flex h-12 w-full items-center gap-2 px-5 text-left text-ui font-medium text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-inset @min-[440px]/split:px-7 @min-[870px]/split:hidden"
                aria-expanded={opened}
                aria-controls={evidenceId}
                onClick={() => setOpened(!opened)}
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
            <Fold id={evidenceId} open={!closed} still={!measured}>
              <div ref={content} className="flex h-full flex-col px-5 @min-[440px]/split:px-7">
                {evidence}
              </div>
            </Fold>
          </div>
        ) : null}
      </div>
    </article>
  );
}

/** The message on its paper: a light on its top edge, and one slow change from night to day. */
const PAPER =
  "shadow-[inset_0_1px_0_var(--paper-edge)] transition-colors duration-500 motion-reduce:transition-none";

/** The width of a card with no evidence: its message alone. For a frame around the card. */
export const SPLIT_CARD_NARROW = "max-w-[460px]";

/**
 * What the card is about: its type as a shape (`pictogram`) and a word, then its subject in a quiet
 * color.
 */
export function SplitCardTopic({
  words,
  pictogram,
}: {
  words: readonly string[];
  /** Five rows of five characters (`Pictogram`). */
  pictogram: readonly string[];
}) {
  const [first, second] = words;
  return (
    <p className="flex min-w-0 items-center gap-2 text-ui text-fg-muted">
      <Pictogram rows={pictogram} className="mr-0.5 text-fg" />
      {/* One line of text: where the room is short, the subject gives way before the type. */}
      <span className="min-w-0 truncate" title={words.join(" ")}>
        <span className="font-medium text-fg">{first}</span>
        {second ? <span className="ml-2">{second}</span> : null}
      </span>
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
  className,
  ...props
}: ComponentProps<"p"> & {
  compact?: boolean;
}) {
  return (
    <p
      className={cn(
        "line-clamp-3 text-pretty text-fg-muted [overflow-wrap:anywhere]",
        compact ? "text-sm leading-5" : "text-[15px] leading-[23px]",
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
 * line keep their places, level with the message's first line and its actions. The body starts at one
 * height on each card.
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
      <header className="mt-4 flex h-7 min-w-0 items-center gap-2.5 @min-[870px]/split:mt-5">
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
      <div className={cn("flex flex-1 flex-col pt-4", footer ? "pb-4" : "pb-6")}>{children}</div>
      {footer ? (
        <footer className="mb-1 flex min-h-12 items-center gap-2.5 border-t border-line text-ui text-fg-muted @min-[870px]/split:min-h-16">
          {footer}
        </footer>
      ) : null}
    </section>
  );
}

/**
 * Content that opens and closes by its height, always open in two columns. Closed, it is out of reach
 * of the keyboard too.
 */
function Fold({
  id,
  open,
  still,
  children,
}: {
  id: string;
  open: boolean;
  /** Not measured yet: it takes its place with no movement. */
  still: boolean;
  children: ReactNode;
}) {
  return (
    <div
      id={id}
      className={cn(
        "grid min-w-0 flex-1",
        !still &&
          "transition-[grid-template-rows,visibility] duration-200 ease-enter motion-reduce:transition-none",
        open ? "visible grid-rows-[1fr]" : "invisible grid-rows-[0fr]",
        "@min-[870px]/split:visible @min-[870px]/split:grid-rows-[1fr]",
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
  onGrow: () => void,
): { isTall: boolean; measured: boolean } {
  const [isTall, setTall] = useState(false);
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
