import { createLucideIcon } from "lucide-react";

export const MotionHouse = createLucideIcon("motion-house", [
  [
    "path",
    {
      d: "M9.5 21v-7.5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V21z",
      fill: "currentColor",
      stroke: "none",
      opacity: "0",
      className: "nv-house-glow",
      key: "glow",
    },
  ],
  [
    "circle",
    {
      cx: "12",
      cy: "7.8",
      r: "1.45",
      fill: "currentColor",
      stroke: "none",
      opacity: "0",
      className: "nv-house-attic",
      key: "attic",
    },
  ],
  [
    "circle",
    {
      cx: "17",
      cy: "4.8",
      r: "1.45",
      fill: "currentColor",
      stroke: "none",
      opacity: "0",
      className: "nv-house-puff nv-house-puff-a",
      key: "puff-a",
    },
  ],
  [
    "circle",
    {
      cx: "17",
      cy: "4.8",
      r: "1.15",
      fill: "currentColor",
      stroke: "none",
      opacity: "0",
      className: "nv-house-puff nv-house-puff-b",
      key: "puff-b",
    },
  ],
  [
    "path",
    {
      d: "M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
      className: "nv-house-shell",
      key: "shell",
    },
  ],
  [
    "path",
    {
      d: "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8",
      className: "nv-house-doorway",
      key: "doorway",
    },
  ],
  [
    "path",
    {
      d: "M9.6 20.5v-7.2a0.6 0.6 0 0 1 0.6-0.6h3.6a0.6 0.6 0 0 1 0.6 0.6v7.2z",
      fill: "currentColor",
      fillOpacity: "0.28",
      strokeWidth: "1.2",
      opacity: "0",
      className: "nv-house-leaf",
      key: "leaf",
    },
  ],
]);
