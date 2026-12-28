import { createLucideIcon } from "lucide-react";

export const MotionBuilding = createLucideIcon("motion-building", [
  ["path", { d: "M6 21h12", className: "nv-bldg-ground", key: "ground" }],
  [
    "path",
    {
      d: "M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2",
      className: "nv-bldg-left",
      key: "left",
    },
  ],
  [
    "path",
    {
      d: "M18 21h2a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2",
      className: "nv-bldg-right",
      key: "right",
    },
  ],
  [
    "path",
    { d: "M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16", className: "nv-bldg-tower", key: "tower" },
  ],
  ["path", { d: "M10 8h4", className: "nv-bldg-window nv-bldg-window-a", key: "window-a" }],
  ["path", { d: "M10 12h4", className: "nv-bldg-window nv-bldg-window-b", key: "window-b" }],
  ["path", { d: "M14 21v-3a2 2 0 0 0-4 0v3", className: "nv-bldg-door", key: "door" }],
  [
    "circle",
    {
      cx: "4",
      cy: "14.5",
      r: "0.85",
      fill: "currentColor",
      stroke: "none",
      opacity: "0",
      className: "nv-bldg-dot nv-bldg-dot-l",
      key: "dot-l",
    },
  ],
  [
    "circle",
    {
      cx: "20",
      cy: "12.5",
      r: "0.85",
      fill: "currentColor",
      stroke: "none",
      opacity: "0",
      className: "nv-bldg-dot nv-bldg-dot-r",
      key: "dot-r",
    },
  ],
  [
    "path",
    {
      d: "M9.6 1.8a3.6 3.6 0 0 1 4.8 0",
      opacity: "0",
      strokeWidth: "1.4",
      className: "nv-bldg-signal nv-bldg-signal-a",
      key: "signal-a",
    },
  ],
  [
    "path",
    {
      d: "M8.2 1.2a5.4 5.4 0 0 1 7.6 0",
      opacity: "0",
      strokeWidth: "1.25",
      className: "nv-bldg-signal nv-bldg-signal-b",
      key: "signal-b",
    },
  ],
]);
