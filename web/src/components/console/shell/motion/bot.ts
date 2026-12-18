import { createLucideIcon } from "lucide-react";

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
