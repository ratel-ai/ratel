import { type RefObject, useLayoutEffect } from "react";

/**
 * How a card of the setup comes and goes. The cards of the agent move with `DeckTable`, which knows
 * their order. A step of the setup is gone from the page as soon as it is done, so a copy of its sheet
 * makes the last movement: nothing of it is a card any more, and the step itself does not wait.
 */

type Leave = "under" | "away";

const LAND = "cubic-bezier(0.22, 1, 0.36, 1)";
const THROW = "cubic-bezier(0.4, 0, 0.2, 1)";
const MS = { under: 560, away: 460, drop: 620, rise: 620, fade: 150 };

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * A card that leaves the front goes out to the side and under the pile, or away for good. `stays` says
 * that it only changed its place, or that the next card takes its place without a movement.
 */
export function useSeatLeave(
  ref: RefObject<HTMLElement | null>,
  how: Leave | null,
  stays: () => boolean,
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stays` is asked when the card goes.
  useLayoutEffect(() => {
    const seat = ref.current;
    return () => {
      const table = seat?.parentElement;
      if (!seat || !table || !how || calm() || stays()) return;
      const copy = copyOf(seat);
      // After this commit the page shows what took its place.
      queueMicrotask(() => {
        if (
          !table.isConnected ||
          table.querySelector(`[data-seat="${CSS.escape(seat.dataset.seat ?? "")}"]`)
        ) {
          return;
        }
        table.append(copy);
        leave(copy, how);
      });
    };
  }, [ref, how]);
}

/** The card comes from the side and lands on the pile. */
export function useSeatDrop(ref: RefObject<HTMLElement | null>, drops: boolean): void {
  useLayoutEffect(() => {
    const seat = ref.current;
    if (!seat || !drops) return;
    if (calm()) {
      const fade = seat.animate([{ opacity: 0 }, {}], { duration: MS.fade });
      return () => fade.cancel();
    }
    const come = seat.animate(
      [
        { transform: "translate(115%, -34%) rotate(16deg)" },
        { transform: "translate(0, 0) rotate(-0.8deg)", offset: 0.82 },
        {},
      ],
      { duration: MS.drop, easing: LAND },
    );
    return () => come.cancel();
  }, [ref, drops]);
}

/** What stands beside the card comes up after it. It stands there at once on a new page. */
export function useStageRise(
  ref: RefObject<HTMLElement | null>,
  front: boolean,
  moved: boolean,
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new front card moves it.
  useLayoutEffect(() => {
    const stage = ref.current;
    if (!stage || !front || !moved) return;
    const up = stage.animate(
      [{ opacity: 0, translate: calm() ? "0 0" : "0 16px" }, {}],
      calm()
        ? { duration: MS.fade }
        : { duration: MS.rise, delay: 180, easing: LAND, fill: "backwards" },
    );
    return () => up.cancel();
  }, [ref, front]);
}

function copyOf(seat: HTMLElement): HTMLElement {
  const copy = seat.cloneNode(true) as HTMLElement;
  // It is a picture of the card: it has no name, no place in the pile and no controls.
  for (const part of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
    for (const name of [
      "id",
      "aria-labelledby",
      "data-seat",
      "data-front",
      "data-top",
      "data-card",
      "data-setup-card",
    ]) {
      part.removeAttribute(name);
    }
  }
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  copy.dataset.copy = "";
  return copy;
}

function leave(copy: HTMLElement, how: Leave): void {
  const out = "translate(107%, -5%) rotate(7deg)";
  const way =
    how === "under"
      ? copy.animate(
          [
            { transform: "none", zIndex: 60, easing: THROW },
            { transform: out, zIndex: 60, offset: 0.46 },
            { transform: out, zIndex: 0, offset: 0.461, easing: LAND },
            { transform: "translate(1.5%, 1.5%) rotate(2deg)", zIndex: 0 },
          ],
          { duration: MS.under },
        )
      : copy.animate(
          [
            { transform: "none", zIndex: 60 },
            { transform: "translate(150%, -34%) rotate(20deg)", zIndex: 60, opacity: 0 },
          ],
          { duration: MS.away, easing: THROW },
        );
  way.onfinish = () => copy.remove();
  way.oncancel = () => copy.remove();
}
