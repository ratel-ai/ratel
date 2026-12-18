import { createLucideIcon } from "lucide-react";

export const MotionSparkles = createLucideIcon("motion-sparkles", [
  [
    "path",
    {
      d: "M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z",
      className: "nv-spark-star",
      key: "star",
    },
  ],
  ["path", { d: "M20 2v4M22 4h-4", className: "nv-spark-plus", key: "plus" }],
  ["circle", { cx: "4", cy: "20", r: "2", className: "nv-spark-dot", key: "dot" }],
  [
    "path",
    { d: "M7.5 7.5h.01", opacity: "0", className: "nv-spark-bit nv-spark-bit-a", key: "bit-a" },
  ],
  [
    "path",
    { d: "M16.5 16.5h.01", opacity: "0", className: "nv-spark-bit nv-spark-bit-b", key: "bit-b" },
  ],
]);
