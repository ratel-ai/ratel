import { createLucideIcon } from "lucide-react";

/*
 * The rail's glyphs, drawn as Lucide draws them but cut into parts that move on their own
 * (`nav-icon-motion.css`). At rest each one looks like its Lucide original. A part that only
 * shows while moving (a sound wave, a spark) starts at `opacity: 0`; a part that moves over a
 * copy of itself (a page, the echo of the heart) sits on that copy, so it can't be seen at rest.
 */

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

const HEART =
  "M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5";

export const MotionHeartPulse = createLucideIcon("motion-heart-pulse", [
  ["path", { d: HEART, opacity: "0", className: "nv-heart-echo", key: "echo" }],
  ["path", { d: HEART, className: "nv-heart", key: "heart" }],
  [
    "path",
    {
      d: "M3.22 13H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27",
      pathLength: 1,
      className: "nv-heart-line",
      key: "line",
    },
  ],
]);

const TRACE =
  "M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2";

export const MotionActivity = createLucideIcon("motion-activity", [
  ["path", { d: TRACE, pathLength: 1, className: "nv-trace-line", key: "line" }],
  ["path", { d: TRACE, pathLength: 1, opacity: "0", className: "nv-trace-pen", key: "pen" }],
]);

export const MotionBuilding = createLucideIcon("motion-building", [
  [
    "path",
    {
      d: "M6 10H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2",
      className: "nv-bldg-base",
      key: "base",
    },
  ],
  [
    "path",
    { d: "M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16", className: "nv-bldg-tower", key: "tower" },
  ],
  ["path", { d: "M10 8h4", className: "nv-bldg-window nv-bldg-window-a", key: "window-a" }],
  ["path", { d: "M10 12h4", className: "nv-bldg-window nv-bldg-window-b", key: "window-b" }],
  ["path", { d: "M14 21v-3a2 2 0 0 0-4 0v3", className: "nv-bldg-door", key: "door" }],
]);

export const MotionOrbit = createLucideIcon("motion-orbit", [
  [
    "path",
    { d: "M20.341 6.484A10 10 0 0 1 10.266 21.85", className: "nv-orbit-ring", key: "arc-a" },
  ],
  [
    "path",
    { d: "M3.659 17.516A10 10 0 0 1 13.74 2.152", className: "nv-orbit-ring", key: "arc-b" },
  ],
  ["circle", { cx: "12", cy: "12", r: "3", className: "nv-orbit-core", key: "core" }],
  [
    "circle",
    { cx: "19", cy: "5", r: "2", className: "nv-orbit-moon nv-orbit-moon-a", key: "moon-a" },
  ],
  [
    "circle",
    { cx: "5", cy: "19", r: "2", className: "nv-orbit-moon nv-orbit-moon-b", key: "moon-b" },
  ],
]);

export const MotionRotateCcw = createLucideIcon("motion-rotate-ccw", [
  [
    "path",
    {
      d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8",
      pathLength: 1,
      className: "nv-rewind-arc",
      key: "arc",
    },
  ],
  ["path", { d: "M3 3v5h5", className: "nv-rewind-head", key: "head" }],
]);

export const MotionLayoutDashboard = createLucideIcon("motion-layout-dashboard", [
  [
    "rect",
    { width: "7", height: "9", x: "3", y: "3", rx: "1", className: "nv-tile nv-tile-a", key: "a" },
  ],
  [
    "rect",
    { width: "7", height: "5", x: "14", y: "3", rx: "1", className: "nv-tile nv-tile-b", key: "b" },
  ],
  [
    "rect",
    {
      width: "7",
      height: "9",
      x: "14",
      y: "12",
      rx: "1",
      className: "nv-tile nv-tile-c",
      key: "c",
    },
  ],
  [
    "rect",
    { width: "7", height: "5", x: "3", y: "16", rx: "1", className: "nv-tile nv-tile-d", key: "d" },
  ],
]);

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

const PAGE =
  "M12 5a5 5 0 0 1 4-1.998L20.001 3A2 2 0 0 1 22 5v12a2 2 0 0 1-1.999 2H16a5 5 0 0 0-4 2";

export const MotionBookOpen = createLucideIcon("motion-book-open", [
  ["path", { d: "M12 5v16", className: "nv-book-spine", key: "spine" }],
  [
    "path",
    {
      d: "M20.001 19A2 2 0 0022 17V5a2 2 0 00-1.999-2L16 3.002A5 5 0 0012 5a5 5 0 00-4-2H4a2 2 0 00-2 2v12a2 2 0 001.999 2H8a5 5 0 014 2 5 5 0 014-2z",
      className: "nv-book-cover",
      key: "cover",
    },
  ],
  ["path", { d: PAGE, className: "nv-book-page nv-book-page-a", key: "page-a" }],
  ["path", { d: PAGE, className: "nv-book-page nv-book-page-b", key: "page-b" }],
]);

export const MotionBot = createLucideIcon("motion-bot", [
  ["path", { d: "M12 8V4H8", className: "nv-bot-antenna", key: "antenna" }],
  [
    "rect",
    { width: "16", height: "12", x: "4", y: "8", rx: "2", className: "nv-bot-head", key: "head" },
  ],
  ["path", { d: "M2 14h2", className: "nv-bot-ear nv-bot-ear-l", key: "ear-l" }],
  ["path", { d: "M20 14h2", className: "nv-bot-ear nv-bot-ear-r", key: "ear-r" }],
  ["path", { d: "M15 13v2", className: "nv-bot-eye", key: "eye-r" }],
  ["path", { d: "M9 13v2", className: "nv-bot-eye", key: "eye-l" }],
]);

export const MotionSettings = createLucideIcon("motion-settings", [
  [
    "path",
    {
      d: "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915",
      className: "nv-gear",
      key: "gear",
    },
  ],
  ["circle", { cx: "12", cy: "12", r: "3", className: "nv-gear-hub", key: "hub" }],
]);
