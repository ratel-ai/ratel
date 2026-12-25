import {
  Bot,
  Braces,
  CircleDollarSign,
  CircleX,
  createLucideIcon,
  ListMinus,
  type LucideIcon,
  Timer,
  WholeWord,
  Wrench,
} from "lucide-react";
import type { EffectChip } from "@/lib/synthesis/tool-crafter/suggestion-model";

/**
 * One mark per thing a fix moves, the same marks the rest of the console
 * uses: a tool call is the tool's wrench, waiting a timer, a model call the
 * agent's bot. Tokens are words, so they get a word, not coins, which read as
 * money beside the dollar.
 */
export const EFFECT_ICONS: Readonly<Record<EffectChip["icon"], LucideIcon>> = {
  calls: Wrench,
  failures: CircleX,
  list: ListMinus,
  schema: Braces,
  time: Timer,
  model: Bot,
  cost: CircleDollarSign,
  tokens: WholeWord,
};

/** What each mark stands for, said to a screen reader before its figure. */
export const EFFECT_ICON_LABELS: Readonly<Record<EffectChip["icon"], string>> = {
  calls: "Tool calls",
  failures: "Failed calls",
  list: "Tool list",
  schema: "Schema",
  time: "Waiting",
  model: "Model calls",
  cost: "Cost",
  tokens: "Tokens",
};

/** What one completed task costs: lucide's clipboard, as in `ClipboardCheck`, with a euro coin at its corner in place of the check. One bar on the sign: two blur at 16px. */
export const ClipboardCoin: LucideIcon = createLucideIcon("clipboard-coin", [
  ["rect", { width: "8", height: "4", x: "8", y: "2", rx: "1", ry: "1", key: "clip" }],
  ["path", { d: "M8 4H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h1", key: "board-left" }],
  ["path", { d: "M16 4h2a2 2 0 0 1 2 2v.5", key: "board-right" }],
  ["circle", { cx: "16.5", cy: "16.5", r: "6.5", key: "coin" }],
  ["path", { d: "M19 14.2a3.2 3.2 0 1 0 0 4.6", key: "euro" }],
  ["path", { d: "M12.6 16.5h4.2", key: "euro-bar" }],
]);
