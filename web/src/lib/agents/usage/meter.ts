import type { AgentBudgetAnswer, AgentBudgetCap } from "@/lib/contracts/entitlements";

/** What the Overview's budget meter shows: null while the agent has budget and no warning. */
export type BudgetMeter = {
  title: string;
  /** 0 to 100. Below 100 until the cap refuses, so a full bar always means stopped. */
  percent: number;
  status: string;
  tone: "warning" | "danger";
  resets: string | null;
};

export function budgetMeter(limit: AgentBudgetAnswer): BudgetMeter | null {
  if (limit.allowed && !limit.warning) return null;
  const cap = limit.allowed ? (limit.warning?.cap ?? "organization") : limit.cap;
  const resetsAt = limit.allowed ? (limit.warning?.resetsAt ?? null) : limit.resetsAt;
  const percent = limit.allowed
    ? Math.min(99, Math.round((limit.warning?.usedShare ?? 0) * 100))
    : 100;
  return {
    title: cap === "user" ? "Your weekly agent budget" : "Weekly agent budget",
    percent,
    status: limit.allowed ? `${percent}% used` : "Limit reached",
    tone: limit.allowed ? "warning" : "danger",
    resets: resetsAt ? `Resets ${resetDay(resetsAt)}` : null,
  };
}

/** A used budget in one line of the console, from the data of the refusal. */
export function budgetUsedLine({
  cap,
  resetsAt,
}: {
  cap: AgentBudgetCap;
  resetsAt: string | null;
}): string {
  const used = cap === "user" ? "Your agent budget is used." : "The agent’s budget is used.";
  return resetsAt ? `${used} It resets on ${resetDay(resetsAt)}.` : used;
}

/** The day a budget resets, the same on the server and in the browser: "Wed 16 Dec". */
export function resetDay(at: string | Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(at));
}
