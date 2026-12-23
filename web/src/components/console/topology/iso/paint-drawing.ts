import { mix } from "@/lib/views/project-entities/iso/collections";
import { lineLength, linePath, px, sideOf, slabPath } from "@/lib/views/project-entities/iso/paths";
import {
  type Block,
  type PlacedLine,
  type Places,
  type Plate,
  piecesOf,
} from "@/lib/views/project-entities/iso/places";
import {
  type Axes,
  fourDecimals,
  matrixOf,
  onScreen,
  type Point,
} from "@/lib/views/project-entities/iso/project";
import { BLOCK, PLATE, TITLE } from "@/lib/views/project-entities/iso/sizes";
import type { Corner } from "@/lib/views/project-entities/iso/street";
import { SHADE } from "./IsoDrawing";
import { BACK, type MapFrame } from "./scene";
import { attributesOf, part, shareText, stylesOf } from "./write";

/** Writes one frame of the drawing: where each thing stands, and how clear it is. */
export type PaintDrawing = (frame: MapFrame) => void;

/** A block under the pointer rises by this height, in steps. */
const LIFT = 5;
/** The icon on a block: its size as a share of the side, and the width of its lines in px. */
const GLYPH = { size: 0.62, line: 1.5 } as const;
/** The name of a plate never becomes smaller than this on the screen, in px. */
const LEAST_TITLE = 13;
/** The front corner of a slab is round, so its light side changes softly into its dark side. */
const ROUND = 0.85;

/** `parts` and the elements under `svg` are of the same layout. */
export function drawingPainter(svg: SVGSVGElement, parts: readonly Places[]): PaintDrawing {
  const camera = attributesOf(part(svg, "[data-camera]"));
  const groups = [...svg.querySelectorAll<SVGGElement>("[data-part]")];
  const painters = parts.map((places, at) => partPainter(groups[at]!, places));
  return (frame) => {
    const { x, y, zoom } = frame;
    camera("transform", `translate(${px(x)} ${px(y)}) scale(${fourDecimals(zoom)})`);
    painters.forEach((paint, at) => {
      paint(frame, frame.parts[at]!, frame.origins[at]!);
    });
  };
}

function partPainter(group: SVGGElement, first: Places) {
  const byId = <T extends { id: string }>(
    things: readonly T[],
    attribute: string,
    painter: (element: SVGElement, thing: T) => (frame: MapFrame, thing: T, home: number) => void,
  ) =>
    things.map((thing) => painter(part(group, `[${attribute}="${CSS.escape(thing.id)}"]`), thing));
  const [move, floor, deck] = [group, part(group, "[data-floor]"), part(group, "[data-deck]")].map(
    attributesOf,
  ) as [Writer, Writer, Writer];
  const plates = byId(first.plates, "data-id", (element, plate) =>
    platePainter(element, group, plate),
  );
  const lines = first.lines.map((line) => linePainter(group, line));
  const blocks = byId(first.blocks, "data-id", (element, block) =>
    blockPainter(element, group, block),
  );
  /** The number of the plate of each system. */
  const homes = new Map(
    first.blocks.map((block) => [block.id, first.plates.findIndex((plate) => holds(plate, block))]),
  );
  return (frame: MapFrame, places: Places, origin: Point) => {
    const { axes } = frame;
    move("transform", `translate(${px(origin.x)} ${px(origin.y)})`);
    const lay = matrixOf(axes);
    floor("transform", `matrix(${lay} 0 0)`);
    deck("transform", `matrix(${lay} 0 ${px(-PLATE.high * axes.z)})`);
    // A plate with no system on the path goes back too.
    const lit = places.plates.map((_, at) =>
      Math.max(
        BACK,
        ...places.blocks.flatMap(({ id }) => (homes.get(id) === at ? [frame.system(id).lit] : [])),
      ),
    );
    const homeLit = (id: string) => lit[homes.get(id) ?? -1] ?? 1;
    places.plates.forEach((plate, at) => {
      plates[at]!(frame, plate, lit[at]!);
    });
    places.lines.forEach((line, at) => {
      lines[at]!(frame, line, homeLit(line.from), homeLit(line.to));
    });
    places.blocks.forEach((block, at) => {
      blocks[at]!(frame, block, homeLit(block.id));
    });
  };
}

// — Helpers ——————————————————————————————————————————————————————————————————

type Writer = ReturnType<typeof attributesOf>;

