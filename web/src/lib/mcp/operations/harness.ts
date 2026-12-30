import { z } from "zod";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError, notFound } from "@/lib/mcp/errors";
import {
  CONTENT_WITHHELD_HINT,
  defaultContentAccessDeps,
  mayCopyContent,
  mayReadContent,
} from "@/lib/mcp/operations/content-access";
import { requester } from "@/lib/mcp/operations/evals";
import { projectScoped, uuidParam } from "@/lib/mcp/operations/params";
import { enabledForCaller } from "@/lib/mcp/operations/session-issue-tools";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import { capRows, limitParam, round, TruncationTracker } from "@/lib/mcp/serialize";
import { getDb } from "@/lib/platform/db/client";
import type { FeatureFlagDeps } from "@/lib/platform/experimental-features";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { wilsonInterval } from "@/lib/readings/stats";
import { changedCases } from "@/lib/views/harness/changed-cases";
import { harnessEnabledForProject } from "@/lib/views/harness/gate";
import {
  MAX_MEASURE_ANSWERS,
  type StartMeasurementResult,
  startMeasurement,
} from "@/lib/views/harness/measure";
import { loadRunResult } from "@/lib/views/harness/page-load";
import type { RunResult } from "@/lib/views/harness/page-model";
import { PARTS } from "@/lib/views/harness/parts";
import { playbookSection } from "@/lib/views/harness/playbook";
import type { AnswerProof, CaseProof } from "@/lib/views/harness/proof";
import {
  agentAnswersOf,
  armResultsOf,
  candidatesOf,
  candidateTexts,
  getHarnessRun,
  type HarnessDb,
  listHarnessRuns,
} from "@/lib/views/harness/queries";
import { type CostDeps, liveCostDeps, loadRoundCost } from "@/lib/views/harness/round-cost";
import { partOfRun } from "@/lib/views/harness/run-part";
import type {
  HarnessArmResultRow,
  HarnessCandidateRow,
  HarnessRunRow,
} from "@/lib/views/harness/schema";
import { loadHistory } from "@/lib/views/harness/self-healing";
import {
  changeSettings,
  loadSettings,
  type SettingsDeps,
  type SettingsView,
} from "@/lib/views/harness/settings";
import { type Change, isProven } from "@/lib/views/harness/shapley";
import { type HarnessShares, loadShares } from "@/lib/views/harness/shares";
import { sharesView } from "@/lib/views/harness/shares-view";
import {
  type ShipDeps,
  type ShipResult,
  type ShipState,
  shipHarnessCandidate,
  shipStatesOf,
  withdrawPlaybook,
} from "@/lib/views/harness/ship";
import {
  type StartHarnessDeps,
  type StartHarnessResult,
  startHarnessRun,
} from "@/lib/views/harness/start";
import { LIVE_TASKS_A_DAY, MAX_MONTHLY_LIMIT_USD } from "@/lib/views/harness/thresholds";
import {
  type LiveTrack,
  liveTrackDeps,
  loadShownTrack,
  type Sides,
  type TrackDeps,
} from "@/lib/views/harness/track";
import { countedArms, isUntested, nextTest, type OwnAgent } from "@/lib/views/harness/untested";
import { listDecisions } from "@/lib/views/harness/watch";
import { markLive, takeBack } from "@/lib/views/harness/way-back";
import {
  liveOwnAgent,
  liveSettingsDeps,
  liveShipDeps,
  liveStartDeps,
} from "@/lib/views/harness/wiring";

/**
 * The Harness optimizer as tools (ADR-0039, `harness`): start a run, list the runs, read one
 * with its candidate, its two arms and the changed test cases, measure what each part adds, approve and ship a candidate, and take the live playbook
 * back. A candidate is learned from captured text, so its text follows `content-access.ts`.
 */

export type HarnessOperationDeps = {
  db: () => HarnessDb;
  enabled: (projectId: string) => Promise<boolean>;
  start: () => StartHarnessDeps;
  ship: () => ShipDeps;
  settings: () => SettingsDeps;
  track: () => TrackDeps;
  costs: () => CostDeps;
  ownAgent: (run: HarnessRunRow) => Promise<OwnAgent>;
  organizationIdOf: (projectId: string) => Promise<string | null>;
  contentOptIn: (projectId: string) => Promise<boolean>;
};

