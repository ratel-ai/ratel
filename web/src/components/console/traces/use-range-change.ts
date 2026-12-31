"use client";

import { useConsoleLocation } from "@/components/console/shell/console-location";
import { runConsoleHook } from "@/lib/contracts/console-hooks";
import { rangeBeforeHistory } from "@/lib/synthesis/traces/v2/history-limit";
import type { TraceTimeWindow } from "@/lib/synthesis/traces/v2/time-range";
import type { SearchUpdate } from "./navigation";

/**
 * Applies a time range that a person picked. When it starts before the organization's history, an
 * edition's hook answers first (`beforeOpenHistory`): `"handled"` applies nothing.
 */
export function useRangeChange(
  timeWindow: Pick<TraceTimeWindow, "history">,
  onSearchChange: (next: SearchUpdate) => void,
): (next: (current: string) => string) => Promise<void> {
  const { projectId } = useConsoleLocation();
  return async (next) => {
    const { history } = timeWindow;
    const older = history && rangeBeforeHistory(next(""), history.days, new Date());
    if (older && projectId) {
      const answer = await runConsoleHook("beforeOpenHistory", {
        organization: history.organization,
        project: { id: projectId },
        historyDays: history.days,
        range: { since: older.since.toISOString(), until: older.until.toISOString() },
      });
      if (answer === "handled") return;
    }
    onSearchChange(next);
  };
}
