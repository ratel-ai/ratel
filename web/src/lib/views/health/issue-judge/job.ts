import { and, eq, inArray, sql } from "drizzle-orm";
import { type Config, getConfig } from "@/config";
import { composition } from "@/lib/composition/ports";
import type { ClosedQuestionClient, ClosedQuestionsPort } from "@/lib/contracts/closed-questions";
import type { TextModel } from "@/lib/contracts/models";
import { ratelBudgetCostFor } from "@/lib/ingest/pricing";
import { loadToolCorpus } from "@/lib/ingest/runtime-catalog/inventory";
import { JUDGE_SESSION_ISSUES_JOB } from "@/lib/jobs/kinds";
import { jobs } from "@/lib/jobs/schema";
import { getDb } from "@/lib/platform/db/client";
import { deploymentEnvironment } from "@/lib/platform/environment";
import { getLogger } from "@/lib/platform/logger";
import type { Organization } from "@/lib/platform/organizations";
import { type ProviderChoice, providersFor } from "@/lib/platform/provider-routing";
import type { AnthropicBackend } from "@/lib/readings/anthropic/client";
import {
  closedQuestionsPort,
  decisionClosedQuestions,
} from "@/lib/readings/decisions/closed-questions";
import type { DecisionVendorName } from "@/lib/readings/decisions/vendors";
import { models } from "@/lib/readings/models";
import { DAILY_ORG_BUDGET_USD } from "@/lib/views/eval-gate/models";
import {
  loadSessionIssue,
  type SessionIssueMarks,
  type SessionIssueRequest,
} from "@/lib/views/health/session-issues/session-marks";
import { contentOptIn } from "@/lib/views/session-replay/runs";
import { CHECK_FEATURE, checkFinding, pendingChecks } from "./check";
import {
  AGENT_FOUND_KIND,
  foundIssueSessions,
  openSweep,
  type ProveResult,
  proveProposals,
  type SweepResult,
} from "./find";
import {
  sessionIssueAgentEnabled,
  sessionIssueJudgeEnabled,
  sessionIssueReadsEnabled,
} from "./gate";
import {
  HEALTH_FINDING_KIND,
  type InvestigateResult,
  type InvestigationAgent,
  investigationSeams,
  openInvestigations,
  pendingSignalChecks,
  signalSessionIds,
  signalToolIds,
} from "./investigate";
import {
  checkAnswer,
  JUDGE_CALL_CAP_USD,
  JUDGE_MAX_TOKENS,
  JUDGE_SCHEMA,
  judgePrompt,
  pickIssues,
} from "./judge";
import { READ_FEATURE, type ReadResult, readRuns } from "./reads";
import { sessionsOf } from "./sessions";
import {
  judgedHashes,
  listJudgeCandidates,
  reserveJudgeCall,
  saveFinding,
  settleJudgeCall,
} from "./store";

export const JUDGE_JOB = JUDGE_SESSION_ISSUES_JOB;
export const JUDGE_FEATURE = "session_issue_judge";

const logger = getLogger("issue-judge/job");

type Db = ReturnType<typeof getDb>;

/** The model the judge runs on here, or null: with none, nothing is queued, reserved or sent. */
export function judgeModel(
  config: Config = getConfig(),
  environment: string = deploymentEnvironment(),
  claude?: AnthropicBackend | null,
): TextModel | null {
  return models.text(JUDGE_FEATURE, { config, environment, claude });
}