const liveDeps: HarnessOperationDeps = {
  db: getDb,
  enabled: (projectId) => harnessEnabledForProject(projectId),
  start: liveStartDeps,
  ship: liveShipDeps,
  settings: liveSettingsDeps,
  track: () => liveTrackDeps(),
  costs: () => liveCostDeps(),
  ownAgent: (run) => liveOwnAgent()(run),
  organizationIdOf: async (projectId) => (await getOrganizationByProjectId(projectId))?.id ?? null,
  ...defaultContentAccessDeps,
};

/** Whether the harness tools exist for this caller: `harness` of its organization. */
export function harnessForCaller(
  auth: McpAuthContext,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  return enabledForCaller("harness", auth, deps);
}

export function harnessOperations(deps: HarnessOperationDeps = liveDeps): McpOperation[] {
  return [
    defineOperation({
      id: "start_harness_run",
      domain: "writes",
      title: "Start a harness run",
      description:
        "Learn from the project's traces and score the result on unseen cases. Ask the person which part to improve: prompt edits lines of the system prompt, playbook builds lessons that go after it. The other part stays as it is live. One run at a time. Takes hours, spends the daily model budget, and sandbox runs when the project's own agent scores it. Publishes nothing. Read it with get_harness_run.",
      keywords: ["optimize prompt", "gepa", "ace", "playbook", "learn from traces"],
      scope: "project",
      mutates: true,
      apiKeyScope: "evals:write",
      params: z.object({
        ...projectScoped,
        part: z.enum(["prompt", "playbook"]).describe("What to improve."),
        promptId: uuidParam()
          .optional()
          .describe(
            "The agent's Catalog prompt, from list_prompts: a prompt run improves it, a playbook run adds lessons to it. Leave out when the prompt is only in the agent's code.",
          ),
        eval: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe(
            "The eval that scores, by name or id. Default: the one that covers the prompt.",
          ),
        splitFrom: uuidParam()
          .optional()
          .describe("An earlier harness run: use its cases, so the two results compare."),
      }),
      async execute(ctx, params) {
        await requireEnabled(deps, ctx);
        const organizationId = ctx.organizationId ?? (await deps.organizationIdOf(ctx.projectId));
        if (!organizationId) throw notFound("project");
        const started = await startHarnessRun(
          {
            subject: { projectId: ctx.projectId, organizationId },
            part: params.part,
            ...(params.promptId ? { promptId: params.promptId } : {}),
            ...(params.eval ? { evalName: params.eval } : {}),
            ...(params.splitFrom ? { splitFrom: params.splitFrom } : {}),
            startedBy: requester(ctx.auth),
          },
          deps.start(),
        );
        if (!started.ok) throw refusal(started);
        return {
          data: { run: runView(started.run) },
          hint: "get_harness_run reads its progress and, when it ends, its arms.",
        };
      },
    }),
    defineOperation({
      id: "measure_harness_parts",
      domain: "writes",
      title: "Measure what each harness part adds",
      description:
        "Score four versions of the agent on the same test cases: before Harness, new prompt only, new playbook only, and both. Needs an improved prompt and an improved playbook. At most 240 agent answers, less when earlier scores can be used again: tell the person before you start it. Spends the daily model budget, and sandbox runs. Trains and publishes nothing. Read it with get_harness_shares.",
      keywords: ["shap", "shapley", "what does the playbook add", "contribution"],
      scope: "project",
      mutates: true,
      apiKeyScope: "evals:write",
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        await requireEnabled(deps, ctx);
        const organizationId = ctx.organizationId ?? (await deps.organizationIdOf(ctx.projectId));
        if (!organizationId) throw notFound("project");
        const started = await startMeasurement(
          {
            subject: { projectId: ctx.projectId, organizationId },
            startedBy: requester(ctx.auth),
          },
          deps.start(),
        );
        if (!started.ok) throw refusal(started);
        const { id, status, createdAt } = started.run;
        return {
          data: {
            measurement: { id, status, createdAt: createdAt.toISOString() },
            maxAgentAnswers: MAX_MEASURE_ANSWERS,
          },
          hint: "get_harness_shares reads its progress and, when it ends, the share of each part.",
        };
      },
    }),
    defineOperation({
      id: "get_harness_settings",
      domain: "improvement",
      title: "Get the harness settings",
      description:
        "What Ratel may improve by itself: each part (prompt, playbook) on or off, why one cannot be on, the approved eval rules, a warning with each rule that passes less than 80% of the live tasks, and the monthly limit in USD with what live scoring and training spent of it. Both parts are off until a person turns one on. While one is on, Ratel scores at most 200 live tasks a day.",
      keywords: ["self-healing", "auto improve", "monthly limit", "harness budget"],
      scope: "project",
      mutates: false,
      apiKeyScope: "evals:read",
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        await requireEnabled(deps, ctx);
        return {
          data: settingsData(await loadSettings(ctx.projectId, deps.settings())),
          hint: "change_harness_settings turns a part on or off and sets the limit.",
        };
      },
    }),
    defineOperation({
      id: "list_harness_decisions",
      domain: "improvement",
      title: "List what Ratel decided for Harness",
      description:
        "What Ratel saw in the live quality of the project each day while a part is on, newest first: normal, started (a round, with its run id), waited or blocked, the part that the cause points at, the reason in words, and the numbers (the pass rate of each eval rule now and in the 4 weeks before, the place of the failures, tool errors, corrections). history tells the same story in sentences, with what went live and how live quality changed after it.",
      keywords: ["self-healing", "why did harness", "quality drop", "harness history"],
      scope: "project",
      mutates: false,
      apiKeyScope: "evals:read",
      params: z.object({ ...projectScoped, limit: z.number().int().min(1).max(100).default(30) }),
      async execute(ctx, { limit }) {
        await requireEnabled(deps, ctx);
        const [rows, history] = await Promise.all([
          listDecisions(ctx.projectId, limit, deps.db()),
          loadHistory(ctx.projectId, deps.db()),
        ]);
        return {
          data: {
            count: rows.length,
            decisions: rows.map(({ day, outcome, code, part, runId, reason, numbers }) => ({
              day,
              outcome,
              code,
              part,
              runId,
              reason,
              numbers,
            })),
            history: history.map(({ at, text }) => ({ at: at.toISOString(), text })),
          },
        };
      },
    }),
    defineOperation({
      id: "change_harness_settings",
      domain: "writes",
      title: "Change the harness settings",
      description:
        "Turn a part (prompt, playbook) on or off, or set the monthly limit in USD. A part that is on lets Ratel score live tasks and start training by itself, which spends money: call it only after a person said yes. It publishes nothing. A part needs 3 approved eval rules, and the prompt needs a prompt that Ratel can read. The answer warns about each rule that passes less than 80% of the live tasks: tell the person. The project agent cannot change them.",
      keywords: ["turn on harness", "self-healing", "monthly limit", "harness budget"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        prompt: z.boolean().optional().describe("Whether Ratel may train the prompt by itself."),
        playbook: z
          .boolean()
          .optional()
          .describe("Whether Ratel may train the playbook by itself."),
        monthlyLimitUsd: z
          .number()
          .min(0)
          .max(MAX_MONTHLY_LIMIT_USD)
          .optional()
          .describe("What scoring and training may cost in a calendar month."),
      }),
      async execute(ctx, { prompt, playbook, monthlyLimitUsd }) {
        await requireEnabled(deps, ctx);
        requirePerson(ctx, "change what Harness does by itself");
        const settings = deps.settings();
        const changed = await changeSettings(
          {
            projectId: ctx.projectId,
            actor: requester(ctx.auth),
            change: { prompt, playbook, monthlyLimitUsd },
          },
          settings,
        );
        if (!changed.ok) {
          const kind = changed.code === "off" ? "forbidden" : "invalid_params";
          throw new McpOperationError(kind, changed.message, { reason: changed.code });
        }
        return { data: settingsData(await loadSettings(ctx.projectId, settings)) };
      },
    }),
    defineOperation({
      id: "approve_harness_candidate",
      domain: "writes",
      title: "Approve and ship a harness candidate",
      description:
        "Put a candidate of a finished harness run live: a prompt as the next version of its Catalog prompt (one outside the Catalog cannot ship), a playbook in place of the live one (GET /v1/agent-config). Refused when the other part changed after the run started: start a new run. It changes the live agent: call it only after a person read the text and the worse cases and said yes.",
      keywords: ["ship prompt", "ship playbook", "approve candidate", "publish harness candidate"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        candidateId: uuidParam().describe("The candidate id, from get_harness_run."),
      }),
      async execute(ctx, { candidateId }) {
        await requireEnabled(deps, ctx);
        requirePerson(ctx, "approve a harness candidate");
        const shipped = await shipHarnessCandidate(
          { projectId: ctx.projectId, candidateId, actor: requester(ctx.auth) },
          deps.ship(),
        );
        if (!shipped.ok) throw shipRefusal(shipped);
        const { shipment, already } = shipped;
        return {
          data: {
            candidateId,
            kind: shipment.kind,
            version: shipment.version,
            shippedAt: shipment.shippedAt.toISOString(),
            already,
          },
          hint:
            shipment.kind === "playbook"
              ? "The agent must add playbook.text of GET /v1/agent-config to its system prompt."
              : "publish_prompt with the older version restores the prompt.",
        };
      },
    }),
    defineOperation({
      id: "withdraw_harness_playbook",
      domain: "writes",
      title: "Withdraw the live playbook",
      description:
        "Take the live playbook of the project back, with nothing in its place: GET /v1/agent-config then has no playbook. Its shipment stays in the history with the time it ended, and approve_harness_candidate can make it live again. It changes what the live agent reads: call it only after a person said yes. The project agent cannot withdraw.",
      keywords: ["remove playbook", "stop playbook", "take back playbook", "roll back playbook"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        candidateId: uuidParam().describe("The candidate that is live, from get_harness_run."),
      }),
      async execute(ctx, { candidateId }) {
        await requireEnabled(deps, ctx);
        requirePerson(ctx, "withdraw a playbook");
        const withdrawn = await withdrawPlaybook(
          { projectId: ctx.projectId, candidateId },
          deps.ship(),
        );
        if (!withdrawn.ok) throw shipRefusal(withdrawn);
        const { version, shippedAt, endedAt } = withdrawn.shipment;
        return {
          data: {
            candidateId,
            version,
            shippedAt: shippedAt.toISOString(),
            endedAt: endedAt?.toISOString() ?? null,
          },
          hint: "approve_harness_candidate makes a playbook live again.",
        };
      },
    }),
    defineOperation({
      id: "mark_harness_live",
      domain: "writes",
      title: "Say that a copied harness text is live",
      description:
        "Keep that a person copied a candidate into the agent's own code and that it is live from now. Ratel sees a copied text by itself when the traces hold the system prompt: use this when they do not. Ratel then compares live quality before and after, and the next run starts from this text. It changes nothing in the agent. Call it only after a person said that the text is live.",
      keywords: ["copied prompt", "copied playbook", "i put it live", "went live"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        candidateId: uuidParam().describe("The candidate id, from get_harness_run."),
      }),
      async execute(ctx, { candidateId }) {
        await requireEnabled(deps, ctx);
        requirePerson(ctx, "say that a text is live");
        const marked = await markLive(
          { projectId: ctx.projectId, candidateId, actor: requester(ctx.auth) },
          deps.ship(),
        );
        if (!marked.ok) throw shipRefusal(marked);
        const { live, already } = marked;
        return {
          data: { candidateId, kind: live.kind, liveAt: live.liveAt.toISOString(), already },
          hint: "get_harness_run has the comparison of live quality.",
        };
      },
    }),
    defineOperation({
      id: "take_back_harness_text",
      domain: "writes",
      title: "Put the version before a harness text back",
      description:
        "Take back a candidate that is live. Shipped: the text from before goes live again as a new version, a prompt in the Catalog and a playbook in GET /v1/agent-config. Copied: Ratel cannot change the agent's code, so this keeps that the person put the old text back; baseText or basePlaybook of get_harness_run has it. The cases that got worse guard the next run. It changes what the live agent reads: call it only after a person said yes.",
      keywords: ["roll back", "restore prompt", "worse on live traffic", "undo harness"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        candidateId: uuidParam().describe("The candidate that is live, from get_harness_run."),
      }),
      async execute(ctx, { candidateId }) {
        await requireEnabled(deps, ctx);
        requirePerson(ctx, "put a version back");
        const back = await takeBack(
          { projectId: ctx.projectId, candidateId, actor: requester(ctx.auth) },
          deps.ship(),
        );
        if (!back.ok) throw shipRefusal(back);
        const { live, version } = back;
        return {
          data: {
            candidateId,
            kind: live.kind,
            how: live.how,
            // The new version that has the text from before. Null: nothing is in its place.
            version,
            endedAt: live.endedAt?.toISOString() ?? null,
          },
        };
      },
    }),
    defineOperation({
      id: "get_harness_shares",
      domain: "improvement",
      title: "Get what each harness part adds",
      description:
        "What the improved prompt and the improved playbook each add to the overall score of the agent, in SHAP values with 95% intervals. The shares add up to the gain. onTop says what a part adds when the other one is there. proven false: the interval contains 0, so the test cannot tell. stale names a part that changed since. About the test cases, not live traffic. gains has each part's own run.",
      keywords: ["shap", "shapley", "contribution", "overall score", "prompt or playbook"],
      scope: "project",
      mutates: false,
      apiKeyScope: "evals:read",
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        await requireEnabled(deps, ctx);
        const shares = await loadShares(ctx.projectId, deps.db());
        return {
          data: sharesData(ctx.projectId, shares),
          hint: shares.result
            ? "measure_harness_parts measures again after a part changed."
            : shares.canMeasure
              ? "measure_harness_parts starts the measurement."
              : "A measurement needs an improved prompt and an improved playbook: start_harness_run.",
        };
      },
    }),
    defineOperation({
      id: "list_harness_runs",
      domain: "improvement",
      title: "List harness runs",
      description:
        "The project's harness runs, newest first: the part each one improves (prompt or playbook), its status, why it ended, its number of cases and what its models cost. newRun says what the agent answers of a new run cost at most (measureCost: those of a measurement). get_harness_run reads one with its results.",
      keywords: ["harness", "optimizer", "gepa", "ace"],
      scope: "project",
      mutates: false,
      apiKeyScope: "evals:read",
      params: z.object({ ...projectScoped, limit: limitParam }),
      async execute(ctx, { limit }) {
        await requireEnabled(deps, ctx);
        const tracker = new TruncationTracker();
        const [rows, newRun] = await Promise.all([
          listHarnessRuns(ctx.projectId, limit + 1, deps.db()),
          loadRoundCost(ctx.projectId, deps.costs()),
        ]);
        const runs = tracker.take(capRows(rows, limit)).map(runView);
        return {
          data: { count: runs.length, newRun, runs },
          truncated: tracker.value,
          hint: runs.length === 0 ? "start_harness_run starts one." : "get_harness_run reads one.",
        };
      },
    }),
    defineOperation({
      id: "get_harness_run",
      domain: "improvement",
      title: "Get a harness run",
      description:
        "One harness run: its candidate with the full new prompt or playbook; result, the pass rate before and after, if the test proves the gain, how it was trained, and the changed cases with question, both answers and verdicts; the arms (baseline, and prompt or playbook). Once a candidate is live (shipped, seen in new traces, or marked by a person), live compares the prediction with the live scorers: better, no_change, worse or not_enough_data. notTested: a model made up too many tool answers, so the test says nothing about the candidate.",
      keywords: ["harness results", "before and after", "proof", "live result", "prompt candidate"],
      scope: "project",
      mutates: false,
      apiKeyScope: "evals:read",
      params: z.object({
        ...projectScoped,
        runId: uuidParam().describe("The run id, from list_harness_runs."),
      }),
      async execute(ctx, { runId }) {
        await requireEnabled(deps, ctx);
        const db = deps.db();
        const run = await getHarnessRun(ctx.projectId, runId, db);
        if (run?.kind !== "training") throw notFound("harness run");
        const candidates = await candidatesOf(run.id, db);
        const [ships, allRows, readable, agentAnswers] = await Promise.all([
          shipStatesOf(run, candidates, db),
          armResultsOf(run.id, db),
          mayReadContent(ctx, deps),
          agentAnswersOf(run.id, db),
        ]);
        // A run that could not test has no score to show.
        const rows = countedArms(run, allRows);
        // The answers and questions of the test cases also need the project's own consent.
        const mayReadCases = await mayCopyContent(ctx, deps);
        const [texts, result] = await Promise.all([
          readable ? candidateTexts(candidates, db) : new Map<string, string>(),
          loadRunResult(run, { arms: rows, agentAnswers, readable: mayReadCases }, db),
        ]);
        const arms = rows.toSorted(
          (a, b) => Number(b.arm === "baseline") - Number(a.arm === "baseline"),
        );
        const [method] = run.methods;
        const times = [...ships.values()].flatMap(({ history }) => history);
        const live = await loadShownTrack(run, times, rows, deps.track());
        return {
          data: {
            run: {
              ...runView(run),
              // What the run asked the agent for: at most 60 to train and 120 to test.
              agentAnswers,
              progress: method
                ? {
                    phase: run.progress[method]?.phase ?? "waiting",
                    steps: run.progress[method]?.steps ?? 0,
                    message: run.progress[method]?.message ?? null,
                  }
                : null,
            },
            ...(readable
              ? {
                  baseText: run.baseText || null,
                  basePlaybook: playbookSection(run.basePlaybook),
                }
              : { contentWithheld: true }),
            candidates: candidates.map((one) =>
              candidateView(one, texts, readable, ships.get(one.id)),
            ),
            result: resultView(result, readable),
            // The text is there to read and to copy, but nothing says that it helps.
            notTested: isUntested(run)
              ? {
                  why: run.outcomeMessage,
                  nextStep: nextTest(await deps.ownAgent(run)),
                }
              : null,
            arms: arms.map((row) => armView(row, arms)),
            live: live === "unavailable" ? { unavailable: true } : live && liveTrackView(live),
          },
          hint: hintOf(run, readable),
        };
      },
    }),
  ];
}

