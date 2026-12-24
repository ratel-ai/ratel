import { createLucideIcon } from "lucide-react";

export const MotionSettings = createLucideIcon("motion-settings", [
  [
    "path",
    {
      d: "M17.15 3.08l.7-1.22M17.15 20.92l.7 1.22M1.7 12H.3",
      className: "nv-settings-ticks",
      opacity: "0",
      key: "ticks",
    },
  ],
  [
    "path",
    {
      d: "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915",
      className: "nv-settings-wheel",
      key: "wheel",
    },
  ],
  ["circle", { cx: "12", cy: "12", r: "3", className: "nv-settings-center", key: "center" }],
  [
    "path",
    {
      d: "M12 9.5v5",
      className: "nv-settings-slot",
      opacity: "0",
      key: "slot",
    },
  ],
]);
