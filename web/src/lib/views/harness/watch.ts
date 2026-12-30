import { and, desc, eq, gt, gte, isNull, lt, or } from "drizzle-orm";
import { listPrompts } from "@/lib/catalog/agent-config/queries";
import type { UsageSubject } from "@/lib/contracts/usage-limits";
import type { ProjectNotice } from "@/lib/views/alerts/notices";
import {
  blockOf,
  type Cause,
  causeOf,
  causeText,
  type DecisionCode,
  type DecisionNumbers,
  type DecisionOutcome,
  dropText,
  fell,
  placeId,
  underFloorText,
  weakPlace,
} from "./decide";
import { verdictOf, waitingRuns } from "./home-model";
import { loadResults } from "./improved";
import { PART_TITLES } from "./parts";
import { harnessPartHref } from "./paths";
import { getHarnessRun, type HarnessDb, listOpenRunsOf, livePlaybookOf } from "./queries";
import { type ApprovedRule, approvedRules } from "./rules";
import { partOfRun } from "./run-part";
import {
  type HarnessDecisionRow,
  type HarnessLiveTextRow,
  type HarnessRunRow,
  harnessDecisions,
  harnessLiveTexts,
  harnessRuns,
} from "./schema";
import { settingsOf } from "./settings";
import { openRunText, type StartHarnessDeps, startHarnessRun } from "./start";
import {
  FLOOR,
  MIN_RULES,
  MIN_SCORED,
  NORMAL_DAYS,
  RECENT_DAYS,
  ROUND_EVERY_DAYS,
  ROUNDS_WITHOUT_GAIN,
} from "./thresholds";
import { type CandidateKind, HARNESS_ACTOR } from "./types";
import { isUntested, type OwnAgent } from "./untested";
import {
  changesIn,
  confirmsIn,
  type FactsDeps,
  type Periods,
  placesIn,
  ruleLevels,
} from "./watch-facts";

/**
 * Looks at the live quality of a project once a day and starts a round when it is worth it (ADR-0039,
 * decision 19). Each day keeps one decision with its numbers and its reason. A round only makes an
 * offer: nothing here changes the live agent.
 */

const DAY_MS = 86_400_000;
/** Who started a round that Ratel started by itself. */

export type WatchDeps = FactsDeps & {
  now: () => Date;
  start: StartHarnessDeps;
  organizationIdOf: (projectId: string) => Promise<string | null>;
  /** Whether the traces of a project with no Catalog prompt share a prompt that a run can rewrite. */
  tracesSharePrompt: (projectId: string) => Promise<boolean>;
  /** Whether a new run like this one would use the project's own agent in a sandbox. */
  ownAgent: (run: HarnessRunRow) => Promise<OwnAgent>;
  /** Tells the people of the project, through the alerts. */
  tell: (notice: ProjectNotice) => Promise<void>;
};

type Decision = {
  outcome: DecisionOutcome;
  code: DecisionCode;
  part?: CandidateKind | null;
  runId?: string;
  reason: string;
  numbers: DecisionNumbers;
};

const NO_NUMBERS: DecisionNumbers = { rules: [], place: null, toolErrors: null, confirms: null };
/** What a person must know now. The other ones are on the page. */
const TOLD: ReadonlySet<DecisionOutcome> = new Set(["started", "blocked"]);
const TOLD_WAITS: ReadonlySet<DecisionCode> = new Set([
  "part_off",
  "no_prompt",
  "many_prompts",
  "no_gain_twice",
  "over_month",
  "not_allowed",
  "unknown_cost",
]);