function settingsData({
  parts,
  budget,
  rules,
  replyOnly,
  ruleWarning: { low, unknown },
  minRules,
  blocked,
  onSince,
}: SettingsView) {
  return {
    parts: PARTS.map((part) => ({ part, on: parts[part], blocked: blocked[part] })),
    onSince: onSince?.toISOString() ?? null,
    rules,
    /** Their judge reads the tool calls too from the moment a part is turned on. */
    rulesThatReadOnlyTheReply: replyOnly,
    /** Rules that a person should look at before Ratel starts rounds for them. */
    warning: low && {
      message: `${low.title}. ${low.why} change_scorer changes a rule.`,
      rules: low.rules.map(({ id, name, href, scored, passRate }) => ({
        scorerId: id,
        name,
        passRate: passRate === null ? null : round(passRate),
        scoredTasks: scored,
        href,
      })),
    },
    ratesNotKnown: unknown,
    minRules,
    liveTasksADay: LIVE_TASKS_A_DAY,
    month: {
      limitUsd: budget.limitUsd,
      scoringUsd: round(budget.scoringUsd),
      trainingUsd: round(budget.trainingUsd),
      leftUsd: round(budget.leftUsd),
    },
  };
}

function sharesData(projectId: string, shares: HarnessShares) {
  const { result, gains, stale, open, problem, canMeasure, maxAgentAnswers } = shares;
  const change = (one: Change) => ({
    share: round(one.change),
    interval: { low: round(one.low), high: round(one.high) },
    proven: isProven(one),
  });
  return {
    result: result && {
      measurementId: result.runId,
      measuredAt: result.measuredAt.toISOString(),
      // The same line as on the page, in points that add up.
      summary: sharesView(projectId, shares).result?.summary ?? null,
      cases: result.cases,
      before: round(result.before),
      after: round(result.after),
      gain: change(result.gain),
      shares: result.shares.map(({ part, ...one }) => ({ part, ...change(one) })),
      onTop: result.onTop.map(({ part, better, worse, ...one }) => {
        const { share: adds, ...rest } = change(one);
        return { part, adds, ...rest, better, worse };
      }),
      versions: result.versions.map(({ passRate, interval, ...one }) => ({
        ...one,
        passRate: round(passRate),
        interval: interval && { low: round(interval.low), high: round(interval.high) },
      })),
    },
    stale,
    gains: gains.map((one) => ({
      ...one,
      before: round(one.before),
      after: round(one.after),
    })),
    open,
    problem,
    canMeasure,
    maxAgentAnswers,
  };
}

