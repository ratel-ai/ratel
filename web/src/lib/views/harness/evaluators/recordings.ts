import { loadModelCalls } from "@/lib/views/eval-gate/calls";
import { loadRuns } from "@/lib/views/eval-gate/runs";
import type { HarnessDb } from "../queries";
import type { RecordedRun } from "./stand-in";

/**
 * The recorded runs that the stand-in agent runs again, with the text of their model calls. Call it
 * only for a project that lets Ratel read captured text.
 */
export async function loadRecordings(
  projectId: string,
  turnIds: readonly string[],
  db: HarnessDb,
): Promise<Map<string, RecordedRun>> {
  const runs = await loadRuns(projectId, turnIds, db);
  const windows = [...runs.values()].map(({ turnId, startedAt, endedAt, traceIds }) => ({
    turnId,
    startedAt: new Date(startedAt),
    endedAt: new Date(endedAt ?? startedAt),
    traceIds: traceIds ?? [],
  }));
  const calls = await loadModelCalls(projectId, windows, { withPayload: true }, db);
  return new Map(
    [...runs].map(([turnId, run]) => [turnId, { run, calls: calls.get(turnId) ?? [] }]),
  );
}
