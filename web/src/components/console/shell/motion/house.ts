import { createLucideIcon } from "lucide-react";

export const MotionHouse = createLucideIcon("motion-house", [
  [
    "path",
    {
      d: "M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10",
      className: "nv-house-roof",
      key: "roof",
    },
  ],
  [
    "path",
    { d: "M21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9", className: "nv-house-walls", key: "walls" },
  ],
  [
    "path",
    { d: "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8", className: "nv-house-door", key: "door" },
  ],
]);