async function requireEnabled({ enabled }: HarnessOperationDeps, ctx: OperationContext) {
  if (await enabled(ctx.projectId)) return;
  throw new McpOperationError("forbidden", "Harness is not on for this project (harness).", {
    reason: "harness_off",
  });
}

function requirePerson({ auth }: OperationContext, what: string): void {
  if (auth.kind !== "project-agent") return;
  throw new McpOperationError("forbidden", `A person must ${what}.`, { reason: "needs_person" });
}

function refusal({
  code,
  message,
}: Extract<StartHarnessResult | StartMeasurementResult, { ok: false }>): McpOperationError {
  if (code === "not_found") return notFound("prompt");
  const kind =
    code === "off" || code === "not_allowed"
      ? "forbidden"
      : code === "already_running" || code === "not_ready" || code === "over_month"
        ? "conflict"
        : "invalid_params";
  return new McpOperationError(kind, message, { reason: code });
}

function shipRefusal({ code, message }: Extract<ShipResult, { ok: false }>): McpOperationError {
  if (code === "not_found") return notFound("harness candidate");
  return new McpOperationError(code === "off" ? "forbidden" : "conflict", message, {
    reason: code,
  });
}

function runView(run: HarnessRunRow) {
  const { split } = run;
  return {
    id: run.id,
    status: run.status,
    outcome: run.outcomeCode,
    outcomeMessage: run.outcomeMessage,
    prompt: run.promptId
      ? { id: run.promptId, name: run.promptName, baseVersion: run.baseVersion }
      : null,
    // The live playbook when the run started. Null: there was none.
    basePlaybookVersion: run.basePlaybookVersion,
    part: partOfRun(run),
    method: run.methods[0] ?? null,
    evaluator: run.evaluator,
    evalId: run.evalId,
    notes: run.notes,
    cases: split && {
      train: split.train.length,
      validation: split.validation.length,
      test: split.test.length,
    },
    splitFrom: run.splitFrom,
    spendUsd: round(run.spendUsd),
    startedBy: run.startedBy,
    createdAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
  };
}

