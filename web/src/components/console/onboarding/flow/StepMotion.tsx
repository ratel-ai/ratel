"use client";

import { cn } from "@ratel/design-system/cn";
import { DIMMING_REGION } from "@ratel/design-system/pending-reach";
import { Skeleton } from "@ratel/design-system/states";
import { useParams } from "next/navigation";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type StepPlace,
  stepChoreography,
  stepWay,
} from "@/lib/console/onboarding/flow/step-motion";

/**
 * The motion of the onboarding card from one step to the next. The card (`FlowFrame`) stays
 * mounted while the steps change inside it: on `/onboarding/<projectId>` it is in the route's
 * layout, so only the step's content is new on each `?step=`. When a step arrives, a copy of the
 * step that left (inert, hidden from assistive technology) fades out to one side while the new
 * step fades in from the other, the card's height follows, and the progress bar fills to the new
 * place. The new step is live at once: nothing waits for the motion. With reduced motion, a
 * cross-fade only. The data of the motion is in `lib/console/onboarding/flow/step-motion.ts`.
 *
 * From the naming step (`/onboarding`) to the project's first step the route changes and the
 * card mounts again: what it showed last is kept here, in the tab, so the new card starts where
 * the old one was (same height, same progress, the old step's copy in place) and does not enter
 * again.
 */

type Shown = StepPlace & { total: number };

/** The copy of the step that left, waiting for the next step to cross-fade with it. */
type Ghost = { node: HTMLElement; opacity: number };

type Last = {
  /** The flow shown: a project's id, or "new" before the project exists. */
  flow: string | null;
  entered: boolean;
  height: number | null;
  step: Shown | null;
  ghost: Ghost | null;
};

const FORGOTTEN: Last = { flow: null, entered: false, height: null, step: null, ghost: null };

/**
 * What the card showed last, across mounts of the card (from the naming step's route to the
 * project's), forgotten once the person leaves the flow. One flow is open at a time.
 */
const last: Last = { ...FORGOTTEN };

/** Cards mounted now: the visit ends when none is left. */
let mountedFrames = 0;

type FrameApi = {
  /** A step's content is in the card: play the change from the step before. */
  arrive(step: Shown, node: HTMLElement): void;
};

const FrameContext = createContext<FrameApi | null>(null);

/** The sideways move of a step, in px: none on a phone, where the card fills the width. */
const SHIFT_PX = 12;
const SHIFT_MIN_WIDTH = 640;

/**
 * The card around the steps: what stays on it (`chrome`: the badger and the close button), the
 * progress bar, and the box that holds the step at its measured height. It enters once per visit.
 * Leaving the flow, another project's flow or a new project's naming step starts another visit:
 * what the card showed last is forgotten. The naming step and the steps of the project it makes
 * are one visit.
 */
export function FlowFrame({
  flow,
  className,
  card,
  chrome,
  children,
}: {
  /** A project's id, "new" on the naming step, or null for the route's project (a skeleton's). */
  flow: string | null;
  /** The frame's own box: width, and the room above the card for the badger. */
  className: string;
  /** The card's surface. */
  card: string;
  /** Drawn on the card, around the step: never moves or fades with it. */
  chrome: ReactNode;
  children: ReactNode;
}) {
  const route = useParams<{ projectId?: string }>();
  const shownFlow = flow ?? route?.projectId ?? null;
  const [enters] = useState(() => {
    // Read before the card's parts read `last`: they render after it.
    if (shownFlow === null) return !last.entered;
    const another =
      shownFlow === "new" || (last.flow !== null && last.flow !== "new" && last.flow !== shownFlow);
    if (another) Object.assign(last, FORGOTTEN);
    last.flow = shownFlow;
    return !last.entered;
  });
  const [place, setPlace] = useState(() =>
    last.step ? { index: last.step.index, total: last.step.total } : null,
  );
  const shown = useRef<Shown | null>(last.step);
  const ghosts = useRef<HTMLDivElement>(null);

  // Also when Next shows a hidden card again after a leave reset: the card says whose flow it is.
  useLayoutEffect(() => {
    if (shownFlow !== null) last.flow = shownFlow;
  }, [shownFlow]);
  useLayoutEffect(() => {
    last.entered = true;
    mountedFrames += 1;
    return () => {
      mountedFrames -= 1;
      // A new route's card mounts in the same commit; with none, the person left the flow.
      queueMicrotask(() => {
        if (mountedFrames === 0) Object.assign(last, FORGOTTEN);
      });
    };
  }, []);

  const api = useRef<FrameApi>({
    arrive(step, node) {
      const way = stepWay(shown.current, step);
      shown.current = step;
      last.step = step;
      setPlace({ index: step.index, total: step.total });
      const ghost = last.ghost;
      last.ghost = null;
      const layer = ghosts.current;
      if (!way || !ghost || !layer) return;
      play(way, ghost, node, layer);
      focusStep(node);
    },
  }).current;

  return (
    <div
      data-onboarding-flow
      className={cn("relative z-10", enters && "onboarding-frame-enter", className)}
    >
      <div className={card}>
        {chrome}
        <FlowProgress place={place} />
        <SmoothHeight>
          {/* The step that left: under the new one, inert, gone when its fade ends. */}
          <div
            ref={ghosts}
            aria-hidden
            inert
            className="pointer-events-none absolute inset-x-0 top-0 p-1"
          />
          <FrameContext.Provider value={api}>{children}</FrameContext.Provider>
        </SmoothHeight>
      </div>
    </div>
  );
}

