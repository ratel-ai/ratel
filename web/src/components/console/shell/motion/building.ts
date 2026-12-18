import { createLucideIcon } from "lucide-react";

export const MotionBuilding = createLucideIcon("motion-building", [
  [
    "path",
    {
      d: "M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2",
      className: "nv-bldg-base",
      key: "base",
    },
  ],
  [
    "path",
    { d: "M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16", className: "nv-bldg-tower", key: "tower" },
  ],
  ["path", { d: "M10 8h4", className: "nv-bldg-window nv-bldg-window-a", key: "window-a" }],
  ["path", { d: "M10 12h4", className: "nv-bldg-window nv-bldg-window-b", key: "window-b" }],
  ["path", { d: "M14 21v-3a2 2 0 0 0-4 0v3", className: "nv-bldg-door", key: "door" }],
]);
