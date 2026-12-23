import { clamp, mix } from "@/lib/views/project-entities/iso/collections";
import type { SystemsMap } from "@/lib/views/project-entities/iso/model";
import { Spring } from "@/lib/views/project-entities/iso/motion";
import {
  type NameLetters,
  namesByWeight,
  namesWithRoom,
} from "@/lib/views/project-entities/iso/name-room";
import { type Box, nameAt, rowsAt } from "@/lib/views/project-entities/iso/names";
import type { Words } from "@/lib/views/project-entities/iso/places";
import { axesAt } from "@/lib/views/project-entities/iso/project";
import type { MapFrame } from "./scene";
import { attributesOf, shareText, stylesOf } from "./write";

/**
 * The names on the map: where each button stands, how many rows it shows, and which ones have
 * room. A name keeps its size on the screen and grows only a little, from 13 px to 15 px.
 */

const FADE = 0.32;
const GROWS = { from: 1.2, to: 2.2, most: 15 / 13 } as const;

export class NamesPainter {
  /** The boxes of the names that show, in the last frame. */
  readonly boxes = new Map<string, Box>();
  private readonly labels: Label[];
  private readonly weight: Map<string, number>;
  private shown: Set<string>;
  private fresh = true;

  constructor(
    root: HTMLElement,
    private readonly map: SystemsMap,
    private readonly words: Words,
  ) {
    this.labels = [...root.querySelectorAll<HTMLElement>("[data-name]")].map((element) => ({
      id: element.dataset.name ?? "",
      write: attributesOf(element),
      style: stylesOf(element),
      rows: [...element.children].slice(1).map((row) => stylesOf(row as HTMLElement)),
      second: new Spring(1, FADE),
      third: new Spring(0, FADE),
      clear: new Spring(1, FADE),
    }));
    this.shown = new Set(this.labels.map((label) => label.id));
    this.weight = new Map(namesByWeight(map.systems).map((id, at) => [id, at]));
  }

  /** Moves the fades; true while one moves. The first frame has none. `allRowsFrom` is for the view from above. */
  step(seconds: number, zoom: number, allRowsFrom?: number): boolean {
    let moves = this.fresh;
    for (const { id, second, third, clear } of this.labels) {
      const rows = rowsAt(zoom, this.map.system(id)?.unhealthy ?? false, allRowsFrom);
      second.to(rows >= 2 ? 1 : 0);
      third.to(rows >= 3 ? 1 : 0);
      clear.to(this.shown.has(id) ? 1 : 0);
      for (const fade of [second, third, clear]) {
        if (this.fresh) fade.set(fade.target);
        else moves = fade.step(seconds) || moves;
      }
    }
    this.fresh = false;
    return moves;
  }

  /**
   * `need` is 2 for the name under the pointer or the focus, 1 on its path. `clearness` is the
   * entrance of a name. True when a name comes or goes, so its fade needs the next frames.
   */
  paint(
    frame: MapFrame,
    controls: readonly Box[],
    need: (id: string) => 0 | 1 | 2,
    clearness: (id: string) => number,
  ): boolean {
    const { zoom, parts, origins } = frame;
    const axes = axesAt(frame.flat, zoom);
    const grown = clamp((zoom - GROWS.from) / (GROWS.to - GROWS.from));
    const size = mix(1, GROWS.most, grown * grown * (3 - 2 * grown));
    const letters: NameLetters[] = [];
    const labels = new Map(this.labels.map((label) => [label.id, label]));
    this.boxes.clear();
    parts.forEach(({ blocks }, at) => {
      const origin = origins[at]!;
      const [left, top] = [frame.x + origin.x * zoom, frame.y + origin.y * zoom];
      for (const block of blocks) {
        const label = labels.get(block.id);
        const wide = this.words.get(block.id);
        if (!label || !wide) continue;
        const { second, third, clear, style, write } = label;
        const box = nameAt(
          block,
          { name: wide.name * size, value: wide.value * size, facts: wide.facts * size },
          axes,
          1 + second.value + third.value,
        );
        const place = (own: Box) => ({ x: left + own.x, y: top + own.y, w: own.w, h: own.h });
        const isLeft = block.hangs === "left";
        const [x, y] = [toHalf(left + box.end), toHalf(top + box.y)];
        style("transform", `translate(${x}px, ${y}px)${isLeft ? " translateX(-100%)" : ""}`);
        const { lit } = frame.system(block.id);
        style("opacity", shareText(lit * clearness(block.id) * clear.value));
        const shows = this.shown.has(block.id);
        style("pointer-events", shows ? "" : "none");
        style("font-size", size === 1 ? "" : `${(13 * size).toFixed(2)}px`);
        write("data-side", block.hangs);
        const onPlate = !block.last && !isLeft;
        write("data-ground", onPlate ? "plate" : "floor");
        [second.value, third.value].forEach((own, index) => {
          const row = label.rows[index];
          row?.("display", own < 0.01 ? "none" : "");
          row?.("opacity", shareText(own));
        });
        letters.push({ id: block.id, letters: box.rows.map(place) });
        if (shows) this.boxes.set(block.id, place(box));
      }
    });
    letters.sort((a, b) => this.weight.get(a.id)! - this.weight.get(b.id)!);
    const free = namesWithRoom(letters, this.shown, controls, need);
    const changed = free.size !== this.shown.size || [...free].some((id) => !this.shown.has(id));
    this.shown = free;
    return changed;
  }
}

interface Label {
  id: string;
  write: ReturnType<typeof attributesOf>;
  style: ReturnType<typeof stylesOf>;
  rows: ReturnType<typeof stylesOf>[];
  second: Spring;
  third: Spring;
  clear: Spring;
}

/** Half a px of the page is one px of a dense screen, so the letters stay sharp. */
const toHalf = (value: number): number => Math.round(value * 2) / 2;
