import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, isNull, notInArray, or } from "drizzle-orm";
import type { UsageSubject } from "@/lib/contracts/usage-limits";
import { isFaithful } from "@/lib/views/eval-gate/score";
import { whyUnreliable } from "./arms";
import { type BatchDeps, scoreBatch } from "./batches";
import { checkSandboxBudget } from "./budget";
import { loadImproved } from "./improved";
import { checkFunds } from "./month-budget";
import { playbookSection } from "./playbook";
import {
  candidateTexts,
  type HarnessDb,
  insertHarnessRun,
  listOpenRunsOf,
  livePlaybookOf,
} from "./queries";
import type { HarnessRefusal } from "./run";
import {
  type HarnessMeasurementRow,
  type HarnessRunRow,
  harnessArmResults,
  harnessCandidates,
  harnessMeasurements,
  harnessRuns,
} from "./schema";
import { shapleyOf } from "./shapley";
import { MAX_TEST_CASES } from "./split";
import { openRunText, publishedPrompt, type StartHarnessDeps } from "./start";
import type {
  CandidateKind,
  CaseResult,
  HarnessCase,
  HarnessVariant,
  StandInFacts,
  StoredVersion,
} from "./types";
import { UNTESTED } from "./untested";

/**
 * What each part adds to the overall score (ADR-0039, decision 12). A person starts it when both parts
 * have an improved version. It trains nothing: it scores four versions of the agent on the same test
 * cases, and uses each score again that an earlier run has for the same case, text, scorers and agent.
 */

export const PARTS = ["prompt", "playbook"] as const satisfies readonly CandidateKind[];
/** From the agent before Harness to both new parts. */
export const VERSIONS: readonly CandidateKind[][] = [
  [],
  ["prompt"],
  ["playbook"],
  ["prompt", "playbook"],
];
/** What one measurement asks the agent for at most. */
export const MAX_MEASURE_ANSWERS = VERSIONS.length * MAX_TEST_CASES;

export type StartMeasurementResult =
  | { ok: true; run: HarnessRunRow }
  | {
      ok: false;
      code: "off" | "not_ready" | "already_running" | "not_allowed" | "over_month";
      message: string;
    };

export async function startMeasurement(
  { subject, startedBy }: { subject: UsageSubject; startedBy: string },
  deps: StartHarnessDeps,
): Promise<StartMeasurementResult> {
  const { projectId, organizationId } = subject;
  const { db } = deps;
  const refuse = (code: Extract<StartMeasurementResult, { ok: false }>["code"], message: string) =>
    ({ ok: false, code, message }) as const;
  if (!(await deps.enabled(projectId))) return refuse("off", "Harness is not on for this project.");
  const [open] = await listOpenRunsOf(projectId, db);
  if (open) return refuse("already_running", `${openRunText(open)} Wait for its end.`);
  const { prompt, playbook } = await loadImproved(projectId, db);
  if (!prompt || !playbook) {
    const missing = PARTS.filter((part) => !(part === "prompt" ? prompt : playbook));
    const what = missing.map((part) => `the ${part}`).join(" and ");
    return refuse(
      "not_ready",
      `A measurement needs an improved prompt and an improved playbook. No run improved ${what} yet, or it is out of date.`,
    );
  }
  const { promptId, baseText } = prompt.run;
  const base = promptId ? await publishedPrompt(projectId, promptId, db) : { baseText };
  if (!base) return refuse("not_ready", "The prompt is not live any more.");
  const plan = { answers: MAX_MEASURE_ANSWERS, trains: false };
  const funds = await checkFunds(subject, null, db, deps.funds, plan);
  if (!funds.ok) return funds;
  const live = await livePlaybookOf(projectId, db);
  // The scorers of the newest result, so that its scores can be used again.
  const { run: newest } = prompt.run.createdAt > playbook.run.createdAt ? prompt : playbook;
  const run = await db.transaction(async (transaction) => {
    const tx = transaction as unknown as HarnessDb;
    const row = await insertHarnessRun(
      {
        projectId,
        organizationId,
        kind: "measurement",
        ...base,
        methods: [],
        basePlaybook: live?.playbook ?? null,
        basePlaybookVersion: live?.version ?? null,
        seed: randomUUID(),
        askedEval: newest.evalId ?? newest.askedEval,
        startedBy,
      },
      tx,
    );
    await tx.insert(harnessMeasurements).values({
      runId: row.id,
      projectId,
      promptCandidateId: prompt.candidate.id,
      playbookCandidateId: playbook.candidate.id,
      originalText: prompt.original,
    });
    return row;
  });
  await deps.queue(projectId, run.id);
  return { ok: true, run };
}

