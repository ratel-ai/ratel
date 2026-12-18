import { createLucideIcon } from "lucide-react";

const TRACE =
  "M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2";

export const MotionActivity = createLucideIcon("motion-activity", [
  ["path", { d: TRACE, pathLength: 1, className: "nv-trace-line", key: "line" }],
  ["path", { d: TRACE, pathLength: 1, opacity: "0", className: "nv-trace-pen", key: "pen" }],
]);
