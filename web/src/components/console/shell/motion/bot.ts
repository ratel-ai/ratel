import { createLucideIcon } from "lucide-react";

export const MotionBot = createLucideIcon("motion-bot", [
  [
    "path",
    {
      d: "M5.4 3.8a2.6 2.6 0 0 1 2.4-2.4",
      className: "nv-bot-ping-a",
      opacity: "0",
      key: "ping-a",
    },
  ],
  [
    "path",
    {
      d: "M3.4 3.6a4.6 4.6 0 0 1 4.2-4.2",
      className: "nv-bot-ping-b",
      opacity: "0",
      key: "ping-b",
    },
  ],
  ["path", { d: "M12 8V4H8", className: "nv-bot-stalk", key: "stalk" }],
  [
    "rect",
    {
      width: "16",
      height: "12",
      x: "4",
      y: "8",
      rx: "2",
      className: "nv-bot-shell",
      key: "shell",
    },
  ],
  ["path", { d: "M2 14h2", className: "nv-bot-lug-l", key: "lug-l" }],
  ["path", { d: "M20 14h2", className: "nv-bot-lug-r", key: "lug-r" }],
  ["path", { d: "M9 13v2", className: "nv-bot-eye-l", key: "eye-l" }],
  ["path", { d: "M15 13v2", className: "nv-bot-eye-r", key: "eye-r" }],
]);
