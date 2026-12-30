import {
  and,
  asc,
  count,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  lt,
  ne,
  notExists,
  sql,
} from "drizzle-orm";
import type { getDb } from "@/lib/platform/db/client";
import { storable } from "@/lib/platform/storable";
import {
  type Experiment,
  type ExperimentState,
  emptyCounts,
  type Trial,
  type TrialOutcome,
  type TrialState,
  trialsOfCase,
} from "../domain/experiment";
import type { TrialResult } from "../domain/score";
import { targetColumns, targetOf } from "../domain/target";
import type { ExperimentStore } from "../ports/experiment-store";
import { evalCaseVersions, evalExperiments, evalTrials } from "../schema";
import { toVersion } from "./drizzle-case-store";

type Db = Pick<ReturnType<typeof getDb>, "select" | "update" | "transaction" | "$count">;

/** Rows of one insert: Postgres has a limit of 65,535 values. */
const CHUNK = 1_000;
const {
  output: _output,
  toolCalls: _toolCalls,
  claimedAt: _claimedAt,
  scoringTries: _scoringTries,
  ...TRIAL
} = getTableColumns(evalTrials);

export function createDrizzleExperimentStore(db: Db): ExperimentStore {
  return {
    create(input, maxRunning) {
      return db.transaction(async (tx) => {
        // One start of a project at a time, so the count below is right.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`eval_experiments:${input.projectId}`}, 0))`,
        );
        const [running] = await tx
          .select({ count: count() })
          .from(evalExperiments)
          .where(
            and(
              eq(evalExperiments.projectId, input.projectId),
              eq(evalExperiments.state, "running"),
            ),
          );
        if ((running?.count ?? 0) >= maxRunning) return null;
        const { target, ...columns } = input;
        const [row] = await tx
          .insert(evalExperiments)
          .values({ ...columns, ...targetColumns(target), params: storable(input.params) })
          .returning();
        if (!row) throw new Error("the experiment row is missing");
        let position = 0;
        // Each case runs its trials in each variant of the run, or one time with no variant.
        const variants = input.variants.length === 0 ? [0] : input.variants.map((one) => one.index);
        const rows = input.caseVersions.flatMap((frozen) =>
          variants.flatMap((variant) =>
            Array.from({ length: trialsOfCase(input, frozen) }, (_, index) => ({
              experimentId: row.id,
              caseVersionId: frozen.versionId,
              variant,
              position: position++,
              index,
            })),
          ),
        );
        for (let start = 0; start < rows.length; start += CHUNK) {
          await tx.insert(evalTrials).values(rows.slice(start, start + CHUNK));
        }
        return toExperiment(row);
      });
    },

    async get(projectId, experimentId) {
      const [row] = await db
        .select()
        .from(evalExperiments)
        .where(and(eq(evalExperiments.projectId, projectId), eq(evalExperiments.id, experimentId)));
      return row ? toExperiment(row) : null;
    },

    async list(projectId, limit) {
      const rows = await db
        .select()
        .from(evalExperiments)
        .where(eq(evalExperiments.projectId, projectId))
        .orderBy(desc(evalExperiments.createdAt), desc(evalExperiments.id))
        .limit(limit);
      return rows.map(toExperiment);
    },

    async counts(experimentIds) {
      const counts = new Map(experimentIds.map((id) => [id, emptyCounts()]));
      if (experimentIds.length === 0) return counts;
      const rows = await db
        .select({
          experimentId: evalTrials.experimentId,
          result: evalTrials.result,
          count: count(),
        })
        .from(evalTrials)
        .where(inArray(evalTrials.experimentId, [...experimentIds]))
        .groupBy(evalTrials.experimentId, evalTrials.result);
      for (const row of rows) {
        const of = counts.get(row.experimentId);
        if (of) of[(row.result as TrialResult | null) ?? "open"] = row.count;
      }
      return counts;
    },

    async trials(experimentId) {
      const rows = await db
        .select(TRIAL)
        .from(evalTrials)
        .where(eq(evalTrials.experimentId, experimentId))
        .orderBy(asc(evalTrials.position));
      return rows.map(toTrial);
    },

    async trialEvidence(projectId, trialId) {
      const [row] = await db
        .select({ output: evalTrials.output, toolCalls: evalTrials.toolCalls })
        .from(evalTrials)
        .innerJoin(evalExperiments, eq(evalExperiments.id, evalTrials.experimentId))
        .where(and(eq(evalExperiments.projectId, projectId), eq(evalTrials.id, trialId)));
      return row ? { output: row.output?.value ?? null, toolCalls: row.toolCalls } : null;
    },

    async trialFromTrace(projectId, trialId) {
      const [row] = await db
        .select({ sourceTurnId: evalCaseVersions.sourceTurnId })
        .from(evalTrials)
        .innerJoin(evalExperiments, eq(evalExperiments.id, evalTrials.experimentId))
        .innerJoin(evalCaseVersions, eq(evalCaseVersions.id, evalTrials.caseVersionId))
        .where(and(eq(evalExperiments.projectId, projectId), eq(evalTrials.id, trialId)));
      return (row?.sourceTurnId ?? null) !== null;
    },

    async outputPreviews(experimentId, chars) {
      const rows = await db
        .select({
          id: evalTrials.id,
          text: sql<string>`left(${evalTrials.output}->'value' #>> '{}', ${chars})`,
        })
        .from(evalTrials)
        .where(
          and(
            eq(evalTrials.experimentId, experimentId),
            sql`${evalTrials.output}->'value' is not null`,
            sql`jsonb_typeof(${evalTrials.output}->'value') <> 'null'`,
          ),
        );
      return new Map(rows.map(({ id, text }) => [id, text]));
    },

    async caseVersions(versionIds) {
      if (versionIds.length === 0) return [];
      const rows = await db
        .select()
        .from(evalCaseVersions)
        .where(inArray(evalCaseVersions.id, [...versionIds]));
      return rows.map(toVersion);
    },

    async listRunning(limit) {
      const rows = await db
        .select()
        .from(evalExperiments)
        .where(eq(evalExperiments.state, "running"))
        .orderBy(sql`random()`)
        .limit(limit);
      return rows.map(toExperiment);
    },

    listRunningIds(limit) {
      return db
        .select({ id: evalExperiments.id, projectId: evalExperiments.projectId })
        .from(evalExperiments)
        .where(eq(evalExperiments.state, "running"))
        .orderBy(sql`random()`)
        .limit(limit);
    },

    async caseVersion(versionId) {
      const [row] = await db
        .select()
        .from(evalCaseVersions)
        .where(eq(evalCaseVersions.id, versionId));
      return row ? toVersion(row) : null;
    },

    claimStarts({ id: experimentId, projectId }, open, now, limit = open, share) {
      return db.transaction(async (tx) => {
        // One claim of a project at a time, so the count below is right.
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`eval_starts:${projectId}`}, 0))`,
        );
        const [row] = await tx
          .select({
            open: count(),
            own: sql<number>`count(*) filter (where ${evalTrials.experimentId} = ${experimentId})`.mapWith(
              Number,
            ),
          })
          .from(evalTrials)
          .innerJoin(evalExperiments, eq(evalExperiments.id, evalTrials.experimentId))
          .where(
            and(
              eq(evalExperiments.projectId, projectId),
              eq(evalExperiments.state, "running"),
              inArray(evalTrials.state, ["starting", "running"]),
            ),
          );
        let room = Math.min(open - (row?.open ?? 0), limit);
        if (share !== undefined && room > share - (row?.own ?? 0)) {
          const [waits] = await tx
            .select({ id: evalTrials.id })
            .from(evalTrials)
            .innerJoin(evalExperiments, eq(evalExperiments.id, evalTrials.experimentId))
            .where(
              and(
                eq(evalExperiments.projectId, projectId),
                eq(evalExperiments.state, "running"),
                ne(evalExperiments.id, experimentId),
                eq(evalTrials.state, "pending"),
              ),
            )
            .limit(1);
          if (waits) room = share - (row?.own ?? 0);
        }
        if (room <= 0) return [];
        const next = await tx
          .select({ id: evalTrials.id })
          .from(evalTrials)
          .where(and(eq(evalTrials.experimentId, experimentId), eq(evalTrials.state, "pending")))
          .orderBy(asc(evalTrials.position))
          .limit(room);
        if (next.length === 0) return [];
        const claimed = await tx
          .update(evalTrials)
          .set({ state: "starting", claimedAt: now })
          .where(
            and(
              inArray(
                evalTrials.id,
                next.map(({ id }) => id),
              ),
              eq(evalTrials.state, "pending"),
            ),
          )
          .returning(TRIAL);
        return claimed.sort((left, right) => left.position - right.position).map(toTrial);
      });
    },

    runningOnVersion({ projectId, sandboxVersionId }) {
      return db.$count(
        evalExperiments,
        and(
          eq(evalExperiments.projectId, projectId),
          eq(evalExperiments.state, "running"),
          eq(evalExperiments.sandboxVersionId, sandboxVersionId),
        ),
      );
    },

    async markRunning(trialId, sandboxRunId) {
      await db
        .update(evalTrials)
        .set({ state: "running", sandboxRunId, claimedAt: null })
        .where(and(eq(evalTrials.id, trialId), eq(evalTrials.state, "starting")));
    },

    async releaseStart(trialId, waitingSince) {
      const waiting = waitingSince
        ? { startWaitingSince: sql`coalesce(${evalTrials.startWaitingSince}, ${waitingSince})` }
        : {};
      await db
        .update(evalTrials)
        .set({ state: "pending", claimedAt: null, ...waiting })
        .where(and(eq(evalTrials.id, trialId), eq(evalTrials.state, "starting")));
    },

    async holdStarts(experimentId, limit, since) {
      const next = db
        .select({ id: evalTrials.id })
        .from(evalTrials)
        .where(and(eq(evalTrials.experimentId, experimentId), eq(evalTrials.state, "pending")))
        .orderBy(asc(evalTrials.position))
        .limit(limit);
      await db
        .update(evalTrials)
        .set({ startWaitingSince: since })
        .where(
          and(
            inArray(evalTrials.id, next),
            eq(evalTrials.state, "pending"),
            isNull(evalTrials.startWaitingSince),
          ),
        );
    },

    async listRunningTrials(experimentId, limit) {
      const rows = await db
        .select(TRIAL)
        .from(evalTrials)
        .where(and(eq(evalTrials.experimentId, experimentId), eq(evalTrials.state, "running")))
        .orderBy(asc(evalTrials.position))
        .limit(limit);
      return rows.map(toTrial);
    },

    async claimScoring(trial, now) {
      const rows = await db
        .update(evalTrials)
        .set({
          state: "scoring",
          claimedAt: now,
          scoringTries: sql`${evalTrials.scoringTries} + 1`,
        })
        .where(ofRun(trial, "running"))
        .returning({ tries: evalTrials.scoringTries });
      return rows[0]?.tries ?? null;
    },

    async startAgain(trial) {
      await db
        .update(evalTrials)
        .set({
          state: "pending",
          claimedAt: null,
          sandboxRunId: null,
          scoringTries: 0,
          // The start budgets gave it a VM, so a later wait for them starts at zero.
          startWaitingSince: null,
        })
        .where(ofRun(trial, "scoring"));
    },

    async endPending(experimentId, outcome) {
      const ended = await db
        .update(evalTrials)
        .set(done(outcome))
        .where(and(eq(evalTrials.experimentId, experimentId), eq(evalTrials.state, "pending")))
        .returning({ id: evalTrials.id });
      return ended.length;
    },

    async outageOf(experimentId) {
      const [row] = await db
        .select({
          failures: evalExperiments.providerFailures,
          failedAt: evalExperiments.providerFailedAt,
        })
        .from(evalExperiments)
        .where(eq(evalExperiments.id, experimentId));
      return row?.failedAt ? { failures: row.failures, failedAt: row.failedAt } : null;
    },

    async setOutage(experimentId, read, { failures, failedAt }) {
      const set = await db
        .update(evalExperiments)
        .set({ providerFailures: failures, providerFailedAt: failedAt })
        .where(
          and(
            eq(evalExperiments.id, experimentId),
            eq(evalExperiments.providerFailures, read?.failures ?? 0),
          ),
        )
        .returning({ id: evalExperiments.id });
      return set.length > 0;
    },

    async providerWorked(experimentId, at) {
      await db
        .update(evalExperiments)
        .set({ providerFailures: 0, providerFailedAt: null })
        .where(and(eq(evalExperiments.id, experimentId), lt(evalExperiments.providerFailedAt, at)));
    },

    async finish(trialId, outcome) {
      await db
        .update(evalTrials)
        .set(done(outcome))
        .where(and(eq(evalTrials.id, trialId), ne(evalTrials.state, "done")));
    },

    async releaseStoppedScorings(experimentId, before) {
      await db
        .update(evalTrials)
        .set({ state: "running", claimedAt: null })
        .where(stopped(experimentId, "scoring", before));
    },

    async endStoppedStarts(experimentId, before, outcome) {
      const ended = await db
        .update(evalTrials)
        .set(done(outcome))
        .where(stopped(experimentId, "starting", before))
        .returning({ id: evalTrials.id });
      return ended.length;
    },

    async close(experimentId, now) {
      const open = db
        .select({ id: evalTrials.id })
        .from(evalTrials)
        .where(and(eq(evalTrials.experimentId, experimentId), ne(evalTrials.state, "done")));
      const rows = await db
        .update(evalExperiments)
        .set({ state: "completed", finishedAt: now })
        .where(
          and(
            eq(evalExperiments.id, experimentId),
            eq(evalExperiments.state, "running"),
            notExists(open),
          ),
        )
        .returning({ id: evalExperiments.id });
      return rows.length > 0;
    },
  };
}

function done({ output, toolCalls, scorers, reason, ...rest }: TrialOutcome) {
  return {
    ...rest,
    ...storable({ output: { value: output ?? null }, toolCalls, scorers, reason }),
    state: "done",
    claimedAt: null,
  };
}

/** The claims of a process that ended. */
function stopped(experimentId: string, state: TrialState, before: Date) {
  return and(
    eq(evalTrials.experimentId, experimentId),
    eq(evalTrials.state, state),
    lt(evalTrials.claimedAt, before),
  );
}

/** The trial in this state, with the sandbox run that the caller read. */
function ofRun({ id, sandboxRunId }: Pick<Trial, "id" | "sandboxRunId">, state: TrialState) {
  return and(
    eq(evalTrials.id, id),
    eq(evalTrials.state, state),
    sandboxRunId ? eq(evalTrials.sandboxRunId, sandboxRunId) : isNull(evalTrials.sandboxRunId),
  );
}

function toExperiment({
  targetKind,
  mcpServerId,
  providerFailures: _failures,
  providerFailedAt: _failedAt,
  ...row
}: typeof evalExperiments.$inferSelect): Experiment {
  return {
    ...row,
    target: targetOf({ targetKind, mcpServerId }),
    state: row.state as ExperimentState,
  };
}

function toTrial({
  position: _,
  ...row
}: Pick<typeof evalTrials.$inferSelect, keyof typeof TRIAL>): Trial {
  return {
    ...row,
    state: row.state as TrialState,
    result: row.result as TrialResult | null,
  };
}
