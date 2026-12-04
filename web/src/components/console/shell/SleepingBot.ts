import { createLucideIcon } from "lucide-react";

/**
 * A robot head asleep, eyes shut, with "z z" above it: the rail's glyph for Hallucinations (what
 * the agent dreamt up). Drawn on Lucide's 24-unit grid with its stroke, so it sits with the rest.
 */
export const SleepingBot = createLucideIcon("sleeping-bot", [
  ["rect", { x: "2", y: "9", width: "15", height: "12", rx: "2", key: "head" }],
  ["path", { d: "M9.5 9V6", key: "antenna" }],
  ["path", { d: "M5.5 14.5c.6.8 1.9.8 2.5 0", key: "eye-left" }],
  ["path", { d: "M11 14.5c.6.8 1.9.8 2.5 0", key: "eye-right" }],
  ["path", { d: "M8 18h3", key: "mouth" }],
  ["path", { d: "M17 2h5l-5 5h5", key: "z-big" }],
  ["path", { d: "M13 4h3l-3 3h3", key: "z-small" }],
]);
