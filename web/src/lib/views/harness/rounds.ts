import { and, eq, isNull, sql } from "drizzle-orm";
import { currentVersion } from "@/lib/views/evals/domain/case";
import type { ResolvedRow } from "@/lib/views/evals/domain/dataset";
import type { DatasetStore } from "@/lib/views/evals/ports/dataset-store";
import { changedCases } from "./changed-cases";
import { armResultsOf, type HarnessDb } from "./queries";
import { partOfRun } from "./run-part";
import {
  type HarnessCandidateRow,
  type HarnessRunRow,
  harnessHardCases,
  harnessReadPoints,
  harnessRuns,
} from "./schema";
import { MAX_SAVED_CASES } from "./split";
import type { CandidateKind, SplitCase, StoredSplit } from "./types";
import { countedArms } from "./untested";

/**
 * What a part keeps from one round to the next (ADR-0039, decision 17): the point up to which its
 * tasks are read, and the hard cases that its live version repaired. The prompt part is one Catalog
 * prompt: two prompts of a project do not share a point. A project has one playbook.
 */

type Scope = { projectId: string; part: CandidateKind; promptId: string | null };

function scopeOf(
  { projectId, promptId }: Pick<HarnessRunRow, "projectId" | "promptId">,
  part: CandidateKind,
): Scope {
  return { projectId, part, promptId: part === "prompt" ? promptId : null };
}

function inScope(
  table: typeof harnessReadPoints | typeof harnessHardCases,
  { projectId, part, promptId }: Scope,
) {
  return and(
    eq(table.projectId, projectId),
    eq(table.part, part),
    promptId === null ? isNull(table.promptId) : eq(table.promptId, promptId),
  );
}

/** The time of the newest task that the last finished round of the part read. Null: no round did. */
export async function readPointOf(run: HarnessRunRow, db: HarnessDb): Promise<Date | null> {
  const part = partOfRun(run);
  if (!part) return null;
  const [row] = await db
    .select({ readUntil: harnessReadPoints.readUntil })
    .from(harnessReadPoints)
    .where(inScope(harnessReadPoints, scopeOf(run, part)));
  return row?.readUntil ?? null;
}

/** Moves the point of the part to the newest task of a round that finished. It never goes back. */
export async function markRead(run: HarnessRunRow, now: Date, db: HarnessDb): Promise<void> {
  const part = partOfRun(run);
  if (!part || !run.split) return;
  const { train, validation, test } = run.split;
  const times = [...train, ...validation, ...test].map(({ endedAt }) => Date.parse(endedAt));
  if (times.length === 0) return;
  const readUntil = new Date(Math.max(...times));
  await db
    .insert(harnessReadPoints)
    .values({ ...scopeOf(run, part), readUntil, runId: run.id, updatedAt: now })
    .onConflictDoUpdate({
      target: [harnessReadPoints.projectId, harnessReadPoints.part, harnessReadPoints.promptId],
      set: {
        readUntil: sql`greatest(${harnessReadPoints.readUntil}, excluded.read_until)`,
        runId: run.id,
        updatedAt: now,
      },
    });
}

/**
 * The sessions that a training of the part learned from, in any round, also one that was refused or
 * that failed. No case of them may test: the text can hold what the training saw there.
 */
export async function learnedSessions(run: HarnessRunRow, db: HarnessDb): Promise<Set<string>> {
  const part = partOfRun(run);
  const rounds = await db
    .select({ part: harnessRuns.part, methods: harnessRuns.methods, split: harnessRuns.split })
    .from(harnessRuns)
    .where(and(eq(harnessRuns.projectId, run.projectId), eq(harnessRuns.kind, "training")));
  return new Set(
    rounds.flatMap((one) =>
      one.split && partOfRun(one) === part
        ? [...one.split.train, ...one.split.validation].map(({ sessionId }) => sessionId)
        : [],
    ),
  );
}

/** The live version of the part that the run started from. */
export function baseVersionOf(
  run: Pick<HarnessRunRow, "baseVersion" | "basePlaybookVersion">,
  part: CandidateKind,
): number | null {
  return part === "prompt" ? run.baseVersion : run.basePlaybookVersion;
}

export type SavedCases = {
  /** The oldest first. */
  cases: SplitCase[];
  /** Their frozen content, by turn. */
  contents: Map<string, ResolvedRow>;
  /** What a reader must know. Null: nothing. */
  note: string | null;
};

/**
 * The saved hard cases of the part. They guard the version that repaired them, so they count only
 * while that version is live: a person who changed the part by hand can have changed them on purpose.
 */