/**
 * Starts the versions, and reads the ones that ended. The first call looks for the scores that exist,
 * and checks the budget for all the others together.
 */
export async function scoreVersions(
  run: HarnessRunRow,
  cases: readonly HarnessCase[],
  deps: BatchDeps,
): Promise<{ ok: true; done: boolean; unreliable?: string } | HarnessRefusal> {
  const { db, evaluator } = deps;
  const row = await measurementOf(run.id, db);
  const variants = await variantsOf(run, row, db);
  const variantOf = (one: Pick<StoredVersion, "parts">) =>
    variants.get(nameOfVersion(one.parts)) as HarnessVariant;
  const missingOf = ({ reused }: StoredVersion) => {
    const known = new Set(reused.map(({ caseId }) => caseId));
    return cases.filter(({ id }) => !known.has(id));
  };
  const save = (versions: StoredVersion[]) =>
    db.update(harnessMeasurements).set({ versions }).where(eq(harnessMeasurements.runId, run.id));

  let { versions } = row;
  if (versions.length === 0) {
    const keys = await Promise.all(
      VERSIONS.map((parts) => evaluator.scoreKey(variantOf({ parts }))),
    );
    const earlier = await earlierScores(run.projectId, keys, db);
    versions = VERSIONS.map((parts, index) => {
      const scoreKey = keys[index] ?? "";
      const known = earlier.get(scoreKey);
      const reused = cases.flatMap(({ id }): CaseResult[] => {
        const result = known?.get(id);
        return result ? [{ caseId: id, result }] : [];
      });
      return { parts, scoreKey, reused, results: null };
    });
    const needed = versions.reduce(
      (sum, one) => sum + evaluator.sandboxRuns(missingOf(one).length),
      0,
    );
    const budget = await checkSandboxBudget(run, "The four versions need", needed, deps);
    if (!budget.ok) return budget;
    await save(versions);
  }

  // The version that is live: only there the stand-in agent can be compared with the traces.
  let live: StandInFacts | "used again" | undefined;
  for (const version of versions) {
    const variant = variantOf(version);
    const missing = missingOf(version);
    const isLive = variant.prompt === null && variant.playbook === null;
    if (missing.length === 0) {
      version.results = version.reused;
      if (isLive) live = "used again";
      continue;
    }
    // A scoring that ended is only read.
    const scored = await scoreBatch(run, missing, variant, deps);
    if (scored.status === "pending") continue;
    if (scored.status === "refused") {
      return { ok: false, code: "no_result", message: scored.message };
    }
    const { score } = scored;
    if (isLive) live = score.standIn;
    version.results = [
      ...version.reused,
      ...score.cases.map(({ caseId, result }) => ({ caseId, result })),
    ];
  }
  await save(versions);
  if (versions.some(({ results }) => results === null)) return { ok: true, done: false };
  if (
    evaluator.kind === "stand-in" &&
    live !== "used again" &&
    !(live?.fidelity && isFaithful(live.fidelity))
  ) {
    return { ok: true, done: true, unreliable: `${whyUnreliable(live)}.` };
  }
  if (!sharesOf(run, versions)) {
    const message = "No test case has a valid result in all four versions.";
    return { ok: false, code: "no_result", message };
  }
  return { ok: true, done: true };
}

