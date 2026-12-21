import { createLucideIcon } from "lucide-react";

export const MotionOrbit = createLucideIcon("motion-orbit", [
  [
    "path",
    { d: "M20.341 6.484A10 10 0 0 1 10.266 21.85", className: "nv-orbit-ring", key: "arc-a" },
  ],
  [
    "path",
    { d: "M3.659 17.516A10 10 0 0 1 13.74 2.152", className: "nv-orbit-ring", key: "arc-b" },
  ],
  [
    "circle",
    {
      cx: "12",
      cy: "12",
      r: "3",
      opacity: "0",
      strokeWidth: "0.75",
      className: "nv-orbit-ripple",
      key: "ripple",
    },
  ],
  ["circle", { cx: "12", cy: "12", r: "3", className: "nv-orbit-core", key: "core" }],
  [
    "circle",
    {
      cx: "12",
      cy: "12",
      r: "1",
      fill: "currentColor",
      stroke: "none",
      opacity: "0",
      className: "nv-orbit-spark",
      key: "spark",
    },
  ],
  [
    "circle",
    { cx: "19", cy: "5", r: "2", className: "nv-orbit-moon nv-orbit-moon-a", key: "moon-a" },
  ],
  [
    "circle",
    { cx: "5", cy: "19", r: "2", className: "nv-orbit-moon nv-orbit-moon-b", key: "moon-b" },
  ],
]);
