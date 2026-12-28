import type { WindowDays } from "@/lib/readings/trace-signals/view";
import { parseSentimentWindow } from "@/lib/views/traces/sentiment/page-paths";

/** The Agent feedback page's address: its window and the target it is narrowed to. */

const DEFAULT_WINDOW_DAYS: WindowDays = 30;
const MAX_TARGET = 200;

/** The window an address asks for: a month by default, within the plan's. */
export const parseFeedbackWindow = parseSentimentWindow;

/** The target an address asks for, or undefined for all of them. */
export function parseFeedbackTarget(
  raw: string | readonly string[] | undefined,
): string | undefined {
  const value = typeof raw === "string" ? raw : raw?.[0];
  return value?.trim().slice(0, MAX_TARGET) || undefined;
}

export function agentFeedbackHref(
  projectId: string,
  options: { days?: WindowDays; target?: string } = {},
): string {
  const query = new URLSearchParams();
  if (options.days && options.days !== DEFAULT_WINDOW_DAYS) query.set("days", String(options.days));
  if (options.target) query.set("tool", options.target);
  const text = query.toString();
  const path = `/project/${encodeURIComponent(projectId)}/health/agent-feedback`;
  return text ? `${path}?${text}` : path;
}
