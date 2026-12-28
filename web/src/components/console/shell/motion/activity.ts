import { createLucideIcon } from "lucide-react";

// Left-to-right twin of Lucide's `activity` path so pathLength draws naturally left to right.
const TRACE_LR =
  "M2 12H4.49A2 2 0 0 0 6.41 10.54L8.76 2.18a.25.25 0 0 1 .48 0L14.76 21.82a.25.25 0 0 0 .48 0L17.59 13.46a2 2 0 0 1 1.93-1.46H22";

export const MotionActivity = createLucideIcon("motion-activity", [
  ["path", { d: TRACE_LR, opacity: "0", className: "nv-trace-ghost", key: "ghost" }],
  ["path", { d: TRACE_LR, pathLength: 1, className: "nv-trace-line", key: "line" }],
  ["path", { d: TRACE_LR, pathLength: 1, opacity: "0", className: "nv-trace-tail", key: "tail" }],
  ["path", { d: TRACE_LR, pathLength: 1, opacity: "0", className: "nv-trace-head", key: "head" }],
  [
    "circle",
    {
      cx: "9",
      cy: "1.8",
      r: "1.5",
      opacity: "0",
      strokeWidth: "1.05",
      className: "nv-trace-ping nv-trace-ping-hi",
      key: "ping-hi",
    },
  ],
  [
    "circle",
    {
      cx: "15",
      cy: "22.2",
      r: "1.5",
      opacity: "0",
      strokeWidth: "1.05",
      className: "nv-trace-ping nv-trace-ping-lo",
      key: "ping-lo",
    },
  ],
]);
