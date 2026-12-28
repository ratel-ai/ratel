import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { ConfigRead, RunTokenConfig } from "@/lib/catalog/agent-config/pull-route-handler";
import { pinnedPrompts } from "@/lib/catalog/agent-config/queries";
import { getDb } from "@/lib/platform/db/client";
import { createDrizzleRunStore } from "./adapters/drizzle-run-store";
import { sandboxesEnabledForProject, sandboxesOffForAll } from "./gate";
import type { RunStore } from "./ports/run-store";
import { type ConfigReadPrompt, sandboxRunConfigReads, sandboxRuns } from "./schema";

/**
 * The agent config of a sandbox run (#810, RTL-2304). A run token reads its own project's
 * published prompts and models from `/v1/agent-config`, read-only, while the run lives, with the
 * run's pinned prompt versions in place of the live ones. Each read is kept on the run, so a run
 * that used its code fallback shows on the run instead of only in the container's log.
 */

/** The config reads of a run, as the run's readers see them. */
export type RunConfigReads = {
  /** The pinned prompt version of each prompt name; empty: the live config. */
  pins: Record<string, string>;
  reads: { at: Date; ok: boolean; reason: string | null; prompts: ConfigReadPrompt[] }[];
  /** Why the run's prompts are not the ones it asked for, in words for a person; null when they are. */
  warning: string | null;
};

type Db = ReturnType<typeof getDb>;

export type RunTokenConfigDeps = {
  offForAll: () => boolean;
  enabled: (projectId: string) => Promise<boolean>;
  runs: () => Pick<RunStore, "findByTokenHash">;
  db: () => Db;
};

const defaultDeps: RunTokenConfigDeps = {
  offForAll: () => sandboxesOffForAll(),
  enabled: (projectId) => sandboxesEnabledForProject(projectId),
  runs: () => createDrizzleRunStore(getDb()),
  db: () => getDb(),
};

/** The run-token side of `GET /v1/agent-config`. */
export function runTokenConfig(deps: RunTokenConfigDeps = defaultDeps): RunTokenConfig {
  return {
    async find(hash) {
      if (deps.offForAll()) return null;
      const run = await deps.runs().findByTokenHash(hash);
      if (!run || !(await deps.enabled(run.projectId))) return null;
      return { runId: run.id, projectId: run.projectId, promptPins: run.promptPins };
    },
    pinned: (projectId, pins) => pinnedPrompts(projectId, pins, deps.db()),
    record: (read) => recordConfigRead(read, deps.db()),
  };
}

export async function recordConfigRead(read: ConfigRead, db: Db = getDb()): Promise<void> {
  await db.insert(sandboxRunConfigReads).values({
    projectId: read.projectId,
    runId: read.runId,
    ok: read.ok,
    reason: read.reason,
    prompts: read.prompts,
  });
}

/** The config reads of runs, oldest first, by run id. Runs with no read get an empty list. */
export async function configReadsOf(
  runs: readonly { id: string; promptPins: Record<string, string> | null }[],
  db: Db = getDb(),
): Promise<Map<string, RunConfigReads>> {
  const ids = runs.map((run) => run.id);
  const rows = ids.length
    ? await db
        .select()
        .from(sandboxRunConfigReads)
        .where(inArray(sandboxRunConfigReads.runId, ids))
        .orderBy(asc(sandboxRunConfigReads.createdAt))
    : [];
  const byRun = Map.groupBy(rows, (row) => row.runId);
  return new Map(
    runs.map((run) => {
      const reads = (byRun.get(run.id) ?? []).map((row) => ({
        at: row.createdAt,
        ok: row.ok,
        reason: row.reason,
        prompts: row.prompts,
      }));
      const pins = run.promptPins ?? {};
      return [run.id, { pins, reads, warning: configWarning(pins, reads) }];
    }),
  );
}

/**
 * Why a run did not get its pinned prompts. A run with no pin and no read is not flagged: its
 * agent may not use the agent config.
 */
export function configWarning(
  pins: Record<string, string>,
  reads: readonly { ok: boolean; reason: string | null; prompts: ConfigReadPrompt[] }[],
): string | null {
  const failed = reads.find((read) => !read.ok);
  if (failed) return `An agent-config read was refused: ${failed.reason ?? "no reason"}`;
  const names = Object.keys(pins);
  if (names.length === 0) return null;
  if (!reads.some((read) => read.ok)) {
    return "The agent did not read its prompts from Ratel: it used the code fallback.";
  }
  const served = new Set(
    reads.flatMap((read) =>
      read.prompts.filter((p) => p.pinned).map((p) => `${p.name}:${p.versionId}`),
    ),
  );
  const unread = names.filter((name) => !served.has(`${name}:${pins[name]}`));
  return unread.length ? `The run did not get the pinned version of ${unread.join(", ")}.` : null;
}

/** The runs that a project started this UTC day: what `sandbox_runs_per_day` counts. */
export async function sandboxRunsToday(projectId: string, db: Db = getDb()): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(sandboxRuns)
    .where(
      and(
        eq(sandboxRuns.projectId, projectId),
        sql`${sandboxRuns.createdAt} >= date_trunc('day', now(), 'UTC')`,
      ),
    );
  return row?.n ?? 0;
}