/** The decision of today. Null: there is one already, or both parts are off. */
export async function watchProject(
  projectId: string,
  deps: WatchDeps,
): Promise<HarnessDecisionRow | null> {
  const { db } = deps;
  const { parts, onSince } = await settingsOf(projectId, db);
  if (!onSince) return null;
  const now = deps.now();
  const day = now.toISOString().slice(0, 10);
  // The row of the day is the claim: a second tick finds it and does nothing.
  const [claim] = await db
    .insert(harnessDecisions)
    .values({
      projectId,
      day,
      outcome: "waited",
      code: "not_started",
      reason: "The check of this day did not end.",
      numbers: NO_NUMBERS,
      decidedAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: harnessDecisions.id });
  if (!claim) return null;
  let decision: Decision;
  try {
    decision = await decide(projectId, parts, now, deps);
  } catch (err) {
    // The next tick looks again.
    await db.delete(harnessDecisions).where(eq(harnessDecisions.id, claim.id));
    throw err;
  }
  const [previous] = await db
    .select()
    .from(harnessDecisions)
    .where(and(eq(harnessDecisions.projectId, projectId), lt(harnessDecisions.day, day)))
    .orderBy(desc(harnessDecisions.day))
    .limit(1);
  const [row] = await db
    .update(harnessDecisions)
    .set(decision)
    .where(eq(harnessDecisions.id, claim.id))
    .returning();
  if (!row) return null;
  // The same answer as yesterday is no news.
  const isNews = previous?.code !== row.code || previous.part !== row.part;
  if ((TOLD.has(row.outcome) || TOLD_WAITS.has(row.code)) && isNews) {
    await deps.tell(noticeOf(row));
  }
  return row;
}

function noticeOf({ id, projectId, outcome, part, reason }: HarnessDecisionRow): ProjectNotice {
  const titles: Record<DecisionOutcome, string> = {
    started: `Quality fell, and Ratel trains the ${part ?? "agent"}`,
    blocked: "Quality fell, and training cannot repair it",
    waited: "Quality fell, and Ratel needs you",
    normal: "Quality is normal",
  };
  return {
    projectId,
    key: `harness-decision:${id}`,
    title: titles[outcome],
    text: reason,
    path: harnessPartHref(projectId, part ?? "prompt"),
  };
}

export function periodsAt(now: Date): Periods {
  const from = new Date(now.getTime() - RECENT_DAYS * DAY_MS);
  return {
    recent: { from, to: now },
    normal: { from: new Date(from.getTime() - NORMAL_DAYS * DAY_MS), to: from },
  };
}

async function decide(
  projectId: string,
  parts: Record<CandidateKind, boolean>,
  now: Date,
  deps: WatchDeps,
): Promise<Decision> {
  const { db } = deps;
  const approved = await approvedRules(projectId, db);
  if (approved.length < MIN_RULES) {
    return {
      outcome: "waited",
      code: "too_few_rules",
      reason: `Only ${approved.length} approved eval rules are on. Ratel needs ${MIN_RULES} to see if a change helps.`,
      numbers: NO_NUMBERS,
    };
  }
  const periods = periodsAt(now);
  const rules = approved.map(({ scorer }) => scorer);
  const levels = await ruleLevels(projectId, rules, periods, deps);
  const lower = levels.filter((level) => fell(level) !== null);
  const numbers: DecisionNumbers = {
    ...NO_NUMBERS,
    rules: levels.map((level) => ({ ...level, fell: lower.includes(level) })),
  };
  const seen = await signalOf(projectId, rules, lower, periods, deps);
  if (!seen) {
    const most = Math.max(...levels.map(({ recent }) => recent.runs));
    const since = changedText(rules, periods);
    if (most < MIN_SCORED) {
      const reason = `${most} of ${MIN_SCORED} scored tasks in the last ${RECENT_DAYS} days. Ratel waits for more.${since}`;
      return { outcome: "normal", code: "too_few_tasks", reason, numbers };
    }
    // Without a normal level only a rate below the floor is a drop.
    const isNew = levels.every(({ normal }) => normal.runs < MIN_SCORED);
    const under = underFloorText(levels);
    const reason = isNew
      ? `${under || `No rule is below ${Math.round(FLOOR * 100)}%.`} Ratel has no earlier level to compare with yet.${since}`
      : under
        ? `Quality did not fall. ${under}`
        : "Quality is normal.";
    return { outcome: "normal", code: "normal", reason, numbers };
  }
  const { cause, text } = seen;
  const [changes, confirms] = await Promise.all([
    changesIn(projectId, periods, deps),
    confirmsIn(projectId, periods, db),
  ]);
  const found: DecisionNumbers = {
    ...numbers,
    place: cause.place,
    toolErrors: changes.toolErrors,
    confirms,
  };
  const block = blockOf(changes);
  if (block) {
    const reason = `${text} ${block.reason} Ratel did not start a round.`;
    return { outcome: "blocked", code: block.code, reason, numbers: found };
  }
  const { part } = cause;
  const why = `${text} ${causeText(cause)}`;
  const wait = (code: DecisionCode, reason: string): Decision => ({
    outcome: "waited",
    code,
    part,
    reason: `${why} ${reason}`,
    numbers: found,
  });
  const prompt = part === "prompt" ? await promptToTrain(projectId, deps) : { ok: true as const };
  // The other part is not a second choice: it would not repair this.
  if (!prompt.ok) return wait(prompt.code, prompt.message);
  if (!parts[part]) {
    return wait("part_off", `The ${part} is off. Turn it on, and Ratel can train it.`);
  }
  const brake = await brakeOf(projectId, cause, approved, now, deps);
  if (brake) return wait(brake.code, brake.message);
  const organizationId = await deps.organizationIdOf(projectId);
  if (!organizationId) return wait("not_started", "The project has no organization.");
  const subject: UsageSubject = { projectId, organizationId };
  const started = await startHarnessRun(
    {
      subject,
      part,
      ...("promptId" in prompt && prompt.promptId ? { promptId: prompt.promptId } : {}),
      needsKnownCost: true,
      startedBy: HARNESS_ACTOR,
    },
    deps.start,
  );
  if (started.ok) {
    return {
      outcome: "started",
      code: "started",
      part,
      runId: started.run.id,
      reason: `${why} Ratel started a round of the ${part}.`,
      numbers: found,
    };
  }
  const codes: Partial<Record<typeof started.code, DecisionCode>> = {
    already_running: "open_round",
    over_month: "over_month",
    not_allowed: "not_allowed",
    unknown_cost: "unknown_cost",
  };
  return wait(codes[started.code] ?? "not_started", started.message);
}