function platePainter(element: SVGElement, group: SVGGElement, plate: Plate) {
  const id = CSS.escape(plate.id);
  const body = slabPainter(element, PLATE.corner, PLATE.high);
  const style = stylesOf(element);
  const shadeElement = part(group, `[data-plate-shade="${id}"]`);
  const image = part(shadeElement, "image");
  const [shade, picture, title] = [shadeElement, image, part(group, `[data-title="${id}"]`)].map(
    attributesOf,
  ) as [Writer, Writer, Writer];
  const [dark, words] = [image, part(group, `[data-title="${id}"]`)].map(stylesOf) as [
    Writer,
    Writer,
  ];
  const [wide, deep] = [Number(shadeElement.dataset.w), Number(shadeElement.dataset.d)];
  return (frame: MapFrame, { u, v, w, d }: Plate, lit: number) => {
    const { axes, zoom } = frame;
    const { show, sink } = frame.plate(plate.id);
    const middle = { u: u + w / 2, v: v + d / 2 };
    const place = onScreen(axes, middle.u, middle.v);
    body(axes, { x: place.x, y: place.y + sink }, w, d);
    style("--lit", shareText(lit));
    style("opacity", shareText(show));
    shade("transform", `matrix(${matrixOf(axes)} 0 0)`);
    const { plate: fall } = SHADE;
    picture(
      "transform",
      `translate(${px(middle.u + fall.u)} ${px(middle.v + fall.v)}) scale(${fourDecimals(w / wide)} ${fourDecimals(d / deep)})`,
    );
    // The shadow comes after its plate: a plate that is not there yet does not cover it.
    dark("--dark", shareText(lit * show ** 3));
    const start = onScreen(axes, u + TITLE.in, v + d + TITLE.away);
    const size = Math.max(1, LEAST_TITLE / (TITLE.size * zoom));
    title("transform", `matrix(${matrixOf(axes, size)} ${px(start.x)} ${px(start.y)})`);
    words("--lit", shareText(lit));
    words("opacity", shareText(show));
  };
}

/**
 * A line lies on its plate, goes down the edge at the street, and lies on the floor. When it calls
 * a system on another plate, it goes up again there.
 */
function linePainter(group: SVGGElement, line: PlacedLine) {
  const id = CSS.escape(line.id);
  const pieces = (["first", "floor", "second"] as const).flatMap((name) => {
    const element = group.querySelector<SVGGElement>(`[data-line="${id}"][data-piece="${name}"]`);
    if (!element) return [];
    const paths = [...element.querySelectorAll("path")].map(attributesOf);
    const write = (attribute: string, value: string) => {
      for (const path of paths) path(attribute, value);
    };
    return [{ name, write, style: stylesOf(element) }];
  });
  const falls = [...group.querySelectorAll<SVGPathElement>(`[data-fall="${id}"]`)].map(
    (element) => ({ write: attributesOf(element), style: stylesOf(element) }),
  );
  let known: PlacedLine | null = null;
  let edges: Corner[] = [];
  let longs: number[] = [];
  return (frame: MapFrame, now: PlacedLine, start: number, end: number) => {
    const { axes } = frame;
    if (known !== now) {
      const cut = piecesOf(now);
      const forms = pieces.map(({ name }) => cut[name] ?? []);
      forms.forEach((corners, at) => {
        pieces[at]!.write("d", linePath(corners));
      });
      [known, edges, longs] = [now, cut.falls, forms.map(lineLength)];
    }
    const { lit, strong, grown } = frame.line(line.id);
    const whole = longs.reduce((total, long) => total + long, 0);
    let before = 0;
    pieces.forEach(({ name, write, style }, at) => {
      style("--lit", shareText(lit));
      style("--strong", shareText(strong));
      style("--plate-lit", shareText(name === "second" ? end : start));
      const own = Math.min(longs[at]!, Math.max(0, grown * whole - before));
      write("stroke-dasharray", grown >= 1 ? "none" : `${px(own)} 9999`);
      before += longs[at]!;
    });
    const high = PLATE.high * axes.z;
    before = 0;
    falls.forEach(({ write, style }, at) => {
      const { u, v } = edges[at]!;
      const [a, b] = [-1, 1].map((side) =>
        onScreen(axes, u, v + (side * line.width) / 2, PLATE.high),
      ) as [Point, Point];
      write(
        "d",
        `M${px(a.x)} ${px(a.y)}V${px(a.y + high)}L${px(b.x)} ${px(b.y + high)}V${px(b.y)}Z`,
      );
      style("--lit", shareText(lit));
      style("--strong", shareText(strong));
      style("--plate-lit", shareText(at === 0 ? start : end));
      before += longs[at]!;
      style("opacity", grown * whole >= before - 0.01 ? "1" : "0");
    });
  };
}

