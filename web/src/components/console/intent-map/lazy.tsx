"use client";

import dynamic from "next/dynamic";
import { MapLoader } from "@/components/console/intent-map/MapLoader";

/**
 * The drawings of the Intents lenses, each in a chunk of its own: a page that draws none of them
 * loads none of their code, nor the d3 modules they import. While a chunk loads, its place shows
 * the same frame the drawing has, so nothing around it moves.
 */

/** The box of the Map, Asks and Tools lenses, as each draws it while it measures. */
function MapFrame({ label }: { label: string }) {
  return (
    <div className="relative h-[min(640px,72dvh)] min-h-[420px] overflow-hidden rounded-lg border border-line bg-app">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 dot-grid opacity-45"
        style={{ backgroundPosition: "4px 4px" }}
      />
      <div className="absolute inset-0 flex items-center justify-center">
        <MapLoader label={label} />
      </div>
    </div>
  );
}

export const IntentMap = dynamic(
  () => import("@/components/console/intent-map/IntentMap").then((module) => module.IntentMap),
  { loading: () => <MapFrame label="Drawing the intent map" /> },
);

export const AsksPack = dynamic(
  () => import("@/components/console/intent-map/AsksPack").then((module) => module.AsksPack),
  { loading: () => <MapFrame label="Drawing the asks" /> },
);

export const ToolNetwork = dynamic(
  () => import("@/components/console/intent-map/ToolNetwork").then((module) => module.ToolNetwork),
  { loading: () => <MapFrame label="Drawing the tool network" /> },
);

export const IntentFlow = dynamic(
  () => import("@/components/console/intent-map/IntentFlow").then((module) => module.IntentFlow),
  {
    // The Flow lens's own box while it lays out.
    loading: () => (
      <div className="relative w-full">
        <div className="flex h-[348px] items-center justify-center rounded-lg border border-line">
          <MapLoader label="Drawing the flow" />
        </div>
      </div>
    ),
  },
);