function candidateView(
  { id, method, kind, promptVersionId, playbook, summary }: HarnessCandidateRow,
  texts: ReadonlyMap<string, string>,
  readable: boolean,
  ship: ShipState | undefined,
) {
  return {
    id,
    method,
    kind,
    promptVersionId,
    lessons: playbook?.items.length ?? null,
    ship: ship && {
      state: ship.state,
      version: ship.shipment?.version ?? null,
      shippedAt: ship.shipment?.shippedAt.toISOString() ?? null,
      endedAt: ship.shipment?.endedAt?.toISOString() ?? null,
      // The newest time that it was live: shipped by Ratel, seen in the traces, or marked by a person.
      live: ship.history[0]
        ? {
            how: ship.history[0].how,
            match: ship.history[0].match,
            liveAt: ship.history[0].liveAt.toISOString(),
            endedAt: ship.history[0].endedAt?.toISOString() ?? null,
          }
        : null,
      canShip: ship.canShip,
      // The part that changed since, so the scores are about an older agent.
      changed: ship.changed,
      reason: ship.reason,
    },
    ...(readable
      ? {
          summary,
          text: texts.get(id) ?? null,
          playbook: playbook?.items ?? null,
          playbookMarkdown: playbookSection(playbook),
        }
      : {}),
  };
}