/** Owned (ADR-0004): every read and the model are injectable, so the job is testable without the rest. */
export interface JudgeDeps {
  db?: Db;
  config?: Config;
  environment?: string;
  now?: () => Date;
  model?: TextModel | null;
  organization?: (projectId: string) => Promise<Pick<Organization, "id"> | null>;
  enabled?: (organization: Pick<Organization, "id"> | null) => Promise<boolean>;
  allowContent?: (projectId: string) => Promise<boolean>;
  readSession?: (request: SessionIssueRequest) => Promise<SessionIssueMarks>;
  /** The question engine the check asks through; null, none. Unset: the deployment's, when configured. */
  questions?: ClosedQuestionClient | null;
  dailyBudgetUsd?: number;
  /** Whether the reads run (`sessionIssueModel`). Unset: the switch, for the project's organization. */
  readsEnabled?: (organization: Pick<Organization, "id"> | null) => Promise<boolean>;
  /** The engine the reads ask through; null, none. Unset: the deployment's, when configured. */
  readQuestions?: ClosedQuestionClient | null;
  /** Whether the Project Agent investigates (`sessionIssueModel`). Unset: the switch. */
  agentEnabled?: (organization: Pick<Organization, "id">) => Promise<boolean>;
  /** The agents layer's investigation seam; null, none. Unset: {@link investigationSeams}. */
  agent?: InvestigationAgent | null;
  /** Only check the causes that wait (a finding the agent just recorded): no read, judge or investigation. */
  checksOnly?: boolean;
  /** The providers of the project's organization (ADR-0034). Unset: asked for the organization. */
  providers?: ProviderChoice;
}

/** The days of runs an Agent health issue's cause check reads. */
const SIGNAL_CHECK_DAYS = 7;

/** The days of runs the reads look at. */
const READ_WINDOW_DAYS = 7;

/** Findings checked at most in one run. */
const CHECKS_PER_RUN = 10;

/** `vendor`: the organization's decision vendor (ADR-0034); undefined, the deployment's. */
function questionClient(
  projectId: string,
  feature: string = CHECK_FEATURE,
  vendor?: DecisionVendorName | null,
): ClosedQuestionClient | null {
  const port = questionsPort(vendor);
  return port.configured() ? port.client({ feature, projectId }) : null;
}

/** Whether there is a question engine at all: without one, the reads have nothing to ask. */
function questionsConfigured(vendor?: DecisionVendorName | null): boolean {
  return questionsPort(vendor).configured();
}

function questionsPort(vendor: DecisionVendorName | null | undefined): ClosedQuestionsPort {
  return closedQuestionsPort(
    composition.closedQuestions,
    decisionClosedQuestions({ vendor }),
    vendor,
  );
}

async function organizationOf(projectId: string): Promise<Pick<Organization, "id"> | null> {
  const { getOrganizationByProjectId } = await import("@/lib/platform/organizations");
  return getOrganizationByProjectId(projectId);
}

export interface JudgeRunResult {
  status: "gate_off" | "no_model" | "done";
  judged: number;
  refused: number;
  skipped: number;
  failed: number;
  /** Causes checked on the traces in this run, and how many passed. */
  checked: number;
  supported: number;
  /** The reads of runs (`sessionIssueModel`), when they ran. */
  reads?: Pick<ReadResult, "status" | "runs" | "flagged" | "fresh" | "cached" | "stored">;
  /** The Project Agent's investigations (`sessionIssueModel`), when they ran in place of the judge. */
  investigations?: InvestigateResult;
  /** The proposals of the agent's sweeps asked over the runs, and this run's sweep (content allowed only). */
  found?: Pick<ProveResult, "status" | "stored" | "rejected" | "fresh">;
  sweep?: SweepResult;
}

/**
 * Judge the project's stored session issues: at most ten, in the stated order (`pickIssues`), each
 * with one model call reserved under the organization's daily budget. A refused call is not made
 * and nothing is stored for its issue, so a later run judges it. Behind `sessionIssueModel`.
 */
