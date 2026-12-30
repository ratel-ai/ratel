import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { createPromptCandidate } from "@/lib/catalog/agent-config/queries";
import { promptVersions } from "@/lib/catalog/agent-config/schema";
import { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";
import { RUN_COST } from "./month-budget";
import { playbookSchema, playbookSection } from "./playbook";
import {
  type HarnessArmResultRow,
  type HarnessCandidateRow,
  type HarnessRunRow,
  harnessArmResults,
  harnessCandidates,
  harnessEvaluations,
  harnessLiveTexts,
  harnessRuns,
  harnessShipments,
  type NewHarnessRunRow,
} from "./schema";
import type { CandidateDraft } from "./trainer";
import type { HarnessMethodId, Playbook } from "./types";

/** The reads and writes of the Harness optimizer. Each one takes the database, so the PGlite tests run them. */

export type HarnessDb = ReturnType<typeof getDb>;

export const OPEN_RUN_STATUSES = ["queued", "training", "scoring"] as const;

/** A claim older than this was left by a process that ended: longer than the reaper of the jobs waits. */
const CLAIM_MS = 15 * 60_000;

/** The mark on the prompt versions that a run makes (`prompt_versions.created_by`). */
export function harnessActor(runId: string): string {
  return `harness:${runId}`;
}

/** What the evals and the datasets of a run are named after. */
export function nameOf({ promptName }: Pick<HarnessRunRow, "promptName">): string {
  return promptName ?? "agent";
}

/** The Catalog prompt of a run. Null: the prompt of the agent is not in the Catalog. */
export function promptOf({ promptId, promptName, baseVersionId, baseVersion }: HarnessRunRow) {
  return promptId && promptName !== null && baseVersionId && baseVersion !== null
    ? { id: promptId, name: promptName, baseVersionId, baseVersion }
    : null;
}

/** The texts that the prompt of a run had while it was live, with the one that is live in the run. */
export async function servedTexts(
  { projectId, promptId, baseText }: Pick<HarnessRunRow, "projectId" | "promptId" | "baseText">,
  db: HarnessDb = getDb(),
): Promise<string[]> {
  const copied = await copiedPrompts(projectId, promptId, db);
  if (!promptId) return [...new Set([baseText, ...copied])];
  const rows = await db
    .select({ text: promptVersions.text })
    .from(promptVersions)
    .where(
      and(
        eq(promptVersions.projectId, projectId),
        eq(promptVersions.promptId, promptId),
        eq(promptVersions.status, "published"),
      ),
    );
  return [...new Set([baseText, ...rows.map(({ text }) => text), ...copied])];
}

/** The texts that a person put live by hand, each with the one that it took the place of. */
async function copiedPrompts(
  projectId: string,
  promptId: string | null,
  db: HarnessDb,
): Promise<string[]> {
  const rows = await db
    .select({
      candidate: harnessCandidates,
      baseText: harnessRuns.baseText,
      editedText: harnessLiveTexts.editedText,
    })
    .from(harnessLiveTexts)
    .innerJoin(harnessCandidates, eq(harnessCandidates.id, harnessLiveTexts.candidateId))
    .innerJoin(harnessRuns, eq(harnessRuns.id, harnessLiveTexts.runId))
    .where(
      and(
        eq(harnessLiveTexts.projectId, projectId),
        eq(harnessLiveTexts.kind, "prompt"),
        ne(harnessLiveTexts.how, "shipped"),
        promptId === null
          ? isNull(harnessLiveTexts.promptId)
          : eq(harnessLiveTexts.promptId, promptId),
      ),
    );
  const texts = await candidateTexts(
    rows.map(({ candidate }) => candidate),
    db,
  );
  return rows
    .flatMap(({ candidate, baseText, editedText }) => [
      baseText,
      editedText ?? "",
      texts.get(candidate.id) ?? "",
    ])
    .filter((text) => text.trim());
}

/** The playbook that the agent really has: shipped, or copied by a person. Null: there is none. */
export async function livePlaybookOf(
  projectId: string,
  db: HarnessDb = getDb(),
): Promise<{ id: string; version: number; playbook: Playbook } | null> {
  const [row] = await db
    .select({
      id: harnessLiveTexts.id,
      version: harnessLiveTexts.version,
      playbook: harnessCandidates.playbook,
    })
    .from(harnessLiveTexts)
    .innerJoin(harnessCandidates, eq(harnessCandidates.id, harnessLiveTexts.candidateId))
    .where(
      and(
        eq(harnessLiveTexts.projectId, projectId),
        eq(harnessLiveTexts.kind, "playbook"),
        isNull(harnessLiveTexts.endedAt),
      ),
    );
  return row?.playbook ? { ...row, version: row.version ?? 0, playbook: row.playbook } : null;
}

/** The playbook that Ratel serves to the SDKs, with the shipment that put it live. Null: there is none. */
export async function servedPlaybookOf(
  projectId: string,
  db: HarnessDb = getDb(),
): Promise<{ id: string; version: number; playbook: Playbook } | null> {
  const [row] = await db
    .select({
      id: harnessShipments.id,
      version: harnessShipments.version,
      playbook: harnessCandidates.playbook,
    })
    .from(harnessShipments)
    .innerJoin(harnessCandidates, eq(harnessCandidates.id, harnessShipments.candidateId))
    .where(
      and(
        eq(harnessShipments.projectId, projectId),
        eq(harnessShipments.kind, "playbook"),
        isNull(harnessShipments.endedAt),
      ),
    );
  return row?.playbook ? { ...row, playbook: row.playbook } : null;
}

export async function insertHarnessRun(
  values: NewHarnessRunRow,
  db: HarnessDb = getDb(),
): Promise<HarnessRunRow> {
  const [row] = await db.insert(harnessRuns).values(values).returning();
  if (!row) throw new Error("the harness run row is missing");
  return row;
}

export async function getHarnessRun(
  projectId: string,
  runId: string,
  db: HarnessDb = getDb(),
): Promise<HarnessRunRow | null> {
  const [row] = await db
    .select()
    .from(harnessRuns)
    .where(and(eq(harnessRuns.projectId, projectId), eq(harnessRuns.id, runId)))
    .limit(1);
  return row ?? null;
}

/** The runs that train a part, the newest first. A measurement is not one of them. */
export async function listHarnessRuns(
  projectId: string,
  limit: number,
  db: HarnessDb = getDb(),
): Promise<HarnessRunRow[]> {
  return db
    .select()
    .from(harnessRuns)
    .where(and(eq(harnessRuns.projectId, projectId), eq(harnessRuns.kind, "training")))
    .orderBy(desc(harnessRuns.createdAt), desc(harnessRuns.id))
    .limit(limit);
}

/** The open runs, the oldest first. */
export async function listOpenHarnessRuns(
  limit: number,
  db: HarnessDb = getDb(),
): Promise<Array<{ id: string; projectId: string }>> {
  return db
    .select({ id: harnessRuns.id, projectId: harnessRuns.projectId })
    .from(harnessRuns)
    .where(inArray(harnessRuns.status, [...OPEN_RUN_STATUSES]))
    .orderBy(asc(harnessRuns.createdAt))
    .limit(limit);
}

/** The ended runs whose cost the edition does not have yet, the oldest first. */
export async function unreportedRuns(limit: number, db: HarnessDb = getDb()) {
  return db
    .select({
      id: harnessRuns.id,
      projectId: harnessRuns.projectId,
      organizationId: harnessRuns.organizationId,
      kind: harnessRuns.kind,
      costUsd: RUN_COST,
    })
    .from(harnessRuns)
    .where(and(isNotNull(harnessRuns.finishedAt), isNull(harnessRuns.costReportedAt)))
    .orderBy(asc(harnessRuns.finishedAt))
    .limit(limit);
}

export async function markReported(runId: string, at: Date, db: HarnessDb = getDb()) {
  await db.update(harnessRuns).set({ costReportedAt: at }).where(eq(harnessRuns.id, runId));
}

/** The open runs of one project, the newest first. */
export async function listOpenRunsOf(
  projectId: string,
  db: HarnessDb = getDb(),
): Promise<HarnessRunRow[]> {
  return db
    .select()
    .from(harnessRuns)
    .where(
      and(
        eq(harnessRuns.projectId, projectId),
        inArray(harnessRuns.status, [...OPEN_RUN_STATUSES]),
      ),
    )
    .orderBy(desc(harnessRuns.createdAt), desc(harnessRuns.id));
}

/** Takes an open run for one job. Null: it ended, or another job works on it. */
export async function claimHarnessRun(
  projectId: string,
  runId: string,
  now: Date,
  db: HarnessDb = getDb(),
): Promise<HarnessRunRow | null> {
  const [row] = await db
    .update(harnessRuns)
    .set({ claimedAt: now })
    .where(
      and(
        eq(harnessRuns.projectId, projectId),
        eq(harnessRuns.id, runId),
        inArray(harnessRuns.status, [...OPEN_RUN_STATUSES]),
        or(
          isNull(harnessRuns.claimedAt),
          lt(harnessRuns.claimedAt, new Date(now.getTime() - CLAIM_MS)),
        ),
      ),
    )
    .returning();
  return row ?? null;
}

export async function releaseHarnessRun(runId: string, db: HarnessDb = getDb()): Promise<void> {
  await db.update(harnessRuns).set({ claimedAt: null }).where(eq(harnessRuns.id, runId));
}

type RunChange = Partial<
  Pick<
    NewHarnessRunRow,
    | "status"
    | "outcomeCode"
    | "outcomeMessage"
    | "evaluator"
    | "evalId"
    | "rules"
    | "datasetId"
    | "split"
    | "methods"
    | "baseText"
    | "notes"
    | "promptRecorded"
    | "progress"
    | "finishedAt"
  >
>;

/** Changes an open run. A run that ended never changes. */
export async function updateHarnessRun(
  runId: string,
  change: RunChange,
  db: HarnessDb = getDb(),
): Promise<HarnessRunRow> {
  const [row] = await db
    .update(harnessRuns)
    .set(change)
    .where(and(eq(harnessRuns.id, runId), inArray(harnessRuns.status, [...OPEN_RUN_STATUSES])))
    .returning();
  if (!row) throw new Error("the harness run is not open");
  return row;
}

/**
 * Keeps the candidate of a method, one time for each method of a run: a second call returns the
 * first one. The text of a prompt candidate becomes an unpublished version of the Catalog prompt, or
 * stays with the candidate when there is no such prompt. Null: the draft changes nothing.
 */
export async function storeCandidate(
  run: HarnessRunRow,
  method: HarnessMethodId,
  draft: CandidateDraft,
  db: HarnessDb = getDb(),
): Promise<HarnessCandidateRow | null> {
  const base = { projectId: run.projectId, runId: run.id, method, summary: draft.summary };
  return db.transaction(async (tx) => {
    // One candidate of the run at a time, so a second store finds the first.
    await tx
      .select({ id: harnessRuns.id })
      .from(harnessRuns)
      .where(eq(harnessRuns.id, run.id))
      .for("update");
    const [existing] = await tx
      .select()
      .from(harnessCandidates)
      .where(and(eq(harnessCandidates.runId, run.id), eq(harnessCandidates.method, method)));
    if (existing) return existing;
    if (draft.kind === "playbook") {
      const playbook = playbookSchema.parse(draft.playbook);
      const live = run.basePlaybook && playbookSection(run.basePlaybook);
      if (playbook.items.length === 0 || playbookSection(playbook) === live) return null;
      const [row] = await tx
        .insert(harnessCandidates)
        .values({ ...base, kind: "playbook", playbook })
        .returning();
      return row ?? null;
    }
    if (!draft.text.trim() || draft.text === run.baseText) return null;
    const keep = async (text: { promptVersionId: string } | { promptText: string }) => {
      const [row] = await tx
        .insert(harnessCandidates)
        .values({ ...base, kind: "prompt", ...text })
        .returning();
      return row ?? null;
    };
    const prompt = promptOf(run);
    if (!prompt) return keep({ promptText: draft.text });
    const version = await createPromptCandidate(
      run.projectId,
      prompt.id,
      { baseVersion: prompt.baseVersion, text: draft.text, createdBy: harnessActor(run.id) },
      tx as unknown as HarnessDb,
    );
    if (!version.ok) throw new Error(`the prompt candidate is refused: ${version.reason}`);
    return keep({ promptVersionId: version.row.id });
  });
}

export async function candidatesOf(
  runId: string,
  db: HarnessDb = getDb(),
): Promise<HarnessCandidateRow[]> {
  return db
    .select()
    .from(harnessCandidates)
    .where(eq(harnessCandidates.runId, runId))
    .orderBy(asc(harnessCandidates.createdAt));
}

/** The text of each prompt candidate, by its id. */
export async function candidateTexts(
  candidates: readonly HarnessCandidateRow[],
  db: HarnessDb = getDb(),
): Promise<Map<string, string>> {
  const ids = candidates.flatMap(({ promptVersionId }) => promptVersionId ?? []);
  const rows =
    ids.length === 0
      ? []
      : await db
          .select({ id: promptVersions.id, text: promptVersions.text })
          .from(promptVersions)
          .where(inArray(promptVersions.id, ids));
  const versions = new Map(rows.map(({ id, text }) => [id, text]));
  return new Map(
    candidates.flatMap(({ id, promptText, promptVersionId }) => {
      const text = promptText ?? versions.get(promptVersionId ?? "");
      return text === undefined ? [] : [[id, text] as const];
    }),
  );
}

/**
 * The version of the run's prompt with this text: the base, one that the run made before, or a new
 * unpublished one. A sandbox can only read a text that is a version.
 */
export async function versionWithText(
  run: HarnessRunRow,
  text: string,
  db: HarnessDb = getDb(),
): Promise<string> {
  const prompt = promptOf(run);
  if (!prompt) throw new Error("a run without a Catalog prompt has no prompt version");
  if (text === run.baseText) return prompt.baseVersionId;
  const [made] = await db
    .select({ id: promptVersions.id })
    .from(promptVersions)
    .where(and(madeBy(run, prompt.id), eq(promptVersions.text, text)))
    .limit(1);
  if (made) return made.id;
  const version = await createPromptCandidate(
    run.projectId,
    prompt.id,
    { baseVersion: prompt.baseVersion, text, createdBy: harnessActor(run.id) },
    db,
  );
  if (!version.ok) throw new Error(`the prompt version is refused: ${version.reason}`);
  return version.row.id;
}

/**
 * Deletes the unpublished versions that the run made only to score a text, so they do not stay in
 * the history of the prompt. A candidate stays. So does the version of an open scoring, unless the
 * run ends: then nobody reads that scoring.
 */
export async function dropScoringVersions(
  run: HarnessRunRow,
  { runEnds }: { runEnds: boolean },
  db: HarnessDb = getDb(),
): Promise<void> {
  if (!run.promptId) return;
  const candidates = await candidatesOf(run.id, db);
  const open = runEnds
    ? []
    : (
        await Promise.all(
          [harnessEvaluations, harnessArmResults].map((table) =>
            db
              .select({ ref: table.ref })
              .from(table)
              .where(and(eq(table.runId, run.id), eq(table.status, "pending"))),
          ),
        )
      ).flat();
  const kept = [
    ...candidates.flatMap(({ promptVersionId }) => promptVersionId ?? []),
    ...open.flatMap(({ ref }) => (ref && "promptVersionId" in ref ? ref.promptVersionId : [])),
  ];
  await db
    .delete(promptVersions)
    .where(and(madeBy(run, run.promptId), notInArray(promptVersions.id, kept)));
}

function madeBy(run: HarnessRunRow, promptId: string) {
  return and(
    eq(promptVersions.projectId, run.projectId),
    eq(promptVersions.promptId, promptId),
    eq(promptVersions.createdBy, harnessActor(run.id)),
    isNull(promptVersions.version),
  );
}

export async function armResultsOf(
  runId: string,
  db: HarnessDb = getDb(),
): Promise<HarnessArmResultRow[]> {
  return db
    .select()
    .from(harnessArmResults)
    .where(eq(harnessArmResults.runId, runId))
    .orderBy(asc(harnessArmResults.createdAt), desc(harnessArmResults.arm));
}

/** The agent answers that a run asked for until now: to train, and to test both arms. */
export type AgentAnswers = { training: number; test: number };

/**
 * A scoring that ended counts all its cases. An open one of the stand-in agent counts what it has
 * done, and an open one of a sandbox counts all, because its runs started together. The recorded
 * answers of the traces cost no agent run, so they do not count.
 */
export async function agentAnswersOf(
  runId: string,
  db: HarnessDb = getDb(),
): Promise<AgentAnswers> {
  const [training, test] = await Promise.all(
    [harnessEvaluations, harnessArmResults].map(async (table) => {
      const done = sql`coalesce(jsonb_array_length(${table.ref} -> 'standIn'), 0)`;
      const answers = sql`case when ${table.status} = 'pending' and ${table.evaluator} = 'stand-in' then ${done} when ${table.status} in ('pending', 'completed') then ${table.cases} else 0 end`;
      const [row] = await db
        .select({ count: sql<string | number>`coalesce(sum(${answers}), 0)` })
        .from(table)
        .where(and(eq(table.runId, runId), sql`${table.evaluator} <> 'recorded'`));
      return Number(row?.count ?? 0);
    }),
  );
  return { training: training ?? 0, test: test ?? 0 };
}

/**
 * What the harness runs of the organization spent on models since `since`: a reader of the shared
 * daily budget (`evalGateSeams.spendSince`). A run keeps one sum, so a run that spent in the window
 * counts whole: the budget is never read too low.
 */
export async function harnessSpendSince(
  projectId: string,
  since: Date,
  db: Pick<HarnessDb, "select"> = getDb(),
): Promise<number> {
  const [row] = await db
    .select({ usd: sql<string | number | null>`coalesce(sum(${harnessRuns.spendUsd}), 0)` })
    .from(harnessRuns)
    .innerJoin(projects, eq(projects.id, harnessRuns.projectId))
    .where(
      and(
        sql`${projects.organizationId} = (select ${projects.organizationId} from ${projects} where ${projects.id} = ${projectId})`,
        sql`${harnessRuns.lastSpendAt} >= ${since.toISOString()}::timestamptz`,
      ),
    );
  return Number(row?.usd ?? 0);
}