export async function savedCasesOf(
  run: HarnessRunRow,
  { db, datasets }: { db: HarnessDb; datasets: Pick<DatasetStore, "rows"> },
): Promise<SavedCases> {
  const none = (note: string | null): SavedCases => ({ cases: [], contents: new Map(), note });
  const part = partOfRun(run);
  if (!part) return none(null);
  const rows = await db
    .select()
    .from(harnessHardCases)
    .where(inScope(harnessHardCases, scopeOf(run, part)))
    .orderBy(harnessHardCases.endedAt, harnessHardCases.caseId);
  if (rows.length === 0) return none(null);
  if (rows.some(({ version }) => version !== (baseVersionOf(run, part) ?? 0))) {
    return none(
      `The ${rows.length} saved hard cases of the ${part} are not checked: the version that repaired them is not live any more.`,
    );
  }
  const contents = new Map<string, ResolvedRow>();
  for (const datasetId of new Set(rows.map((row) => row.datasetId))) {
    const ofDataset = new Map(
      rows.flatMap((row) => (row.datasetId === datasetId ? [[row.evalCaseId, row.caseId]] : [])),
    );
    for (const row of await datasets.rows(run.projectId, datasetId)) {
      const turnId = ofDataset.get(row.id);
      const version = turnId && currentVersion(row);
      if (!version) continue;
      const { input, earlierTurns, toolFixtures, expectedOutput, sourceOutput } = version;
      contents.set(turnId, {
        turnId,
        content: { input, earlierTurns, toolFixtures, expectedOutput },
        sourceOutput,
      });
    }
  }
  const cases = rows
    .filter(({ caseId }) => contents.has(caseId))
    .map(({ caseId, sessionId, endedAt, failed, evalCaseId }) => ({
      id: caseId,
      sessionId,
      failed,
      endedAt: endedAt.toISOString(),
      evalCaseId,
    }));
  const gone = rows.length - cases.length;
  return {
    cases,
    contents,
    note: gone > 0 ? `${gone} saved hard cases of the ${part} are gone with their dataset.` : null,
  };
}

/** Forgets the hard cases of a part: the text that repaired them is gone. */
export async function dropHardCases(
  { projectId, kind, promptId }: Omit<Scope, "part"> & { kind: CandidateKind },
  db: HarnessDb,
): Promise<void> {
  const scope = { projectId, part: kind, promptId };
  await db.delete(harnessHardCases).where(inScope(harnessHardCases, scope));
}

/**
 * Keeps the hard cases of a version that a person accepted: the saved ones that its run checked, and
 * the test cases that failed before and pass with it. The newest `MAX_SAVED_CASES` stay, so the
 * oldest make room. No training reads a test case, so none of them was learned from.
 */
export async function saveHardCases(
  run: HarnessRunRow,
  { kind }: Pick<HarnessCandidateRow, "kind">,
  /** 0: a prompt that the Catalog does not have, or no playbook. */
  version: number,
  db: HarnessDb,
  /** `taken_back`: the version before is live again, and the cases that this one broke guard it. */
  why: "live" | "taken_back" = "live",
): Promise<void> {
  const scope = scopeOf(run, kind);
  await db.delete(harnessHardCases).where(inScope(harnessHardCases, scope));
  const { split, datasetId } = run;
  if (!split || !datasetId) return;
  // An evaluator that does not act as the agent says nothing about what was repaired.
  const arms =
    run.outcomeCode === "unreliable" ? [] : countedArms(run, await armResultsOf(run.id, db));
  const repaired = new Set(changedCases(arms, kind)?.[why === "live" ? "better" : "worse"]);
  const rows = hardCasesOf(split, repaired, partOfRun(run) === kind).flatMap(
    ({ id, sessionId, failed, endedAt, evalCaseId }) =>
      evalCaseId
        ? [
            {
              ...scope,
              version,
              caseId: id,
              sessionId,
              failed,
              endedAt: new Date(endedAt),
              datasetId,
              evalCaseId,
              runId: run.id,
            },
          ]
        : [],
  );
  if (rows.length > 0) await db.insert(harnessHardCases).values(rows);
}

function hardCasesOf(
  { saved = [], test }: StoredSplit,
  repaired: ReadonlySet<string>,
  isOwnPart: boolean,
): SplitCase[] {
  return [...(isOwnPart ? saved : []), ...test.filter(({ id }) => repaired.has(id))]
    .toSorted((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt))
    .slice(-MAX_SAVED_CASES);
}
