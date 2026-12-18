import { createLucideIcon } from "lucide-react";

export const MotionBell = createLucideIcon("motion-bell", [
  [
    "path",
    {
      d: "M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326",
      className: "nv-bell-body",
      key: "body",
    },
  ],
  ["path", { d: "M10.268 21a2 2 0 0 0 3.464 0", className: "nv-bell-tongue", key: "tongue" }],
  [
    "path",
    {
      d: "M19.6 4.2a6.2 6.2 0 0 1 1.8 4.3",
      pathLength: 1,
      opacity: "0",
      className: "nv-bell-ring nv-bell-ring-r1",
      key: "ring-r1",
    },
  ],
  [
    "path",
    {
      d: "M21.4 2.4a8.8 8.8 0 0 1 2.4 6.1",
      pathLength: 1,
      opacity: "0",
      className: "nv-bell-ring nv-bell-ring-r2",
      key: "ring-r2",
    },
  ],
  [
    "path",
    {
      d: "M4.4 4.2a6.2 6.2 0 0 0-1.8 4.3",
      pathLength: 1,
      opacity: "0",
      className: "nv-bell-ring nv-bell-ring-l1",
      key: "ring-l1",
    },
  ],
  [
    "path",
    {
      d: "M2.6 2.4a8.8 8.8 0 0 0-2.4 6.1",
      pathLength: 1,
      opacity: "0",
      className: "nv-bell-ring nv-bell-ring-l2",
      key: "ring-l2",
    },
  ],
  [
    "circle",
    {
      cx: "19.3",
      cy: "4.5",
      r: "2.3",
      fill: "currentColor",
      stroke: "none",
      opacity: "0",
      className: "nv-bell-dot",
      key: "dot",
    },
  ],
]);
