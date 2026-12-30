import type { getDb } from "@/lib/platform/db/client";
import type { WindowDays } from "@/lib/readings/trace-signals/view";
import { loadFixEvidence, MAX_FIX_FINDINGS } from "@/lib/views/health/hallucinations/fix-evidence";
import { buildFixes, type FixRow } from "@/lib/views/health/hallucinations/fixes";
import { loadPageFindings } from "@/lib/views/health/hallucinations/page-queries";
import { loadToolNames } from "@/lib/views/health/hallucinations/tool-names";

const DAY_MS = 86_400_000;

/**
 * The causes the traces prove, from the newest findings of the window (`found` of them, with or
 * without a cause; `capped` when the window holds more); read when a page asks.
 */
export async function loadHallucinationFixes(input: {
  projectId: string;
  windowDays: WindowDays;
  now: Date;
  db: ReturnType<typeof getDb>;
  /** Aborted, the read of the conversations stops and this throws. */
  signal?: AbortSignal;
}): Promise<{ rows: FixRow[]; found: number; capped: boolean }> {
  const { projectId, now, db } = input;
  const window = { from: new Date(now.getTime() - input.windowDays * DAY_MS), to: now };
  const { findings, capped } = await loadPageFindings(projectId, window, db, MAX_FIX_FINDINGS);
  if (findings.length === 0) return { rows: [], found: 0, capped };
  const evidence = await loadFixEvidence(projectId, findings, db, input.signal);
  // Only a tool that ran for another action needs the names: which real tool was meant.
  const names = findings.some(({ kind }) => kind === "tool_action_changed")
    ? await loadToolNames(projectId, window, db)
    : [];
  const rows = buildFixes(
    findings,
    evidence,
    names.filter((tool) => tool.worked > 0),
  );
  return { rows, found: findings.length, capped };
}
