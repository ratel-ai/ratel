import { createLucideIcon } from "lucide-react";

const STAR =
  "M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z";

export const MotionSparkles = createLucideIcon("motion-sparkles", [
  [
    "path",
    {
      d: STAR,
      fill: "currentColor",
      stroke: "none",
      opacity: "0",
      className: "nv-spark-gleam",
      key: "gleam",
    },
  ],
  ["path", { d: STAR, className: "nv-spark-main", key: "main" }],
  ["path", { d: "M20 2v4M22 4h-4", className: "nv-spark-cross", key: "cross" }],
  ["circle", { cx: "4", cy: "20", r: "2", className: "nv-spark-orb", key: "orb" }],
  [
    "path",
    {
      d: "M7.2 7.2L6 6",
      opacity: "0",
      className: "nv-spark-ray nv-spark-ray-tl",
      key: "ray-tl",
    },
  ],
  [
    "path",
    {
      d: "M16.8 7.2L18 6",
      opacity: "0",
      className: "nv-spark-ray nv-spark-ray-tr",
      key: "ray-tr",
    },
  ],
  [
    "path",
    {
      d: "M16.8 16.8L18 18",
      opacity: "0",
      className: "nv-spark-ray nv-spark-ray-br",
      key: "ray-br",
    },
  ],
  [
    "path",
    {
      d: "M7.2 16.8L6 18",
      opacity: "0",
      className: "nv-spark-ray nv-spark-ray-bl",
      key: "ray-bl",
    },
  ],
  [
    "path",
    {
      d: "M4.5 2.7v3.6M2.7 4.5h3.6",
      opacity: "0",
      className: "nv-spark-mini nv-spark-mini-a",
      key: "mini-a",
    },
  ],
  [
    "path",
    {
      d: "M19.5 17.7v3.6M17.7 19.5h3.6",
      opacity: "0",
      className: "nv-spark-mini nv-spark-mini-b",
      key: "mini-b",
    },
  ],
]);
