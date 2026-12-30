import { and, count, desc, eq, gt, sql } from "drizzle-orm";
import { traceTurns } from "@/lib/ledger/schema";
import { resolveDataset } from "@/lib/views/evals/datasets";
import { currentVersion } from "@/lib/views/evals/domain/case";
import type { ResolvedRow } from "@/lib/views/evals/domain/dataset";
import type { DatasetStore, NewRow } from "@/lib/views/evals/ports/dataset-store";
import type { TraceSource } from "@/lib/views/evals/ports/trace-source";
import { sandboxRuns } from "@/lib/views/sandboxes/schema";
import { getHarnessRun, type HarnessDb, harnessActor, nameOf } from "./queries";
import type { HarnessCases, HarnessRefusal } from "./run";
import { type HarnessRunRow, harnessCandidates, harnessRuns } from "./schema";
import { MAX_TEST_CASES, MIN_CASES, type SplitSets, splitCases, withinLimits } from "./split";
import type { HarnessCase, SplitCase, StoredSplit } from "./types";

/**
 * The cases of a run: the newest closed turns of the project, split into three sets. With the
 * project's consent to read captured text, each case is frozen as a row of a fixed eval dataset, so
 * the sandbox runs the same input in every arm. Without it a case holds only what the ledger has:
 * its session, its time and whether it failed.
 */

/** The turns of a run: enough for a full test set (`MAX_TEST_CASES` is 30% of it) and many to learn from. */
export const CASE_LIMIT = 200;

/** The OTLP turns' key is this and their trace id (`ledger/schema.ts`). */
const OTLP_KEY = "otlp:";

export type CasesDeps = {
  db: HarnessDb;
  datasets: Pick<DatasetStore, "create" | "getByName" | "addRows" | "rows">;
  traces: TraceSource;
};

type Turn = Pick<HarnessCase, "id" | "sessionId" | "endedAt" | "failed">;

export async function prepareCases(
  run: HarnessRunRow,
  deps: CasesDeps,
): Promise<{ ok: true; datasetId: string | null; split: StoredSplit } | HarnessRefusal> {
  if (run.splitFrom) {
    const earlier = await getHarnessRun(run.projectId, run.splitFrom, deps.db);
    return earlier?.split
      ? { ok: true, datasetId: earlier.datasetId, split: withinLimits(earlier.split) }
      : { ok: false, code: "no_split", message: "The earlier run has no split to use." };
  }
  const turns = await recentTurns(run.projectId, deps.db);
  const contents = (await deps.traces.readContent(run.projectId))
    ? await contentsOf(run.projectId, turns, deps.traces)
    : null;
  // A turn with no captured input cannot run again.
  const split = splitCases(contents ? turns.filter(({ id }) => contents.has(id)) : turns, run.seed);
  if (!split.ok) return split;
  const frozen = contents ? await freeze(run, split.sets, contents, deps) : null;
  const kept = (set: readonly Turn[]) => keptCases(set, frozen?.caseIds);
  return {
    ok: true,
    datasetId: frozen?.datasetId ?? null,
    split: {
      seed: run.seed,
      train: kept(split.sets.train),
      validation: kept(split.sets.validation),
      test: kept(split.sets.test),
    },
  };
}

/**
 * The test cases of a measurement: turns from sessions that no training of the project learned from.
 * The test set of the newest run comes first, because its scores can be used again. When that set is
 * smaller than it can be, the newest such turns take its place if there are more of them.
 */
export async function prepareMeasuredCases(
  run: HarnessRunRow,
  deps: CasesDeps,
): Promise<{ ok: true; datasetId: string | null; split: StoredSplit } | HarnessRefusal> {
  const { projectId, seed } = run;
  const trainings = await deps.db
    .selectDistinct({
      id: harnessRuns.id,
      createdAt: harnessRuns.createdAt,
      datasetId: harnessRuns.datasetId,
      split: harnessRuns.split,
    })
    .from(harnessRuns)
    .innerJoin(harnessCandidates, eq(harnessCandidates.runId, harnessRuns.id))
    .where(eq(harnessRuns.projectId, projectId))
    .orderBy(desc(harnessRuns.createdAt));
  const learned = new Set(
    trainings.flatMap(({ split }) =>
      split ? [...split.train, ...split.validation].map(({ sessionId }) => sessionId) : [],
    ),
  );
  const [newest] = trainings;
  const tested = newest?.datasetId
    ? (newest.split?.test ?? []).filter((one) => one.evalCaseId && !learned.has(one.sessionId))
    : [];
  const splitOf = (test: SplitCase[]): StoredSplit => ({ seed, train: [], validation: [], test });
  const ofNewest = {
    ok: true,
    datasetId: newest?.datasetId ?? null,
    split: splitOf(tested),
  } as const;
  if (tested.length >= MAX_TEST_CASES) return ofNewest;
  const turns = (await recentTurns(projectId, deps.db)).filter(
    ({ sessionId }) => !learned.has(sessionId),
  );
  const contents = await contentsOf(projectId, turns, deps.traces);
  const fresh = turns.filter(({ id }) => contents.has(id)).slice(0, MAX_TEST_CASES);
  const most = Math.max(fresh.length, tested.length);
  if (most < MIN_CASES.test) {
    const message = `Only ${most} turns are new to both trainings. A measurement needs at least ${MIN_CASES.test}: wait for more traces.`;
    return { ok: false, code: "too_few_cases", message };
  }
  if (tested.length === most) return ofNewest;
  const test = fresh.toReversed();
  const frozen = await freeze(run, { train: [], validation: [], test }, contents, deps);
  return {
    ok: true,
    datasetId: frozen.datasetId,
    split: splitOf(keptCases(test, frozen.caseIds)),
  };
}

