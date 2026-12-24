"use client";

import { type RefObject, useLayoutEffect, useState } from "react";
import { layoutOf, type MapLayout } from "@/lib/views/project-entities/iso/layout";
import type { SystemsMap } from "@/lib/views/project-entities/iso/model";
import type { Box } from "@/lib/views/project-entities/iso/names";
import type { Words } from "@/lib/views/project-entities/iso/places";
import type { PlannedPart } from "@/lib/views/project-entities/iso/plan";

/** The space around a control that the map leaves free, in px. */
const AROUND = 14;

/**
 * Where everything stands, for the size of the widget: null before it is on the page. It measures
 * the words and the controls, and it finds the places again for a new size.
 */
export function useMapLayout({
  root,
  names,
  map,
  plan,
}: {
  root: RefObject<HTMLDivElement | null>;
  names: RefObject<HTMLDivElement | null>;
  map: SystemsMap;
  plan: readonly PlannedPart[];
}): MapLayout | null {
  const [layout, setLayout] = useState<MapLayout | null>(null);
  useLayoutEffect(() => {
    const [widget, sheet] = [root.current, names.current];
    if (!widget || !sheet) return;
    let words = wordsIn(sheet);
    let last = "";
    const find = () => {
      const { clientWidth: width, clientHeight: height } = widget;
      if (width === 0 || height === 0) return;
      const controls = controlsIn(widget);
      const key = JSON.stringify([width, height, controls]);
      if (key === last) return;
      last = key;
      setLayout(layoutOf(map, plan, { width, height, controls, words }));
    };
    find();
    const observer = new ResizeObserver(find);
    observer.observe(widget);
    for (const control of controlsOf(widget)) observer.observe(control);
    // The words are wider or narrower in the font of the page.
    let gone = false;
    if (document.fonts.status !== "loaded")
      void document.fonts.ready.then(() => {
        if (gone) return;
        words = wordsIn(sheet);
        last = "";
        find();
      });
    return () => {
      gone = true;
      observer.disconnect();
    };
  }, [root, names, map, plan]);
  return layout;
}

// — Helpers ——————————————————————————————————————————————————————————————————

/** The width of each row of each name. The names on the map may hide a row, so a copy is measured. */
function wordsIn(names: HTMLElement): Words {
  const sheet = document.createElement("div");
  sheet.style.cssText = "position:absolute;visibility:hidden;pointer-events:none";
  sheet.setAttribute("aria-hidden", "true");
  const copies = [...names.querySelectorAll<HTMLElement>("[data-name]")].map((name) => {
    const copy = name.cloneNode(true) as HTMLElement;
    copy.removeAttribute("style");
    for (const row of copy.children) row.removeAttribute("style");
    sheet.append(copy);
    return { id: name.dataset.name ?? "", rows: copy.children };
  });
  names.append(sheet);
  const wide = (row: Element | undefined) => row?.getBoundingClientRect().width ?? 0;
  const words: Words = new Map(
    copies.map(({ id, rows }) => [
      id,
      { name: wide(rows[0]), value: wide(rows[1]), facts: wide(rows[2]) },
    ]),
  );
  sheet.remove();
  return words;
}

/** The legend is a control too, and stands next to the map in its frame. */
const controlsOf = (widget: HTMLElement) =>
  widget.parentElement?.querySelectorAll<HTMLElement>("[data-control]") ?? [];

/** The controls on the map, with the space around them. One in a corner takes the full corner. */
function controlsIn(widget: HTMLElement): Box[] {
  const outer = widget.getBoundingClientRect();
  return [...controlsOf(widget)].flatMap((control) => {
    const { left, top, right, bottom, width, height } = control.getBoundingClientRect();
    if (width === 0 || height === 0 || top >= outer.bottom) return [];
    const [x, y] = [left - outer.left, top - outer.top];
    const start = { x: x < AROUND * 2 ? 0 : x - AROUND, y: y < AROUND * 2 ? 0 : y - AROUND };
    const end = { x: right - outer.left + AROUND, y: bottom - outer.top + AROUND };
    return [{ ...start, w: end.x - start.x, h: end.y - start.y }];
  });
}