export async function judgeSessionIssuesJob(
  projectId: string,
  given: JudgeDeps = {},
): Promise<JudgeRunResult> {
  const result: JudgeRunResult = {
    status: "done",
    judged: 0,
    refused: 0,
    skipped: 0,
    failed: 0,
    checked: 0,
    supported: 0,
  };
  const db = given.db ?? getDb();
  const config = given.config ?? getConfig();
  const organization = await (given.organization ?? organizationOf)(projectId);
  const deps: JudgeDeps = {
    ...given,
    providers: given.providers ?? (await providersFor(organization?.id)),
  };
  if (deps.checksOnly) {
    // Queued by the agent's tools: the flag may have gone off since.
    const agentOn = deps.agentEnabled ?? ((org) => sessionIssueAgentEnabled(org, { config }));
    if (!organization || !(await agentOn(organization))) return { ...result, status: "gate_off" };
    const found = await proveStep(projectId, db, deps);
    if (found) result.found = found;
    await checkAfterAgent(projectId, result, db, deps);
    return result;
  }
  // First the reads, behind their own switch: they store rows the judge then reads.
  const reads = await readStep(projectId, organization, db, deps, config);
  if (reads) result.reads = reads;
  // The Project Agent investigates in place of the judge's one call, where it can run.
  const agent = await investigationAgent(organization, deps, config);
  if (agent && organization) {
    // The proposals of the last sweep first: one that passes is investigated in this run.
    const found = await proveStep(projectId, db, deps);
    if (found) result.found = found;
    const agentDeps = {
      db,
      now: (deps.now ?? (() => new Date()))(),
      dailyBudgetUsd: deps.dailyBudgetUsd ?? DAILY_ORG_BUDGET_USD,
    };
    result.investigations = await openInvestigations(projectId, organization, agent, agentDeps);
    // Then one sweep for what the rules miss, on projects that allow content only.
    const allowContent = await (deps.allowContent ?? ((id) => contentOptIn(id, db)))(projectId);
    if (allowContent && result.investigations.status === "done")
      result.sweep = await openSweep(projectId, organization, agent, agentDeps);
    await checkAfterAgent(projectId, result, db, deps);
    logger.info(
      { project_id: projectId, ...result.investigations, threads: undefined },
      "session issue investigations opened",
    );
    return result;
  }
  const enabled = deps.enabled ?? ((org) => sessionIssueJudgeEnabled(org, { config }));
  if (!(await enabled(organization))) return { ...result, status: "gate_off" };
  const model =
    deps.model !== undefined
      ? deps.model
      : judgeModel(config, deps.environment, deps.providers?.claude);
  if (!model) return { ...result, status: "no_model" };
  const picked = pickIssues(
    await listJudgeCandidates(projectId, db),
    await judgedHashes(projectId, db),
  );
  const allowContent = await (deps.allowContent ?? ((id) => contentOptIn(id, db)))(projectId);
  const corpus = picked.length ? await loadToolCorpus(projectId, db) : [];
  const now = (deps.now ?? (() => new Date()))();
  const dailyBudgetUsd = deps.dailyBudgetUsd ?? DAILY_ORG_BUDGET_USD;
  const readSession = deps.readSession ?? ((request) => loadSessionIssue(request, db));
  for (const candidate of picked) {
    const fields = {
      project_id: projectId,
      issue_kind: candidate.row.kind,
      subject_key: candidate.row.subjectKey,
    };
    const sessions = await sessionsOf(projectId, candidate, now, allowContent, readSession);
    if (!sessions.length) {
      // Nothing to show the model and nothing it could cite: a later run tries again.
      logger.info(fields, "session issue judge found no session to read");
      result.skipped += 1;
      continue;
    }
    const ids = new Set(candidate.row.toolIds);
    const prompt = judgePrompt({
      row: candidate.row,
      input: candidate.input,
      tools: corpus
        .filter((tool) => ids.has(tool.entryId))
        .map((tool) => ({ id: tool.entryId, name: tool.name, description: tool.searchable })),
      sessions,
    });
    // UTF-8 bytes bound input tokens. The allowance covers message framing and the schema.
    const inputBound = Buffer.byteLength(prompt.system + prompt.user, "utf8") + 2048;
    const priced = ratelBudgetCostFor(model.model, {
      input_tokens: inputBound,
      output_tokens: JUDGE_MAX_TOKENS,
    });
    const worstUsd = priced ?? JUDGE_CALL_CAP_USD;
    const reservation = await reserveJudgeCall(
      {
        projectId,
        issueKind: candidate.row.kind,
        subjectKey: candidate.row.subjectKey,
        model: model.model,
        worstUsd,
        dailyBudgetUsd,
        now,
      },
      db,
    );
    if (!reservation) {
      logger.info({ ...fields, worst_usd: worstUsd }, "session issue judge call refused by budget");
      result.refused += 1;
      continue;
    }
    try {
      const reply = await model.complete({
        ...prompt,
        schema: JUDGE_SCHEMA,
        effort: "low",
        maxTokens: JUDGE_MAX_TOKENS,
        maxRetries: 0,
      });
      const usd =
        ratelBudgetCostFor(model.model, {
          input_tokens: reply.usage.inputTokens,
          output_tokens: reply.usage.outputTokens,
        }) ?? worstUsd;
      await settleJudgeCall(reservation, { status: "spent", usd }, db);
      const answer = reply.stop === "end" ? checkAnswer(reply.text, sessions) : null;
      if (!answer) {
        logger.warn({ ...fields, stop: reply.stop }, "session issue judge answer unusable");
        result.failed += 1;
        continue;
      }
      if (answer.dropped)
        logger.info(
          { ...fields, dropped: answer.dropped },
          "session issue judge citations dropped",
        );
      await saveFinding(
        {
          projectId,
          issueKind: candidate.row.kind,
          subjectKey: candidate.row.subjectKey,
          factsHash: candidate.hash,
          answer,
          readSessionIds: sessions.map((session) => session.sessionId),
          model: model.model,
          spend: {
            usd,
            inputTokens: reply.usage.inputTokens,
            outputTokens: reply.usage.outputTokens,
          },
          now,
        },
        db,
      );
      result.judged += 1;
    } catch (err) {
      logger.error({ err, ...fields }, "session issue judge call failed");
      await settleJudgeCall(reservation, { status: "failed" }, db);
      result.failed += 1;
    }
  }
  await checkCauses(projectId, result, {
    db,
    now,
    allowContent,
    dailyBudgetUsd,
    client:
      deps.questions !== undefined
        ? deps.questions
        : questionClient(projectId, CHECK_FEATURE, deps.providers?.decisions),
  });
  logger.info({ project_id: projectId, ...result }, "session issues judged");
  return result;
}

