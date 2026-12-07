import type { RunTriage } from "@/lib/agents/runtime/run";
import type { getDb } from "@/lib/platform/db/client";
import type { Routine, RunEvent } from "../types";
import { codeChangeOf, codeChangeTriage, readChangeDigest } from "./code-change";
import { systemRoutine } from "./definitions";
import { readSweepDigest, sweepTriage } from "./sweep";

/**
 * The triage of a system routine's run: the sweep's digest and its rules (`sweep.ts`), the code
 * change and its digest (`code-change.ts`, from the run's events), or the routine's own triage
 * instructions for the cheap model. Null for any other routine.
 */
export async function systemTriage(
  routine: Pick<Routine, "systemKey" | "projectId">,
  db: ReturnType<typeof getDb>,
  now: Date,
  events: readonly RunEvent[] = [],
): Promise<RunTriage | null> {
  const system = systemRoutine(routine.systemKey);
  if (!system) return null;
  if (system.key === "code_change_watch") {
    const change = codeChangeOf(events);
    const digest = change ? await readChangeDigest(db, routine.projectId, change, now) : null;
    return codeChangeTriage(change, digest);
  }
  if (system.key === "trace_sweep") {
    return sweepTriage(await readSweepDigest(db, routine.projectId, now));
  }
  return { system: system.triage };
}
