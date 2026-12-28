import { createLucideIcon } from "lucide-react";

const HEART =
  "M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5";

const ECG = "M3.22 13H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27";

export const MotionHeartPulse = createLucideIcon("motion-heart-pulse", [
  ["path", { d: HEART, opacity: "0", className: "nv-heart-ring", key: "ring" }],
  [
    "path",
    {
      d: HEART,
      fill: "currentColor",
      stroke: "none",
      opacity: "0",
      className: "nv-heart-fill",
      key: "fill",
    },
  ],
  ["path", { d: HEART, className: "nv-heart-body", key: "body" }],
  ["path", { d: ECG, className: "nv-heart-base-line", key: "base-line" }],
  [
    "path",
    {
      d: ECG,
      pathLength: 1,
      opacity: "0",
      className: "nv-heart-live-line",
      key: "live-line",
    },
  ],
  [
    "circle",
    {
      cx: "0",
      cy: "0",
      r: "1.55",
      fill: "currentColor",
      stroke: "none",
      opacity: "0",
      className: "nv-heart-blip",
      key: "blip",
    },
  ],
]);