/**
 * The agents layer's seam when the Project Agent investigates here: `sessionIssueModel` on for the
 * organization, the seam filled, and a model for the agent. Null otherwise: the judge runs.
 */
async function investigationAgent(
  organization: Pick<Organization, "id"> | null,
  deps: JudgeDeps,
  config: Config,
): Promise<InvestigationAgent | null> {
  if (!organization) return null;
  const enabled = deps.agentEnabled ?? ((org) => sessionIssueAgentEnabled(org, { config }));
  if (!(await enabled(organization))) return null;
  const agent = deps.agent !== undefined ? deps.agent : investigationSeams.agent;
  if (!agent) return null;
  return (await agent.available(organization)) ? agent : null;
}

/**
 * Ask the pending proposals of the agent's sweeps over the runs (`find.ts`), on projects that
 * allow content only. Best-effort: a failure is logged and the run goes on.
 */
async function proveStep(
  projectId: string,
  db: Db,
  deps: JudgeDeps,
): Promise<JudgeRunResult["found"] | null> {
  const allowContent = await (deps.allowContent ?? ((id) => contentOptIn(id, db)))(projectId);
  if (!allowContent) return null;
  try {
    const proved = await proveProposals(projectId, {
      db,
      client:
        deps.readQuestions !== undefined
          ? deps.readQuestions
          : questionClient(projectId, READ_FEATURE, deps.providers?.decisions),
      now: (deps.now ?? (() => new Date()))(),
      dailyBudgetUsd: deps.dailyBudgetUsd ?? DAILY_ORG_BUDGET_USD,
    });
    const { status, stored, rejected, fresh } = proved;
    return { status, stored, rejected, fresh };
  } catch (err) {
    logger.error({ err, project_id: projectId }, "session issue proposals not proved");
    return null;
  }
}

