"use client";

import { useEffect, useRef } from "react";

/** The lines of the ground, and the points of each one. */
const LINES = 15;
const POINTS = 80;
const WIDTH = 800;
const HEIGHT = 72;
/** Over the ground, for the crest of the wave. */
const ABOVE = 20;
/** The time that the wave of the first run needs to cross the ground, in ms. */
export const WAVE_MS = 1_150;

/**
 * The ground that Ratel listens to for the first run: flat lines with one small rise. It stands still
 * until the run is here. Then one wave goes through it, one time (`heard`).
 */
export function ListeningGround({ heard = false }: { heard?: boolean }) {
  const ground = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const lines = ground.current?.querySelectorAll("path");
    if (!heard || !lines) return;
    const start = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const share = Math.min(1, Math.max(0, (now - start) / WAVE_MS));
      for (const [line, path] of lines.entries()) path.setAttribute("d", lineOf(line, share));
      if (share < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [heard]);
  return (
    <svg
      ref={ground}
      aria-hidden="true"
      className="setup-ground"
      data-heard={heard ? "" : undefined}
      viewBox={`0 ${-ABOVE} ${WIDTH} ${HEIGHT + ABOVE}`}
      preserveAspectRatio="none"
    >
      {STILL.map((d) => (
        <path key={d} d={d} vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
}

/** One line. `wave` is how far the wave is on its way, from 0 to 1: at both ends it is out of view. */
function lineOf(line: number, wave = 0): string {
  const deep = line / (LINES - 1);
  const top = wave * 1.5 - 0.25;
  const force = 24 * (1 - deep * 0.7);
  return Array.from({ length: POINTS + 1 }, (_, point) => {
    const x = point / POINTS;
    const rise = bump((x - 0.4) / 0.075) * (1 - deep) ** 1.6 * 11;
    // The lines further down feel it a little later.
    const quake = wave > 0 && wave < 1 ? bump((x - top + deep * 0.05) / 0.09) * force : 0;
    const y = 14 + deep * (HEIGHT - 20) - rise - quake + Math.sin(x * 21 + line * 1.9) * 0.7;
    return `${point ? "L" : "M"}${(x * WIDTH).toFixed(1)} ${y.toFixed(2)}`;
  }).join("");
}

const bump = (away: number) => Math.exp(-away * away) * Math.cos(away * 2.6);

const STILL = Array.from({ length: LINES }, (_, line) => lineOf(line));