/** The better cases with their text. The worse ones are always all there. */
const BETTER_CASES = 10;

/** The run as the Harness page shows it. Null: the two arms have no score yet. */
function resultView({ gain, proof, training }: RunResult, readable: boolean) {
  if (!gain || !proof) return null;
  const rate = ({ passRate, passed, scored }: NonNullable<RunResult["gain"]>["before"]) => ({
    passRate: round(passRate),
    passed,
    cases: scored,
  });
  const casesOf = (change: CaseProof["change"]) =>
    proof.cases.filter((one) => one.change === change);
  const better = casesOf("better");
  return {
    title: gain.title,
    verdict: gain.kind,
    proven: gain.kind === "better",
    headline: gain.headline,
    why: gain.text,
    against: gain.against,
    // Null: not known. The warning means more than 10% more.
    costPerAnswer: gain.cost && {
      change: round(gain.after.costChange),
      text: gain.cost.text,
      warning: gain.cost.isMuchMore,
    },
    before: rate(gain.before),
    after: rate(gain.after),
    counts: proof.counts,
    changedCases: [...casesOf("worse"), ...better.slice(0, BETTER_CASES)].map((one) =>
      caseView(one, readable),
    ),
    betterCasesNotShown: Math.max(0, better.length - BETTER_CASES),
    training: training.map(({ label, text }) => ({ label, text })),
  };
}