/** Why the scores from before do not count. Empty: they do. */
function changedText(rules: readonly ApprovedRule["scorer"][], { normal }: Periods): string {
  const last = rules
    .flatMap((rule) => (rule.kind === "judge" ? (rule.config.readsSince ?? []) : []))
    .toSorted()
    .at(-1);
  if (!last || new Date(last) < normal.from) return "";
  return ` The judge also reads the tool calls since ${last.slice(0, 10)}, so earlier scores do not count.`;
}

/** A real drop of a rule, else a place with many failures since the last round. Null: neither. */
async function signalOf(
  projectId: string,
  rules: readonly ApprovedRule["scorer"][],
  lower: Awaited<ReturnType<typeof ruleLevels>>,
  { recent, normal }: Periods,
  deps: WatchDeps,
): Promise<{ cause: Cause; text: string } | null> {
  if (lower.length > 0) {
    const ids = new Set(lower.map(({ id }) => id));
    const own = rules.filter(({ id }) => ids.has(id));
    const [now, then] = await Promise.all([
      placesIn(projectId, own, recent, deps),
      placesIn(projectId, own, normal, deps),
    ]);
    return { cause: causeOf(now, then), text: dropText(lower) };
  }
  const [last] = await deps.db
    .select({ createdAt: harnessRuns.createdAt })
    .from(harnessRuns)
    .where(and(eq(harnessRuns.projectId, projectId), eq(harnessRuns.kind, "training")))
    .orderBy(desc(harnessRuns.createdAt))
    .limit(1);
  const from = new Date(Math.max(normal.from.getTime(), last?.createdAt.getTime() ?? 0));
  const since = await placesIn(projectId, rules, { from, to: recent.to }, deps);
  const place = weakPlace(since);
  if (!place) return null;
  const { runs, passed } = since.total;
  return {
    cause: { part: "playbook", place, failures: runs - passed },
    text: "No rule fell, but one place fails more than the rest.",
  };
}

type PromptToTrain =
  | { ok: true; promptId: string | null }
  | { ok: false; code: DecisionCode; message: string };