/** The causes that wait for their check: the session issues', then the Agent health issues'. */
async function checkAfterAgent(
  projectId: string,
  result: JudgeRunResult,
  db: Db,
  deps: JudgeDeps,
): Promise<void> {
  const checkDeps = {
    db,
    now: (deps.now ?? (() => new Date()))(),
    allowContent: await (deps.allowContent ?? ((id) => contentOptIn(id, db)))(projectId),
    dailyBudgetUsd: deps.dailyBudgetUsd ?? DAILY_ORG_BUDGET_USD,
    client:
      deps.questions !== undefined
        ? deps.questions
        : questionClient(projectId, CHECK_FEATURE, deps.providers?.decisions),
  };
  await checkCauses(projectId, result, checkDeps);
  await checkSignalCauses(projectId, result, checkDeps);
}

/** The agent's causes for Agent health issues: asked on the sessions each signal names, and on others. */
async function checkSignalCauses(
  projectId: string,
  result: JudgeRunResult,
  deps: Parameters<typeof checkCauses>[2],
): Promise<void> {
  if (!deps.client) return;
  for (const pending of await pendingSignalChecks(projectId, deps.db, CHECKS_PER_RUN)) {
    if (!pending.checkQuestion) continue;
    try {
      const checked = await checkFinding(
        projectId,
        { id: pending.id, checkQuestion: pending.checkQuestion },
        {
          kind: HEALTH_FINDING_KIND,
          subjectKey: pending.subjectKey,
          toolIds: signalToolIds(pending.signal),
          windowDays: SIGNAL_CHECK_DAYS,
          readSessionIds: pending.readSessionIds,
          issueSessionIds: await signalSessionIds(projectId, pending.signal, deps.db),
        },
        deps,
      );
      if (checked.status === "too_few") continue;
      if (checked.status !== "checked") break;
      result.checked += 1;
      if (checked.tier === "supported") result.supported += 1;
    } catch (err) {
      logger.error(
        { err, project_id: projectId, issue_kind: HEALTH_FINDING_KIND },
        "session issue check failed",
      );
    }
  }
}

/**
 * The reads of runs (`reads.ts`): only with `sessionIssueModel` on and on a project that allows
 * content; else nothing is read, asked or stored. Best-effort: a failure is logged and the judge
 * goes on.
 */
async function readStep(
  projectId: string,
  organization: Pick<Organization, "id"> | null,
  db: Db,
  deps: JudgeDeps,
  config: Config,
): Promise<JudgeRunResult["reads"] | null> {
  const enabled = deps.readsEnabled ?? ((org) => sessionIssueReadsEnabled(org, { config }));
  if (!(await enabled(organization))) return null;
  const allowContent = await (deps.allowContent ?? ((id) => contentOptIn(id, db)))(projectId);
  if (!allowContent) return null;
  try {
    const read = await readRuns(projectId, {
      db,
      client:
        deps.readQuestions !== undefined
          ? deps.readQuestions
          : questionClient(projectId, READ_FEATURE, deps.providers?.decisions),
      now: (deps.now ?? (() => new Date()))(),
      windowDays: READ_WINDOW_DAYS,
      dailyBudgetUsd: deps.dailyBudgetUsd ?? DAILY_ORG_BUDGET_USD,
    });
    const { status, runs, flagged, fresh, cached, stored } = read;
    logger.info(
      { project_id: projectId, status, runs, flagged, fresh, cached, stored },
      "session runs read",
    );
    return { status, runs, flagged, fresh, cached, stored };
  } catch (err) {
    logger.error({ err, project_id: projectId }, "session runs read failed");
    return null;
  }
}

/**
 * Check the causes that wait for it (`check.ts`), this run's and those a budget or a missing engine
 * left over. Best-effort: a failed check leaves its finding a Hypothesis and is tried again.
 */
