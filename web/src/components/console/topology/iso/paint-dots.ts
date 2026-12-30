import { clamp, mix } from "@/lib/views/project-entities/iso/collections";
import { dotsOf } from "@/lib/views/project-entities/iso/dots";
import type { SystemsMap } from "@/lib/views/project-entities/iso/model";
import { px } from "@/lib/views/project-entities/iso/paths";
import type { Block, PlacedLine, Places } from "@/lib/views/project-entities/iso/places";
import { type Axes, onFloor, onScreen } from "@/lib/views/project-entities/iso/project";
import { lengthOf, placeOn, type Way } from "@/lib/views/project-entities/iso/way";
import type { MapFrame } from "./scene";
import { attributesOf, shareText, stylesOf } from "./write";

/** The small points that move along the lines. They have a layer of their own, so nothing else is drawn again. */

/** Their speed in px each second, and their radius on the floor. */
const DOT = { speed: 36, radius: 1.75 } as const;
/** A point appears and disappears softly on this way, next to a block. */
const SOFT = 14;

/** Moves the points by `seconds` and writes them. `show` is 0 before the lines are there, then 1. */
export type PaintDots = (
  frame: MapFrame,
  ways: ReadonlyMap<string, Way>,
  seconds: number,
  show: number,
) => void;

export function dotsPainter(
  svg: SVGSVGElement,
  map: SystemsMap,
  parts: readonly Places[],
  ways: ReadonlyMap<string, Way>,
): PaintDots {
  const lines = parts.flatMap((part, at) => part.lines.map((line) => ({ line, part: at })));
  const homes = new Map(lines.map((one) => [one.line.id, one]));
  const dots = dotsOf(
    lines.map(({ line }) => ({
      id: line.id,
      count: map.line(line.id)?.count ?? 0,
      long: lengthOf(ways.get(line.id) ?? []),
    })),
  );
  svg.replaceChildren(...dots.map(() => document.createElementNS(SVG, "ellipse")));
  const points = dots.map((dot, at) => {
    const element = svg.children[at] as SVGEllipseElement;
    element.setAttribute("class", "iso-dot");
    return { ...dot, write: attributesOf(element), style: stylesOf(element) };
  });
  return (frame, waysNow, seconds, show) => {
    const { axes, zoom, x, y, origins } = frame;
    const radius = DOT.radius * Math.max(1, Math.sqrt(zoom)) * zoom ** 0.2;
    const [rx, ry] = [radius * Math.hypot(axes.ux, axes.vx), radius * Math.hypot(axes.uy, axes.vy)];
    for (const point of points) {
      const { line, part } = homes.get(point.line)!;
      const way = waysNow.get(point.line)!;
      const [first, last] = visibleOf(way, frame.parts[part]!.blocks, line, axes);
      const long = Math.max(1, last - first);
      point.share = (point.share + (seconds * DOT.speed) / Math.sqrt(zoom) / long) % 1;
      const far = point.share * long;
      const place = placeOn(way, first + far);
      const at = onScreen(axes, place.u, place.v, place.z);
      const { lit, strong } = frame.line(point.line);
      const soft = clamp(Math.min(far, long - far) / SOFT);
      const origin = origins[part]!;
      point.write("cx", px(x + zoom * (origin.x + at.x)));
      point.write("cy", px(y + zoom * (origin.y + at.y)));
      point.write("rx", px(rx));
      point.write("ry", px(ry));
      point.style("opacity", shareText(soft * show * mix(0.35, 1, lit)));
      point.style("--strong", shareText(strong));
    }
  };
}

// — Helpers ——————————————————————————————————————————————————————————————————

const SVG = "http://www.w3.org/2000/svg";

const seen = new WeakMap<Way, { axes: Axes; range: [number, number] }>();

/** The part of a line that no block hides: from the edge of the first block to where the second one covers the floor. */
function visibleOf(
  way: Way,
  blocks: readonly Block[],
  line: PlacedLine,
  axes: Axes,
): [number, number] {
  const known = seen.get(way);
  if (known?.axes === axes) return known.range;
  const at = (id: string) => blocks.find((block) => block.id === id)!;
  const [from, to] = [at(line.from), at(line.to)];
  const [a, b] = way.slice(-2) as [Way[number], Way[number]];
  // A line that comes along u goes behind its target. A line that comes from the front does not.
  const hides = b.u > a.u ? Math.abs(onFloor(axes, 0, to.high * axes.z).u) : 0;
  const range: [number, number] = [from.side / 2 + 2, lengthOf(way) - to.side / 2 - hides - 1];
  seen.set(way, { axes, range });
  return range;
}
