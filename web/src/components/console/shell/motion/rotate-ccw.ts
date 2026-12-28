import { createLucideIcon } from "lucide-react";

export const MotionRotateCcw = createLucideIcon("motion-rotate-ccw", [
  [
    "path",
    {
      d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8",
      pathLength: 1,
      className: "nv-rotate-ccw-arc",
      key: "arc",
    },
  ],
  ["path", { d: "M3 3v5h5", className: "nv-rotate-ccw-head", key: "head" }],
  [
    "path",
    {
      d: "M9.5 9.5l5 5",
      opacity: "0",
      className: "nv-rotate-ccw-err nv-rotate-ccw-err-a",
      key: "err-a",
    },
  ],
  [
    "path",
    {
      d: "M14.5 9.5l-5 5",
      opacity: "0",
      className: "nv-rotate-ccw-err nv-rotate-ccw-err-b",
      key: "err-b",
    },
  ],
  [
    "path",
    {
      d: "M8.4 12.2l2.4 2.5 4.8-5.2",
      pathLength: 1,
      opacity: "0",
      className: "nv-rotate-ccw-ok",
      key: "ok",
    },
  ],
  [
    "path",
    {
      d: "M19.5 4.5l1.5-1.5",
      opacity: "0",
      className: "nv-rotate-ccw-glint nv-rotate-ccw-glint-a",
      key: "glint-a",
    },
  ],
  [
    "path",
    {
      d: "M21.2 7.5l1.6-.3",
      opacity: "0",
      className: "nv-rotate-ccw-glint nv-rotate-ccw-glint-b",
      key: "glint-b",
    },
  ],
]);