async function checkCauses(
  projectId: string,
  result: JudgeRunResult,
  deps: {
    db: Db;
    now: Date;
    allowContent: boolean;
    dailyBudgetUsd: number;
    client: ClosedQuestionClient | null;
  },
): Promise<void> {
  if (!deps.client) return;
  for (const pending of await pendingChecks(projectId, deps.db, CHECKS_PER_RUN)) {
    if (!pending.checkQuestion) continue;
    try {
      // An issue the agent found has no tool: the sessions its question was true of have it.
      const issue =
        pending.kind === AGENT_FOUND_KIND
          ? {
              ...pending,
              toolIds: [],
              issueSessionIds:
                (await foundIssueSessions(projectId, pending.subjectKey, deps.db)) ?? [],
            }
          : pending;
      const checked = await checkFinding(
        projectId,
        { id: pending.id, checkQuestion: pending.checkQuestion },
        issue,
        deps,
      );
      if (checked.status === "refused") {
        logger.info(
          { project_id: projectId, issue_kind: pending.kind },
          "session issue check refused by budget",
        );
        break;
      }
      if (checked.status === "too_few") continue;
      if (checked.status !== "checked") break;
      result.checked += 1;
      if (checked.tier === "supported") result.supported += 1;
    } catch (err) {
      logger.error(
        { err, project_id: projectId, issue_kind: pending.kind, subject_key: pending.subjectKey },
        "session issue check failed",
      );
    }
  }
}

/**
 * Queue a run that only checks the causes waiting for it, after the agent recorded a finding: not
 * while a run is already waiting (it checks them too) or running.
 */
export async function enqueueCauseCheck(projectId: string, db: Db = getDb()): Promise<boolean> {
  return queueJudgeJob(projectId, ["queued"], { checksOnly: true }, db);
}

/**
 * Queue a judge job unless one of the project's is in one of `blocking`. The look and the insert
 * hold one lock a project, so two callers at once queue one job. `jobs` has no unique index for
 * this kind, and its indexes follow upstream's.
 */
async function queueJudgeJob(
  projectId: string,
  blocking: readonly string[],
  payload: Record<string, unknown>,
  db: Db,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${JUDGE_JOB}:${projectId}`}))`);
    const [pending] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(
        and(
          eq(jobs.projectId, projectId),
          eq(jobs.kind, JUDGE_JOB),
          inArray(jobs.status, [...blocking]),
        ),
      )
      .limit(1);
    if (pending) return false;
    await tx.insert(jobs).values({ projectId, kind: JUDGE_JOB, payload });
    return true;
  });
}

/** Owned (ADR-0004): the reads are injectable, so the queueing is testable. */
export interface EnqueueJudgeDeps {
  db?: Db;
  config?: Config;
  environment?: string;
  enabled?: (organization: Pick<Organization, "id"> | null) => Promise<boolean>;
  modelAvailable?: () => boolean;
  /** Whether the reads are on (`sessionIssueModel`), and whether a question engine is configured. */
  readsEnabled?: (organization: Pick<Organization, "id"> | null) => Promise<boolean>;
  questionsAvailable?: () => boolean;
  /** Whether the Project Agent investigates (`sessionIssueModel` and a model for the agent). */
  agentAvailable?: (organization: Pick<Organization, "id"> | null) => Promise<boolean>;
}

/**
 * Queue one judge run after a signal run stored the issues: only with `sessionIssueModel` on and a
 * model configured, and not while one is already waiting or running for the project.
 */
export async function enqueueIssueJudge(
  projectId: string,
  organization: Pick<Organization, "id"> | null,
  deps: EnqueueJudgeDeps = {},
): Promise<boolean> {
  const config = deps.config ?? getConfig();
  const providers = await providersFor(organization?.id);
  const enabled = deps.enabled ?? ((org) => sessionIssueJudgeEnabled(org, { config }));
  const available =
    deps.modelAvailable ?? (() => judgeModel(config, deps.environment, providers.claude) !== null);
  const investigating = await (
    deps.agentAvailable ??
    (async (org) => (await investigationAgent(org, { config }, config).catch(() => null)) !== null)
  )(organization);
  const judging = investigating || ((await enabled(organization)) && available());
  // The reads run in the same job: queued for them alone when the judge is off.
  const readsEnabled = deps.readsEnabled ?? ((org) => sessionIssueReadsEnabled(org, { config }));
  const reading =
    !judging &&
    (await readsEnabled(organization)) &&
    (deps.questionsAvailable ?? (() => questionsConfigured(providers.decisions)))();
  if (!judging && !reading) return false;
  return queueJudgeJob(projectId, ["queued", "running"], {}, deps.db ?? getDb());
}
