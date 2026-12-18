import { createLucideIcon } from "lucide-react";

export const MotionBell = createLucideIcon("motion-bell", [
  [
    "path",
    {
      d: "M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326",
      className: "nv-bell",
      key: "bell",
    },
  ],
  ["path", { d: "M10.268 21a2 2 0 0 0 3.464 0", className: "nv-bell-clapper", key: "clapper" }],
  [
    "path",
    {
      d: "M20.5 3.5c1 1 1.5 2.5 1.5 4",
      pathLength: 1,
      opacity: "0",
      className: "nv-bell-wave nv-bell-wave-r",
      key: "wave-r",
    },
  ],
  [
    "path",
    {
      d: "M3.5 3.5C2.5 4.5 2 6 2 7.5",
      pathLength: 1,
      opacity: "0",
      className: "nv-bell-wave nv-bell-wave-l",
      key: "wave-l",
    },
  ],
]);
