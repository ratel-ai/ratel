"use client";

import { cn } from "@ratel/design-system/cn";
import { Skeleton } from "@ratel/design-system/states";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * The motion of the onboarding flow's card from one step to the next. A step is its own URL
 * (`?step=<id>`), and Next mounts the page again for each one: so what the card looked like last
 * is kept here, in the browser, and the new mount starts from it. The card enters once, its
 * height goes from the last step's to the new one's, the progress bar fills from where it was, and
 * the new content fades in with a slight shift in the step's direction (`step-transitions.css`).
 * Plain CSS and a measured height, so every browser draws it the same; reduced motion keeps a
 * fade only. The same step read again (a refresh while GitHub's detection runs) does not fade.
 */

type Way = "forward" | "back";

/** What the card showed last, across mounts of the page. One flow is open at a time. */
const last: {
  /** The flow shown: a project's id, or "new" before the project exists. */
  flow: string | null;
  entered: boolean;
  height: number | null;
  fill: number | null;
  step: { id: string; index: number } | null;
} = { flow: null, entered: false, height: null, fill: null, step: null };

/**
 * The card: it enters once per visit, never again on a step's own mount. Another project's flow,
 * or a new project's naming step, is another visit: what the card showed last is forgotten. The
 * naming step and the steps of the project it makes are one visit.
 */
export function FlowCard({
  flow,
  className,
  children,
}: {
  flow: string;
  className: string;
  children: ReactNode;
}) {
  const [enters] = useState(() => {
    // Read before the card's parts read `last`: they render after it.
    const another =
      flow === "new" || (last.flow !== null && last.flow !== "new" && last.flow !== flow);
    if (another) Object.assign(last, { entered: false, height: null, fill: null, step: null });
    last.flow = flow;
    return !last.entered;
  });
  useEffect(() => {
    last.entered = true;
  }, []);
  return (
    <div data-onboarding-flow className={cn(enters && "card-enter", className)}>
      {children}
    </div>
  );
}

/** The hairline along the top of the card: it fills from the last step's place to this one's. */
export function FlowProgress({ index, total }: { index: number; total: number }) {
  const fill = Math.min(1, Math.max(0, index / Math.max(1, total)));
  const bar = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => last.fill ?? fill);
  useLayoutEffect(() => {
    // Read the start width first, so the change to the new one is a transition.
    void bar.current?.offsetWidth;
    setWidth(fill);
    last.fill = fill;
  }, [fill]);
  return (
    <div
      role="progressbar"
      aria-label="Setup progress"
      aria-valuemin={1}
      aria-valuemax={total}
      aria-valuenow={index}
      aria-valuetext={`Step ${index} of ${total}`}
      className="absolute inset-x-0 top-0 h-0.5 overflow-hidden bg-line/40 sm:rounded-t-2xl"
    >
      <div
        ref={bar}
        className="onboarding-progress h-full bg-accent"
        style={{ width: `${width * 100}%` }}
      />
    </div>
  );
}

/**
 * The step's content: a new step fades in from its direction, forward or back, from the step the
 * card showed last (also on the page's last mount). The first step of a visit only enters with
 * the card.
 */
export function StepContent({
  step,
  index,
  children,
}: {
  step: string;
  /** The step's place in the flow, from one: it says the way, forward or back. */
  index: number;
  children: ReactNode;
}) {
  const shown = useRef<{ step: string; index: number; way: Way | null } | null>(null);
  if (shown.current === null) {
    shown.current = { step, index, way: wayFrom(last.step, step, index) };
  } else if (shown.current.step !== step) {
    shown.current = { step, index, way: index < shown.current.index ? "back" : "forward" };
  }
  useEffect(() => {
    last.step = { id: step, index };
  }, [step, index]);
  const { way } = shown.current;
  return (
    <div
      key={step}
      className={way ? "onboarding-step-enter" : undefined}
      data-step-way={way ?? undefined}
    >
      {children}
    </div>
  );
}

/**
 * The card's content at its measured height, so a change of height (a new step, a list that
 * folds) is a transition instead of a jump; a new mount starts at the last step's height. CSS
 * cannot animate to `height: auto` when only the content changes, and `interpolate-size` is not in
 * Safari: the height is read from the content and set in pixels. The box clips while it is smaller
 * than the content; its padding, taken back by a negative margin, keeps focus rings at the edges
 * visible.
 */
export function SmoothHeight({ children }: { children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(() => last.height);
  useLayoutEffect(() => {
    const element = inner.current;
    if (!element) return;
    // Reading a height lays out the box at the last step's height first: the change is a transition.
    const measure = () => {
      const next = element.offsetHeight;
      last.height = next;
      setHeight(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      className="onboarding-height -m-1 overflow-hidden"
      style={height === null ? undefined : { height }}
    >
      <div ref={inner} className="p-1">
        {children}
      </div>
    </div>
  );
}

/**
 * The card's content while the next step loads: the last step's height and progress, empty, so
 * the frame stays where it was. With nothing shown yet (the first load), the outline of a step.
 */
export function FlowPending() {
  const [kept] = useState(() => last.height !== null);
  if (!kept)
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="mt-2 h-40 w-full" />
      </div>
    );
  return (
    <>
      {last.fill !== null ? (
        <div className="absolute inset-x-0 top-0 h-0.5 overflow-hidden bg-line/40 sm:rounded-t-2xl">
          <div className="h-full bg-accent" style={{ width: `${last.fill * 100}%` }} />
        </div>
      ) : null}
      <div className="-m-1" style={{ height: last.height ?? undefined }} />
    </>
  );
}

function wayFrom(before: typeof last.step, step: string, index: number): Way | null {
  if (!before || before.id === step) return null;
  return index < before.index ? "back" : "forward";
}