/** The hairline along the top of the card: it fills to the step's place as the steps go by. */
function FlowProgress({ place }: { place: { index: number; total: number } | null }) {
  const fill = place ? Math.min(1, Math.max(0, place.index / Math.max(1, place.total))) : 0;
  return (
    <div
      role="progressbar"
      aria-label="Setup progress"
      aria-valuemin={1}
      aria-valuemax={place?.total}
      aria-valuenow={place?.index}
      aria-valuetext={place ? `Step ${place.index} of ${place.total}` : undefined}
      className="absolute inset-x-0 top-0 h-0.5 overflow-hidden rounded-t-2xl bg-line/40"
    >
      <div
        className="onboarding-progress h-full origin-left bg-accent"
        style={{ transform: `scaleX(${fill})` }}
      />
    </div>
  );
}

/**
 * One step's content in the card. When it mounts it tells the card, which plays the change from
 * the step before; when it unmounts it leaves a copy of itself for the next step to fade over.
 * Keyed by the step, so each step mounts its own: Next keeps the last pages hidden (in an
 * `<Activity>`) rather than removing them, or updates the page in place, and the old step must
 * still be drawn as it was when its copy is taken.
 */
export function StepContent(props: {
  step: string;
  /** The step's place in the flow, from one: it says the way, forward or back. */
  index: number;
  total: number;
  children: ReactNode;
}) {
  return <StepBody key={props.step} {...props} />;
}

function StepBody({
  step,
  index,
  total,
  children,
}: {
  step: string;
  index: number;
  total: number;
  children: ReactNode;
}) {
  const frame = useContext(FrameContext);
  const node = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = node.current;
    if (!element) return;
    frame?.arrive({ id: step, index, total }, element);
    // When the step goes (unmounted, or hidden in Next's `<Activity>`), this runs before React
    // removes or hides it: the copy is the step as it was drawn.
    return () => {
      last.ghost = ghostOf(element);
    };
  }, [frame, step, index, total]);
  return (
    // Dims while the next step loads (Back, Continue, Skip for now mark it): the step stays usable.
    <div ref={node} data-flow-step={step} className={cn("onboarding-step", DIMMING_REGION)}>
      {children}
    </div>
  );
}

/**
 * The card's content while a step loads: the step that left, still in place (the naming step,
 * while the project's first step loads), else the outline of a step (the first load).
 */
export function FlowPending() {
  const box = useRef<HTMLDivElement>(null);
  // Known only once the step that left has gone (in this commit): read in the layout effect.
  const [copied, setCopied] = useState(false);
  useLayoutEffect(() => {
    const ghost = last.ghost;
    const element = box.current;
    if (!ghost || !element) return;
    // A copy of the copy: the step that arrives still fades over the original.
    const copy = ghost.node.cloneNode(true) as HTMLElement;
    copy.style.opacity = String(ghost.opacity);
    element.replaceChildren(copy);
    setCopied(true);
    return () => element.replaceChildren();
  }, []);
  return (
    <>
      <div ref={box} aria-hidden inert />
      {copied ? null : (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="mt-2 h-40 w-full" />
        </div>
      )}
    </>
  );
}