/** The SHAP values of a measurement. Null: a version has no scores yet. */
export function sharesOf(
  { seed }: Pick<HarnessRunRow, "seed">,
  versions: readonly StoredVersion[],
) {
  const scored = versions.flatMap(({ parts, results }) => (results ? [{ parts, results }] : []));
  return shapleyOf(PARTS, scored, seed);
}

async function measurementOf(runId: string, db: HarnessDb): Promise<HarnessMeasurementRow> {
  const [row] = await db
    .select()
    .from(harnessMeasurements)
    .where(eq(harnessMeasurements.runId, runId));
  if (!row) throw new Error("the harness measurement row is missing");
  return row;
}

function nameOfVersion(parts: readonly CandidateKind[]): string {
  return parts.join("+");
}

/** What the agent runs with in each version. A part that is live now is null, as in an arm. */
async function variantsOf(
  run: HarnessRunRow,
  { promptCandidateId, playbookCandidateId, originalText }: HarnessMeasurementRow,
  db: HarnessDb,
): Promise<Map<string, HarnessVariant>> {
  const candidates = await db
    .select()
    .from(harnessCandidates)
    .where(inArray(harnessCandidates.id, [promptCandidateId, playbookCandidateId]));
  const newText = (await candidateTexts(candidates, db)).get(promptCandidateId);
  const newPlaybook = candidates.find(({ id }) => id === playbookCandidateId)?.playbook;
  if (newText === undefined || !newPlaybook) throw new Error("a measured candidate is missing");
  const liveSection = playbookSection(run.basePlaybook);
  return new Map(
    VERSIONS.map((parts) => {
      const text = parts.includes("prompt") ? newText : originalText;
      const playbook = parts.includes("playbook") ? newPlaybook : { items: [] };
      return [
        nameOfVersion(parts),
        {
          prompt: text === run.baseText ? null : { text },
          playbook: playbookSection(playbook) === liveSection ? null : playbook,
        },
      ];
    }),
  );
}

/** The valid results of the ended runs, by score key and case, the newest first. */
async function earlierScores(
  projectId: string,
  keys: readonly string[],
  db: HarnessDb,
): Promise<Map<string, Map<string, CaseResult["result"]>>> {
  const reliable = and(
    eq(harnessRuns.projectId, projectId),
    eq(harnessRuns.status, "completed"),
    or(
      isNull(harnessRuns.outcomeCode),
      notInArray(harnessRuns.outcomeCode, ["unreliable", UNTESTED]),
    ),
  );
  const [arms, measured] = await Promise.all([
    db
      .select({
        at: harnessRuns.createdAt,
        scoreKey: harnessArmResults.scoreKey,
        results: harnessArmResults.caseResults,
      })
      .from(harnessArmResults)
      .innerJoin(harnessRuns, eq(harnessRuns.id, harnessArmResults.runId))
      .where(
        and(
          reliable,
          inArray(harnessArmResults.scoreKey, [...keys]),
          isNotNull(harnessArmResults.caseResults),
        ),
      ),
    db
      .select({ at: harnessRuns.createdAt, versions: harnessMeasurements.versions })
      .from(harnessMeasurements)
      .innerJoin(harnessRuns, eq(harnessRuns.id, harnessMeasurements.runId))
      .where(reliable)
      .orderBy(desc(harnessRuns.createdAt))
      .limit(20),
  ]);
  const newestFirst = [
    ...arms,
    ...measured.flatMap(({ at, versions }) => versions.map((one) => ({ at, ...one }))),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
  const found = new Map<string, Map<string, CaseResult["result"]>>();
  for (const { scoreKey, results } of newestFirst) {
    if (!scoreKey || !keys.includes(scoreKey)) continue;
    const own = found.get(scoreKey) ?? new Map<string, CaseResult["result"]>();
    found.set(scoreKey, own);
    for (const { caseId, result } of results ?? []) {
      if (result !== "invalid" && !own.has(caseId)) own.set(caseId, result);
    }
  }
  return found;
}