/** The block of a system, with its icon on the top and its shadow on the ground. */
function blockPainter(element: SVGElement, group: SVGGElement, block: Block) {
  const { side, high } = block;
  const kind = SHADE[block.last ? "last" : "system"];
  const body = slabPainter(element, side * BLOCK.corner, high);
  const style = stylesOf(element);
  const glyphElement = part(element, "[data-glyph]");
  const isMore = glyphElement.dataset.glyph === "more";
  const [glyph, glyphStyle] = [attributesOf(glyphElement), stylesOf(glyphElement)];
  const shadeElement = part(group, `[data-block-shade="${CSS.escape(block.id)}"]`);
  const shade = attributesOf(shadeElement);
  const images = [...shadeElement.querySelectorAll("image")].map((image) => ({
    write: attributesOf(image),
    style: stylesOf(image),
  }));
  return (frame: MapFrame, { u, v, z }: Block, plateLit: number) => {
    const { axes, zoom } = frame;
    const { lit, lift, show, high: above } = frame.system(block.id);
    const place = onScreen(axes, u, v, z + lift * LIFT);
    // From above a block has no height, so it comes nearer to the eye: it becomes a little larger.
    const near = 1 + (lift * LIFT * axes.flat) / 90;
    body(axes, { x: place.x, y: place.y - above }, side * near, side * near);
    style("--lit", shareText(lit));
    style("--plate-lit", shareText(plateLit));
    style("opacity", shareText(show));
    const up = -high * axes.z;
    if (isMore) glyph("transform", `translate(0 ${px(up)})`);
    else {
      const scale = (side * GLYPH.size * near) / 24;
      const middle = onScreen(axes, 12 * scale, 12 * scale);
      glyph("transform", `matrix(${matrixOf(axes, scale)} ${px(-middle.x)} ${px(up - middle.y)})`);
      glyphStyle("--glyph", px(GLYPH.line * zoom ** 0.7));
    }
    const floor = onScreen(axes, u, v, z);
    shade("transform", `matrix(${matrixOf(axes)} ${px(floor.x)} ${px(floor.y)})`);
    const fall = `translate(${px(mix(kind.u, kind.up.u, lift))} ${px(mix(kind.v, kind.up.v, lift))})`;
    images.forEach(({ write, style: dark }, at) => {
      write("transform", fall);
      dark("--dark", (1.25 * lit * show * show * (at === 0 ? 1 - lift : lift)).toFixed(3));
    });
  };
}

/** `at` is the place of the middle of its ground on the screen, `w` and `d` are its sides. */
function slabPainter(element: SVGElement, r: number, high: number) {
  const move = attributesOf(element);
  const optional = (selector: string) => {
    const found = element.querySelector(selector);
    return found ? attributesOf(found) : null;
  };
  const [side, top, shade] = [
    part(element, "[data-side]"),
    part(element, "[data-top]"),
    part(element, "linearGradient"),
  ].map(attributesOf) as [Writer, Writer, Writer];
  const [low, highest] = [optional("[data-low]"), optional("[data-high]")];
  const [light, dark] = [part(element, ".iso-light"), part(element, ".iso-dark")].map(
    attributesOf,
  ) as [Writer, Writer];
  return (axes: Axes, at: Point, w: number, d: number) => {
    move("transform", `translate(${px(at.x)} ${px(at.y)})`);
    const { path, left, front, right } = sideOf(axes, w, d, r, high);
    const form = slabPath(w, d, r);
    const lay = `matrix(${matrixOf(axes)} 0 ${px(-high * axes.z)})`;
    side("d", path);
    top("d", form);
    top("transform", lay);
    low?.("d", path);
    highest?.("d", form);
    highest?.("transform", lay);
    shade("x1", px(left));
    shade("x2", px(right));
    const wide = right - left || 1;
    light("offset", px(Math.max(0, (front - r * ROUND - left) / wide)));
    dark("offset", px(Math.min(1, (front + r * ROUND - left) / wide)));
  };
}

const holds = ({ u, v, w, d }: Plate, block: Block): boolean =>
  !block.last && block.u > u && block.u < u + w && block.v > v && block.v < v + d;
