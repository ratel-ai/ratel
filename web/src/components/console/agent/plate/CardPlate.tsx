"use client";

import { cn } from "@ratel/design-system/cn";
import { PAPERS, type Paper } from "@ratel/design-system/paper";
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PlateFrame } from "@/lib/views/home/plates/frame";
import type { PlatePicture } from "@/lib/views/home/plates/points";

/**
 * The engraved picture of a card. It fills its place, which has a position and a size of its own, and
 * lies on the paper that the card has: the canvas is clear between the lines. The press that draws it
 * loads after the page, so the place is empty before that. Nothing runs when the picture stands still.
 *
 * It is decoration. The count of a test, the name of a limit and each other word stand over it as text
 * of the page, at the places that `platePoints` gives for the same picture and frame.
 */

type Press = typeof import("@/lib/views/home/plates");

let press: Promise<Press> | null = null;
/** Loads the press one time for the page. A load that failed starts again with the next picture. */
const loadPress = () => {
  press ??= import("@/lib/views/home/plates").catch((error) => {
    press = null;
    throw error;
  });
  return press;
};

/** Two pixels for one CSS px, at each screen: a hairline needs them, and more cost time and show nothing. */
const DENSITY = 2;
/** The moons that only the fix fills start when most of the ink is there. In ms. */
const FILL = { after: 450, each: 190, most: 1600 };

export type CardPlateProps = Pick<PlateFrame, "place" | "words"> & {
  picture: PlatePicture;
  paper: Paper;
  /** The place in the ring of the case that a person points at: `moonOfCase` gives it. */
  pointed?: number | null;
  /** The last state, with no movement: a card behind another one. It moves when it comes to the front. */
  still?: boolean;
  className?: string;
};

export function CardPlate({
  picture,
  paper,
  place,
  words,
  pointed = null,
  still = false,
  className,
}: CardPlateProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(canvas);
  const engine = usePress();
  // The same data and the same place are the same picture, also in a new object.
  const key = JSON.stringify([picture, place, words.top, words.bottom, size]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for all that the plate reads.
  const plate = useMemo(
    () => (engine && size ? engine.plateOf(picture, { ...size, place, words }) : null),
    [engine, key],
  );
  /** What the canvas shows, for a change of only a part of it. */
  const shown = useRef<{ plate: typeof plate; paper: Paper; pointed: number | null } | null>(null);
  const now = useRef(pointed);
  now.current = pointed;
  const moved = useRef(false);

  useLayoutEffect(() => {
    const node = canvas.current;
    const context = node?.getContext("2d");
    if (!node || !context || !engine || !plate || !size) return;
    const colors = PAPERS[paper];
    const draw = (filled: number, region?: Parameters<Press["printPlate"]>[5]) =>
      engine.printPlate(context, plate, colors, { filled, pointed: now.current }, DENSITY, region);
    node.width = Math.round(size.width * DENSITY);
    node.height = Math.round(size.height * DENSITY);
    // A card that lay behind shows its picture already: only its last moons fill, the ink stays.
    const isNew = shown.current === null;
    shown.current = { plate, paper, pointed: now.current };
    const moves =
      !still && !moved.current && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (moves) moved.current = true;
    draw(moves ? 0 : plate.fills);
    if (!moves) return;
    node.style.setProperty("--plate-x", `${plate.focus.x}px`);
    node.style.setProperty("--plate-y", `${plate.focus.y}px`);
    if (isNew) node.classList.add("card-plate-in");
    if (plate.fills === 0) return;
    // One moon after the other. Only what stands near a moon that changes is drawn again.
    const long = Math.min(FILL.most - FILL.after, FILL.each * plate.fills);
    let from: number | null = null;
    let last = 0;
    let frame = requestAnimationFrame(function fill(time) {
      from ??= time + FILL.after;
      const filled = Math.min(1, Math.max(0, (time - from) / long)) * plate.fills;
      if (filled >= plate.fills) {
        frame = 0;
        draw(plate.fills);
        return;
      }
      for (let order = Math.floor(last); order < filled; order++) {
        const index = plate.fillAt(order);
        const region = index === null ? null : plate.near(index);
        if (region) draw(filled, region);
      }
      last = filled;
      frame = requestAnimationFrame(fill);
    });
    return () => {
      if (frame === 0) return;
      cancelAnimationFrame(frame);
      // Not one frame came: the next picture of this card still moves.
      if (from === null) moved.current = false;
      // The movement stopped before its end: the picture still says all that the data says.
      draw(plate.fills);
    };
  }, [engine, plate, paper, size, still]);

  // A new case under the pointer changes two moons, not the picture.
  useLayoutEffect(() => {
    const last = shown.current;
    const context = canvas.current?.getContext("2d");
    if (!context || !engine || !plate || last?.plate !== plate || last.pointed === pointed) return;
    shown.current = { ...last, pointed };
    for (const index of [last.pointed, pointed]) {
      const region = index === null ? null : plate.near(index);
      if (!region) continue;
      const state = { filled: plate.fills, pointed };
      engine.printPlate(context, plate, PAPERS[last.paper], state, DENSITY, region);
    }
  }, [engine, plate, pointed]);

  return (
    <canvas
      ref={canvas}
      aria-hidden
      onAnimationEnd={(event) => event.currentTarget.classList.remove("card-plate-in")}
      className={cn("pointer-events-none absolute inset-0 block size-full", className)}
    />
  );
}

function usePress(): Press | null {
  const [loaded, setLoaded] = useState<Press | null>(null);
  useEffect(() => {
    let isHere = true;
    loadPress().then(
      (module) => isHere && setLoaded(module),
      // With no picture the card still has its words and its evidence.
      () => {},
    );
    return () => {
      isHere = false;
    };
  }, []);
  return loaded;
}

/** The size of the place in whole px. */
function useSize(node: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const element = node.current;
    if (!element) return;
    const measure = () => {
      const [width, height] = [element.clientWidth, element.clientHeight];
      setSize((last) => {
        if (width === 0 || height === 0) return last;
        return last?.width === width && last.height === height ? last : { width, height };
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [node]);
  return size;
}
