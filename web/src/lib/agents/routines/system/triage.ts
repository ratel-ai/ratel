import { adminInstructions, type MembershipsOf } from "@/lib/agents/memory/admin";
import type { RunTriage } from "@/lib/agents/runtime/run";
import type { getDb } from "@/lib/platform/db/client";
import type { Routine, RunEvent } from "../types";
import { codeChangeOf, codeChangeTriage, readChangeDigest } from "./code-change";
import { FIX_RULE, systemRoutine } from "./definitions";
import { takeSteadyFailure } from "./steady";
import { findingCards, readSweepDigest, sweepCandidates, sweepTriage } from "./sweep";

/**
 * The triage of a system routine's run: the sweep's digest and its rules (`sweep.ts`), the code
 * change and its digest (`code-change.ts`, from the run's events), or the routine's own triage
 * instructions for the cheap model. Each but the code change watch, whose card is about its change,
 * gives the run the rule for a known fix, the project's cards and the admins' memory items. Null for
 * any other routine.
 */
export async function systemTriage(
  routine: Pick<Routine, "systemKey" | "projectId" | "organizationId">,
  db: ReturnType<typeof getDb>,
  now: Date,
  events: readonly RunEvent[] = [],
  membershipsOf?: MembershipsOf,
): Promise<RunTriage | null> {
  const system = systemRoutine(routine.systemKey);
  if (!system) return null;
  /** What the run reads beside the events: the project's cards, and what the admins said. */
  const known = async () =>
    (
      await Promise.all([
        findingCards(db, routine.projectId, now),
        adminInstructions(db, routine, now, membershipsOf),
      ])
    )
      .filter(Boolean)
      .join("\n");
  if (system.key === "code_change_watch") {
    const change = codeChangeOf(events);
    const digest = change ? await readChangeDigest(db, routine.projectId, change, now) : null;
    return codeChangeTriage(change, digest);
  }
  if (system.key === "trace_sweep") {
    const digest = await readSweepDigest(routine.projectId, now);
    // A sudden change goes first: a steady failure waits for a sweep that has none.
    const steady =
      digest.current.traces > 0 && sweepCandidates(digest).length === 0
        ? await takeSteadyFailure(db, routine, now)
        : null;
    const triage = sweepTriage(digest, steady);
    if (triage.quiet) return triage;
    return {
      ...triage,
      context: `${triage.context}\n${await known()}`,
      rules: FIX_RULE,
      ...(steady ? { done: steady.done } : {}),
    };
  }
  return {
    system: system.triage,
    context: await known(),
    rules: FIX_RULE,
  };
}