async function promptToTrain(projectId: string, deps: WatchDeps): Promise<PromptToTrain> {
  const live = await listPrompts(projectId, { status: "published" }, deps.db);
  const [only] = live;
  if (live.length > 1) {
    const message = `The Catalog has ${live.length} live prompts, and Ratel does not know which one failed. Start a round for the one that you mean.`;
    return { ok: false, code: "many_prompts", message };
  }
  if (only) return { ok: true, promptId: only.id };
  if (await deps.tracesSharePrompt(projectId)) return { ok: true, promptId: null };
  const message =
    "Ratel has no prompt to train. Add the prompt to the Catalog, or send it in the traces.";
  return { ok: false, code: "no_prompt", message };
}

/** What makes a round of the part wait. Null: nothing. */
async function brakeOf(
  projectId: string,
  { part, place }: Cause,
  approved: readonly ApprovedRule[],
  now: Date,
  deps: WatchDeps,
): Promise<{ code: DecisionCode; message: string } | null> {
  const { db } = deps;
  const [open] = await listOpenRunsOf(projectId, db);
  if (open) return { code: "open_round", message: `${openRunText(open)} Ratel waits for its end.` };
  const results = await loadResults(projectId, NEWEST_RESULTS, db);
  const [waiting] = waitingRuns(results).keys();
  if (waiting) {
    return {
      code: "result_waits",
      message: `A tested version of the ${waiting} waits for you. Ratel starts no round before you decide.`,
    };
  }
  const live = await newestLiveText(projectId, now, db);
  const newPart = live && PART_TITLES[live.kind].toLowerCase();
  if (live?.verdict === "worse") {
    return {
      code: "worse_live",
      message: `The new ${newPart} is worse on live traffic. Decide about it first: put the version before back, or start a round by hand.`,
    };
  }
  if (live && now.getTime() - live.liveAt.getTime() < RECENT_DAYS * DAY_MS) {
    return {
      code: "comparing",
      message: `The new ${newPart} is live for less than ${RECENT_DAYS} days, and Ratel still compares it.`,
    };
  }
  const rounds = (
    await db
      .select()
      .from(harnessRuns)
      .where(and(eq(harnessRuns.projectId, projectId), eq(harnessRuns.kind, "training")))
      .orderBy(desc(harnessRuns.createdAt), desc(harnessRuns.id))
      .limit(NEWEST_RESULTS)
  ).filter((run) => partOfRun(run) === part);
  if (await isUntestedStill(rounds, place, approved, deps)) {
    return {
      code: "untested",
      message: `The last round for these failures wrote a new ${part}, and Ratel could not test it. Look at it first. Ratel starts no other round for them before you start one, put a text live or let your own agent run in a sandbox.`,
    };
  }
  const [last] = rounds;
  if (last && now.getTime() - last.createdAt.getTime() < ROUND_EVERY_DAYS * DAY_MS) {
    const next = new Date(last.createdAt.getTime() + ROUND_EVERY_DAYS * DAY_MS);
    return {
      code: "round_this_week",
      message: `The last round of the ${part} is less than ${ROUND_EVERY_DAYS} days old. The next one can start on ${next.toISOString().slice(0, 10)}.`,
    };
  }
  const ended = rounds
    .filter((run) => run.status === "completed" && !isUntested(run))
    .slice(0, ROUNDS_WITHOUT_GAIN);
  const isStuck =
    ended.length === ROUNDS_WITHOUT_GAIN &&
    ended.every(({ id, outcomeCode }) => {
      const result = results.find(({ run }) => run.id === id);
      const isGain =
        outcomeCode !== "unreliable" && !!result && verdictOf(result.arms, part) === "better";
      return !isGain;
    }) &&
    !(await changedSinceRound(ended[0], approved, db));
  if (isStuck) {
    return {
      code: "no_gain_twice",
      message: `The last ${ROUNDS_WITHOUT_GAIN} rounds of the ${part} found no gain, so Ratel stopped. Change the prompt, the playbook or the eval rules, and it starts again.`,
    };
  }
  return null;
}

const NEWEST_RESULTS = 50;