/**
 * The card's content at its measured height, so a change of height (a new step, a list that
 * folds) is a transition instead of a jump. CSS cannot animate to `height: auto` when only the
 * content changes, and `interpolate-size` is not in Safari: the height is read from the content
 * and set in pixels, outside React, so a step's first frame already has the old height to move
 * from. The box clips while it is smaller than the content; its padding, taken back by a negative
 * margin, keeps focus rings at the edges visible.
 */
function SmoothHeight({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = outer.current;
    const content = inner.current;
    if (!box || !content) return;
    if (last.height !== null) box.style.height = `${last.height}px`;
    const measure = () => {
      const next = content.offsetHeight;
      last.height = next;
      box.style.height = `${next}px`;
    };
    // Lay out the start height first, so the change to the new one is a transition.
    void box.offsetHeight;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={outer} className="onboarding-height relative -m-1 overflow-hidden">
      {/* `relative`: the step's copy sits on the content's box. */}
      <div ref={inner} className="relative p-1">
        {children}
      </div>
    </div>
  );
}

/**
 * The step that left, cloned as it was drawn: its fields' values and scroll places too, no ids
 * (the new step's labels, portals and links must not find the copy), at the opacity it had.
 */
function ghostOf(element: HTMLElement): Ghost {
  const node = element.cloneNode(true) as HTMLElement;
  const fields = element.querySelectorAll("input, textarea, select");
  node.querySelectorAll("input, textarea, select").forEach((field, at) => {
    const from = fields[at] as HTMLInputElement | undefined;
    if (!from) return;
    (field as HTMLInputElement).value = from.value;
    if ("checked" in from) (field as HTMLInputElement).checked = from.checked;
  });
  for (const withId of [node, ...node.querySelectorAll("[id]")]) withId.removeAttribute("id");
  node.removeAttribute("data-flow-step");
  // Moving, then gone: what scrolled inside the step keeps its place in the copy.
  const scrolled = [...element.querySelectorAll("*")].flatMap((from, at) =>
    from.scrollTop || from.scrollLeft ? [{ at, top: from.scrollTop, left: from.scrollLeft }] : [],
  );
  if (scrolled.length > 0) {
    const all = node.querySelectorAll("*");
    requestAnimationFrame(() => {
      for (const { at, top, left } of scrolled) all[at]?.scrollTo({ top, left });
    });
  }
  const opacity = Number.parseFloat(getComputedStyle(element).opacity);
  return { node, opacity: Number.isFinite(opacity) ? opacity : 1 };
}

/** Plays a change of step: the copy of the old one leaves, the new one comes in. */
function play(
  way: NonNullable<ReturnType<typeof stepWay>>,
  ghost: Ghost,
  incoming: HTMLElement,
  layer: HTMLElement,
) {
  const motion = stepChoreography(way, {
    reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    shift: window.innerWidth >= SHIFT_MIN_WIDTH ? SHIFT_PX : 0,
    from: ghost.opacity,
  });
  // A change that interrupts another: the older copy goes at once.
  for (const old of layer.children) for (const running of old.getAnimations()) running.cancel();
  layer.replaceChildren(ghost.node);
  const out = ghost.node.animate(motion.outgoing.keyframes as Keyframe[], {
    duration: motion.outgoing.duration,
    delay: motion.outgoing.delay,
    easing: motion.outgoing.easing,
    fill: "forwards",
  });
  out.onfinish = () => ghost.node.remove();
  incoming.animate(motion.incoming.keyframes as Keyframe[], {
    duration: motion.incoming.duration,
    delay: motion.incoming.delay,
    easing: motion.incoming.easing,
    fill: "backwards",
  });
}

/**
 * The new step takes the focus that the old one had (Back or Continue, now gone or hidden): its
 * heading, so a screen reader reads where the person is. A focus the person placed elsewhere,
 * still shown, stays.
 */
function focusStep(node: HTMLElement) {
  const active = document.activeElement;
  // A hidden element (Next keeps the last pages in a hidden `<Activity>`) has no boxes.
  const shown = active && active !== document.body && active.getClientRects().length > 0;
  if (shown) return;
  const heading = node.querySelector<HTMLElement>("h1");
  if (!heading) return;
  if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
  heading.focus({ preventScroll: true });
}