function keptCases(
  set: readonly Turn[],
  caseIds: ReadonlyMap<string, string> | undefined,
): SplitCase[] {
  return set.map(({ id, sessionId, endedAt, failed }) => ({
    id,
    sessionId,
    failed,
    endedAt: endedAt.toISOString(),
    evalCaseId: caseIds?.get(id) ?? null,
  }));
}

/** The cases of the run's split, with their frozen content when they have one. */
export async function loadHarnessCases(
  run: Pick<HarnessRunRow, "projectId" | "datasetId" | "split">,
  deps: Pick<CasesDeps, "datasets">,
): Promise<HarnessCases> {
  if (!run.split) throw new Error("the harness run has no split");
  const rows = run.datasetId ? await deps.datasets.rows(run.projectId, run.datasetId) : [];
  const versions = new Map(rows.map((row) => [row.id, currentVersion(row)]));
  const full = (set: readonly SplitCase[]): HarnessCase[] =>
    set.map((one) => {
      const version = one.evalCaseId ? versions.get(one.evalCaseId) : null;
      return {
        ...one,
        endedAt: new Date(one.endedAt),
        content: version
          ? {
              input: version.input,
              earlierTurns: version.earlierTurns,
              toolFixtures: version.toolFixtures,
              expectedOutput: version.expectedOutput,
            }
          : null,
        recordedOutput: version?.sourceOutput ?? null,
      };
    });
  const { train, validation, test } = run.split;
  return { train: full(train), validation: full(validation), test: full(test) };
}

/** A turn failed when a tool call failed, or when the agent searched and called nothing. */
const FAILED = sql<boolean>`(${traceTurns.errorCount} > 0 or ${traceTurns.abandoned} is true)`;

/**
 * The closed turns of the project. The runs of a sandbox are left out: they are Ratel's own tests,
 * and a method must not learn from the scoring of an earlier candidate.
 */
export function ownTurns(projectId: string) {
  return and(
    eq(traceTurns.projectId, projectId),
    eq(traceTurns.status, "closed"),
    sql`not exists (select 1 from ${sandboxRuns} where ${sandboxRuns.projectId} = ${projectId} and ${OTLP_KEY} || ${sandboxRuns.traceId} = ${traceTurns.turnKey})`,
  );
}

/** The failed turns that ended after `since`. */
export async function failedTurnsSince(
  projectId: string,
  since: Date,
  db: HarnessDb,
): Promise<number> {
  const [row] = await db
    .select({ failed: count() })
    .from(traceTurns)
    .where(and(ownTurns(projectId), gt(traceTurns.endedAt, since), FAILED));
  return row?.failed ?? 0;
}

/** The newest closed turns, the newest first. */
export async function recentTurns(
  projectId: string,
  db: HarnessDb,
  limit = CASE_LIMIT,
): Promise<Turn[]> {
  return db
    .select({
      id: traceTurns.id,
      sessionId: traceTurns.sessionId,
      endedAt: traceTurns.endedAt,
      failed: FAILED,
    })
    .from(traceTurns)
    .where(ownTurns(projectId))
    .orderBy(desc(traceTurns.endedAt), desc(traceTurns.id))
    .limit(limit);
}

/** The frozen copy of each turn that has a captured input, as a query dataset resolves it. */
async function contentsOf(
  projectId: string,
  turns: readonly Turn[],
  traces: TraceSource,
): Promise<Map<string, ResolvedRow>> {
  const resolved = await resolveDataset(
    projectId,
    { kind: "last_traces", limit: CASE_LIMIT },
    { ...traces, lastTurns: async () => turns.map(({ id }) => id) },
    { mayCopyContent: true },
  );
  return new Map(resolved.ok ? resolved.rows.map((row) => [row.turnId, row]) : []);
}

/** Keeps the cases as rows of a fixed dataset of the run. A second call finds the first dataset. */
async function freeze(
  run: HarnessRunRow,
  sets: SplitSets<Turn>,
  contents: ReadonlyMap<string, ResolvedRow>,
  { datasets }: Pick<CasesDeps, "datasets">,
): Promise<{ datasetId: string; caseIds: Map<string, string> }> {
  const { projectId } = run;
  const name = `Harness ${nameOf(run).slice(0, 40)} ${run.id.slice(0, 8)}`;
  const made = await datasets.create({
    projectId,
    name,
    description:
      "The cases of a harness run. Do not change them: the run compares its arms on them.",
    query: { kind: "fixed" },
    createdBy: harnessActor(run.id),
  });
  const dataset = made === "name_taken" ? await datasets.getByName(projectId, name) : made;
  if (!dataset) throw new Error("the dataset of the harness run is missing");
  let rows = await datasets.rows(projectId, dataset.id);
  if (rows.length === 0) {
    const newRows = (["train", "validation", "test"] as const).flatMap((set) =>
      sets[set].flatMap(({ id }): NewRow[] => {
        const content = contents.get(id);
        if (!content) return [];
        const { turnId, sourceOutput } = content;
        // Neutral: a name reaches readers that may not read captured text.
        const row = { name: `Turn ${id.slice(0, 8)}`, labels: [set], turnId, sourceOutput };
        return [{ kind: "trace", ...row, content: content.content }];
      }),
    );
    const added = await datasets.addRows(projectId, dataset.id, newRows, harnessActor(run.id));
    if (typeof added === "string") throw new Error(`the cases are not kept: ${added}`);
    rows = added;
  }
  const caseIds = new Map(
    rows.flatMap((row) => {
      const turnId = currentVersion(row)?.sourceTurnId;
      return turnId ? [[turnId, row.id] as const] : [];
    }),
  );
  return { datasetId: dataset.id, caseIds };
}