/** A round for the same place could not test what it learned, and no person acted since. */
async function isUntestedStill(
  /** The rounds of the part, the newest first. */
  rounds: readonly HarnessRunRow[],
  place: Cause["place"],
  approved: readonly ApprovedRule[],
  { db, ownAgent }: WatchDeps,
): Promise<boolean> {
  const idOf = (one: Cause["place"]) => one && placeId(one);
  for (const run of rounds) {
    if (isUntested(run)) {
      const [decision] = await db
        .select({ numbers: harnessDecisions.numbers })
        .from(harnessDecisions)
        .where(eq(harnessDecisions.runId, run.id));
      // A round that a person started names no place, so it counts for each one.
      if (!decision || idOf(decision.numbers.place) === idOf(place)) {
        return !(await changedSinceRound(run, approved, db)) && !(await ownAgent(run)).ok;
      }
    }
    // A person started a newer round, so they saw the one before.
    if (run.startedBy !== HARNESS_ACTOR) return false;
  }
  return false;
}

/** Whether the live prompt, the live playbook or the rules are not the ones of this round. */
async function changedSinceRound(
  run: HarnessRunRow | undefined,
  approved: readonly ApprovedRule[],
  db: HarnessDb,
): Promise<boolean> {
  if (!run) return false;
  const [prompts, playbook, moved] = await Promise.all([
    listPrompts(run.projectId, { status: "published" }, db),
    livePlaybookOf(run.projectId, db),
    db
      .select({ id: harnessLiveTexts.id })
      .from(harnessLiveTexts)
      .where(
        and(
          eq(harnessLiveTexts.projectId, run.projectId),
          or(
            gte(harnessLiveTexts.liveAt, run.createdAt),
            gte(harnessLiveTexts.endedAt, run.createdAt),
          ),
        ),
      )
      .limit(1),
  ]);
  // A copied prompt changes no version.
  if (moved.length > 0) return true;
  const live = prompts.find(({ id }) => id === run.promptId);
  if ((live?.version ?? null) !== run.baseVersion) return true;
  if ((playbook?.version ?? null) !== run.basePlaybookVersion) return true;
  const textOf = (rules: readonly { id: string; definition: unknown }[]) =>
    JSON.stringify(rules.map(({ id, definition }) => [id, definition]).sort());
  return run.rules !== null && textOf(run.rules) !== textOf(approved.map(({ asEval }) => asEval));
}

/** The text that went live last and still is, while its effect counts for the decision. */
async function newestLiveText(
  projectId: string,
  now: Date,
  db: HarnessDb,
): Promise<Pick<HarnessLiveTextRow, "kind" | "verdict" | "liveAt"> | null> {
  const [newest] = await db
    .select()
    .from(harnessLiveTexts)
    .where(
      and(
        eq(harnessLiveTexts.projectId, projectId),
        isNull(harnessLiveTexts.endedAt),
        gt(harnessLiveTexts.liveAt, new Date(now.getTime() - NORMAL_DAYS * DAY_MS)),
      ),
    )
    .orderBy(desc(harnessLiveTexts.liveAt))
    .limit(1);
  return newest ?? null;
}

/** Tells the people that a round that Ratel started has a tested version for them, or that it has none. */
export async function tellRoundEnd(
  projectId: string,
  runId: string,
  { db, tell }: Pick<WatchDeps, "db" | "tell">,
): Promise<void> {
  const run = await getHarnessRun(projectId, runId, db);
  const part = run && partOfRun(run);
  if (!part || run.startedBy !== HARNESS_ACTOR || !run.finishedAt) return;
  const waits = [...waitingRuns(await loadResults(projectId, NEWEST_RESULTS, db)).values()];
  const isReady = waits.includes(run.id);
  const title = isReady
    ? `A better ${part} waits for you`
    : isUntested(run)
      ? `Ratel could not test a new ${part}`
      : `The round of the ${part} found no gain`;
  await tell({
    projectId,
    key: `harness-round:${run.id}`,
    title,
    text: isReady
      ? "Ratel trained and tested it. Look at the result, and put it live when you agree."
      : (run.outcomeMessage ?? "The live version stays as it is."),
    path: harnessPartHref(projectId, part),
  });
}

/** The newest decisions, the newest first. */
export async function listDecisions(
  projectId: string,
  limit: number,
  db: HarnessDb,
): Promise<HarnessDecisionRow[]> {
  return db
    .select()
    .from(harnessDecisions)
    .where(eq(harnessDecisions.projectId, projectId))
    .orderBy(desc(harnessDecisions.day))
    .limit(limit);
}
