/**
 * The motion of the onboarding card from one step to the next, as data: which way the flow goes
 * and how the leaving and the arriving step move. Pure, so the card's client code
 * (`components/console/onboarding/flow/StepMotion.tsx`) only plays it.
 */

/** A step as the card shows it: its id and its place in the flow, from one. */
export type StepPlace = { id: string; index: number };

export type StepWay = "forward" | "back";

/** One keyframe of a step's content: its opacity and, unless motion is reduced, a sideways shift. */
export type StepFrame = { opacity: number; transform?: string };

export type StepTrack = {
  keyframes: StepFrame[];
  duration: number;
  delay: number;
  easing: string;
};

export type StepChoreography = {
  /** The step that leaves: a copy of it, inert, over the arriving one. */
  outgoing: StepTrack;
  /** The step that arrives: live and usable from its first frame. */
  incoming: StepTrack;
};

/**
 * The design system's `--ease-enter`, and a curve that drops fast for what leaves: the two steps
 * overlap for a few frames only, so their words do not mix.
 */
const EASE_ENTER = "cubic-bezier(0.22, 1, 0.36, 1)";
const EASE_EXIT = "cubic-bezier(0.2, 0, 0, 1)";

const OUT_MS = 140;
const IN_MS = 280;
const IN_DELAY_MS = 40;
const FADE_MS = 140;

/**
 * The way from the step shown last to the one that arrives. Null when nothing moves: the first
 * step of a visit, or the same step read again (a refresh while a step polls).
 */
export function stepWay(before: StepPlace | null, next: StepPlace): StepWay | null {
  if (!before || before.id === next.id) return null;
  return next.index < before.index ? "back" : "forward";
}

/**
 * How the two steps move. Forward, the old step leaves to the left and the new one comes in from
 * the right; back, the other way. They overlap, so the card is never empty. `from` is the old
 * step's opacity when it left (less than 1 when a change interrupts another). With reduced motion:
 * a cross-fade only (the card's height then changes at once: `step-transitions.css`).
 */
export function stepChoreography(
  way: StepWay,
  { reducedMotion, shift, from }: { reducedMotion: boolean; shift: number; from: number },
): StepChoreography {
  if (reducedMotion) {
    return {
      outgoing: {
        keyframes: [{ opacity: from }, { opacity: 0 }],
        duration: FADE_MS,
        delay: 0,
        easing: "linear",
      },
      incoming: {
        keyframes: [{ opacity: 0 }, { opacity: 1 }],
        duration: FADE_MS,
        delay: 0,
        easing: "linear",
      },
    };
  }
  const sign = way === "forward" ? 1 : -1;
  return {
    outgoing: {
      keyframes: [
        { opacity: from, transform: "translateX(0px)" },
        { opacity: 0, transform: `translateX(${-sign * shift}px)` },
      ],
      duration: OUT_MS,
      delay: 0,
      easing: EASE_EXIT,
    },
    incoming: {
      keyframes: [
        { opacity: 0, transform: `translateX(${sign * shift}px)` },
        { opacity: 1, transform: "translateX(0px)" },
      ],
      duration: IN_MS,
      delay: IN_DELAY_MS,
      easing: EASE_ENTER,
    },
  };
}