/** `readable` false: the caller may read no text, and `contentWithheld` already says so. */
function caseView({ id, change, question, before, after }: CaseProof, readable: boolean) {
  const missing = (view: CaseProof["question"]) =>
    readable && view.missing !== null ? { missing: view.missing } : {};
  const answer = ({ answer: said, verdict, reasons }: AnswerProof) => ({
    answer: said.text,
    ...missing(said),
    verdict,
    reasons,
  });
  return {
    turnId: id,
    change,
    question: question.text,
    ...missing(question),
    before: answer(before),
    after: answer(after),
  };
}

function armView(row: HarnessArmResultRow, arms: readonly HarnessArmResultRow[]) {
  const { passed, failed } = row;
  const interval =
    passed === null || failed === null ? null : wilsonInterval(passed, passed + failed);
  return {
    arm: row.arm,
    status: row.status,
    message: row.message,
    evaluator: row.evaluator,
    cases: row.cases,
    passed,
    failed,
    invalid: row.invalid,
    passRate: round(row.passRate),
    interval: interval && { low: round(interval.low), high: round(interval.high) },
    costUsd: round(row.costUsd, 6),
    latencyMs: round(row.latencyMs, 0),
    // `oneStep`: the cases that were scored on the next action of a long task, not on all of it.
    standIn: row.standIn,
    // The turns that changed against the baseline.
    changed: row.arm === "baseline" ? null : changedCases(arms, row.arm),
  };
}

/** A shipped candidate: what the eval predicted and what the live scorers show. */
function liveTrackView(track: LiveTrack) {
  const sides = ({ before, after }: Sides) => ({
    before: { ...before, passRate: round(before.passRate) },
    after: { ...after, passRate: round(after.passRate) },
  });
  return {
    arm: track.arm,
    liveAt: track.liveAt.toISOString(),
    verdict: track.verdict,
    message: track.message,
    runsAfter: track.runs,
    predicted: { before: round(track.predicted.before), after: round(track.predicted.after) },
    measured: track.measured && sides(track.measured),
    scorers: track.scorers.map((one) => ({ id: one.id, name: one.name, ...sides(one) })),
  };
}

function hintOf(run: HarnessRunRow, readable: boolean): string {
  const withheld = readable ? "" : ` ${CONTENT_WITHHELD_HINT}`;
  if (!run.finishedAt) return `The run goes on. Read it again later.${withheld}`;
  if (run.outcomeCode === "unreliable") {
    return `The scores of this run are not reliable: name no winner from them.${withheld}`;
  }
  if (isUntested(run)) {
    return `Ratel could not test this candidate: say so, give no score and do not advise it. nextStep of notTested says how to test it.${withheld}`;
  }
  return `A few changed cases prove nothing. get_turn reads a case that got worse.${withheld}`;
}
