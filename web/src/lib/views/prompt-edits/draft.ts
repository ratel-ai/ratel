import { and, eq, ne } from "drizzle-orm";
import { createPromptCandidate, promptTimelines } from "@/lib/catalog/agent-config/queries";
import { prompts } from "@/lib/catalog/agent-config/schema";
import { ratelBudgetCostFor } from "@/lib/ingest/pricing";
import type { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { codeAgents } from "@/lib/views/repositories/code-agents/schema";
import {
  type ActivePrompt,
  type ActivePromptCatalog,
  activePromptsOf,
  type CatalogPromptTimeline,
} from "./domain/active";
import { applyEdits, type PromptEdit } from "./domain/edit";
import { type FailureGroup, groupFailures, promptKey } from "./domain/group";
import { PROMPT_EDIT_BUDGET_USD, PROMPT_EDIT_MAX_TOKENS, recordNoPromptModel } from "./model";
import type { FailedRunsReader, PromptDraftModel } from "./ports";
import { openProposal, replaceable, reserveProposal, updateProposal } from "./store";

/**
 * Propose prompt edits from failed runs (RTL-2303), the job `propose_prompt_edits`. It reads the
 * project's failed runs of the window, finds the prompt each one ran with (`domain/active.ts`),
 * groups them by that exact version and by failure pattern (`domain/group.ts`), and drafts one
 * minimal edit per group through the model kit, biggest groups first:
 *
 * - Only a group of at least `MIN_RUNS` runs, on the version that is live now: runs on an older
 *   version say nothing about the live text (counted `stale`).
 * - One open proposal per prompt and pattern. A proposal that failed or was refused by the budget
 *   is drafted again only on `redraft`; one that waits for a person is kept.
 * - The draft is a candidate: a Catalog prompt gets an unpublished `prompt_versions` row, a code
 *   prompt keeps the text on the proposal. The live prompt never changes here.
 * - No configured model: nothing is drafted, so no fix and no card.
 */

export type ProposeDeps = {
  db: Db;
  runs: FailedRunsReader;
  /** Null when the deployment has no model for `prompt_edit_draft`. */
  model: PromptDraftModel | null;
  now(): Date;
  dailyBudgetUsd: number;
  /** Who asked: `ratel` for the job, a person or `project:<id>` through MCP. */
  actor: string;
  /** Draft again the proposals that failed or were refused by the budget. */
  redraft?: boolean;
  /** Only this Catalog prompt. */
  promptId?: string;
};

export type ProposeReport = {
  status: "done" | "no_model";
  groups: number;
  drafted: number;
  failed: number;
  budgetRefused: number;
  /** Groups on a version that is no longer live. */
  stale: number;
};

type Db = ReturnType<typeof getDb>;

export const MIN_RUNS = 3;
export const WINDOW_DAYS = 7;
const MAX_RUNS_READ = 1_000;
/** The most drafts one run makes: the biggest groups first. */
const MAX_DRAFTS = 3;
const MAX_ERRORS_SHOWN = 10;
const MAX_ERROR_CHARS = 300;

const logger = getLogger("prompt-edits/draft");

export async function proposePromptEdits(
  projectId: string,
  deps: ProposeDeps,
): Promise<ProposeReport> {
  const report: ProposeReport = {
    status: "done",
    groups: 0,
    drafted: 0,
    failed: 0,
    budgetRefused: 0,
    stale: 0,
  };
  if (!deps.model) {
    recordNoPromptModel();
    return { ...report, status: "no_model" };
  }
  const now = deps.now();
  const catalog = await loadCatalog(projectId, deps.db, deps.promptId);
  if (catalog.prompts.length === 0 && catalog.code.length === 0) return report;
  const runs = await deps.runs.failedRuns(
    projectId,
    new Date(now.getTime() - WINDOW_DAYS * 86_400_000),
    MAX_RUNS_READ,
  );
  const groups = groupFailures(runs, (run) => activePromptsOf(run, catalog), { minRuns: MIN_RUNS });
  report.groups = groups.length;
  let drafts = 0;
  for (const group of groups) {
    if (drafts >= MAX_DRAFTS) break;
    if (!isLive(group.prompt, catalog)) {
      report.stale += 1;
      continue;
    }
    const outcome = await draftGroup(projectId, group, deps, now);
    if (outcome === "skipped") continue;
    drafts += 1;
    if (outcome === "ready") report.drafted += 1;
    else if (outcome === "failed") report.failed += 1;
    else if (outcome === "budget_refused") report.budgetRefused += 1;
  }
  return report;
}

/** One group's draft: reserve, ask the model, apply the edits, keep the candidate. */
async function draftGroup(
  projectId: string,
  group: FailureGroup,
  deps: ProposeDeps,
  now: Date,
): Promise<"ready" | "failed" | "budget_refused" | "skipped"> {
  const model = deps.model!;
  const targetKey = promptKey(group.prompt);
  const open = await openProposal(projectId, targetKey, group.pattern, deps.db);
  if (open && !(deps.redraft && replaceable(open, now))) return "skipped";
  const prompt = draftPrompt(group);
  const worst = ratelBudgetCostFor(model.model, {
    input_tokens: Buffer.byteLength(prompt.system + prompt.user, "utf8") + 1024,
    output_tokens: PROMPT_EDIT_MAX_TOKENS,
  });
  const capUsd = worst !== null && worst <= PROMPT_EDIT_BUDGET_USD ? PROMPT_EDIT_BUDGET_USD : 0;
  const reservation = await reserveProposal(
    {
      row: {
        projectId,
        target: group.prompt.kind,
        targetKey,
        promptId: group.prompt.kind === "catalog" ? group.prompt.promptId : null,
        codeAgentId: group.prompt.kind === "code" ? group.prompt.codeAgentId : null,
        promptName: group.prompt.name,
        baseVersion: String(group.prompt.version),
        baseText: group.prompt.text,
        pattern: group.pattern,
        evidence: {
          traceIds: group.traceIds,
          errors: group.errors.slice(0, MAX_ERRORS_SHOWN).map((error) => clip(error)),
          failedRuns: group.count,
          windowDays: WINDOW_DAYS,
        },
        versionSource: group.source,
        model: model.model,
        createdBy: deps.actor,
      },
      capUsd,
      dailyBudgetUsd: deps.dailyBudgetUsd,
      now,
      supersede: open?.id ?? null,
    },
    deps.db,
  );
  if (reservation.status === "taken") return "skipped";
  if (reservation.status === "budget_refused") return "budget_refused";
  const row = reservation.row;

  let spend = capUsd;
  try {
    const reply = await model.complete({ ...prompt, maxTokens: PROMPT_EDIT_MAX_TOKENS });
    spend =
      ratelBudgetCostFor(model.model, {
        input_tokens: reply.usage.inputTokens,
        output_tokens: reply.usage.outputTokens,
      }) ?? capUsd;
    const parsed = parseReply(reply.text);
    const applied = parsed
      ? applyEdits(group.prompt.text, parsed.edits)
      : { ok: false as const, reason: "The draft was not valid JSON." };
    if (!applied.ok) {
      await updateProposal(
        row.id,
        {
          status: "failed",
          summary: `The draft could not be applied: ${applied.reason}`,
          spendUsd: spend,
        },
        deps.db,
      );
      return "failed";
    }
    let candidateId: string | null = null;
    if (group.prompt.kind === "catalog") {
      const candidate = await createPromptCandidate(
        projectId,
        group.prompt.promptId,
        { baseVersion: group.prompt.version, text: applied.text, createdBy: deps.actor },
        deps.db,
      );
      if (!candidate.ok) throw new Error(`candidate refused: ${candidate.reason}`);
      candidateId = candidate.row.id;
    }
    await updateProposal(
      row.id,
      {
        status: "ready",
        candidateText: applied.text,
        candidateId,
        summary: clip(parsed?.rationale ?? "", 600),
        spendUsd: spend,
      },
      deps.db,
      ["drafting"],
    );
    return "ready";
  } catch (err) {
    logger.warn({ err, project_id: projectId, proposal_id: row.id }, "prompt edit draft failed");
    await updateProposal(
      row.id,
      { status: "failed", summary: "Drafting the change failed.", spendUsd: spend },
      deps.db,
    );
    return "failed";
  }
}

/** The project's live Catalog prompts with their versions, and its code agents' prompts. */
async function loadCatalog(
  projectId: string,
  db: Db,
  promptId: string | undefined,
): Promise<ActivePromptCatalog> {
  const rows = await db
    .select({ id: prompts.id, name: prompts.name })
    .from(prompts)
    .where(
      and(
        eq(prompts.projectId, projectId),
        ne(prompts.status, "archived"),
        promptId ? eq(prompts.id, promptId) : undefined,
      ),
    );
  const timelines = await promptTimelines(
    projectId,
    rows.map((row) => row.id),
    db,
  );
  const catalogPrompts: CatalogPromptTimeline[] = rows.map((row) => ({
    id: row.id,
    name: row.name,
    timeline: timelines
      .filter((entry) => entry.promptId === row.id)
      .map((entry) => ({
        version: entry.version!,
        status: entry.status ?? "draft",
        text: entry.text,
        createdAt: entry.createdAt,
      })),
  }));
  const agents = promptId
    ? []
    : await db
        .select({
          id: codeAgents.id,
          agentKey: codeAgents.agentKey,
          prompts: codeAgents.prompts,
          sha: codeAgents.detectedAtSha,
        })
        .from(codeAgents)
        .where(and(eq(codeAgents.projectId, projectId), ne(codeAgents.status, "missing")));
  return {
    prompts: catalogPrompts,
    code: agents
      .filter((agent) => agent.agentKey !== "")
      .map((agent) => ({
        codeAgentId: agent.id,
        agentKey: agent.agentKey,
        prompts: agent.prompts,
        version: agent.sha,
      })),
  };
}

/** A Catalog group is drafted only on the version that is live now; a code group on its commit. */
function isLive(prompt: ActivePrompt, catalog: ActivePromptCatalog): boolean {
  if (prompt.kind === "code") return true;
  const timeline = catalog.prompts.find((entry) => entry.id === prompt.promptId)?.timeline;
  const last = timeline?.at(-1);
  return last?.version === prompt.version && last.status === "published";
}

/** The model's request for one group: the exact prompt version and the runs' errors. */
export function draftPrompt(group: FailureGroup): { system: string; user: string } {
  const system = [
    "You improve an AI agent's prompt from runs that failed while it used that prompt.",
    "Propose the smallest change that would stop this failure: one to three edits.",
    "Each edit names text that occurs exactly once in the prompt (find) and the text to put in its place (replace).",
    "Keep every {{variable}} as it is. Do not rewrite the prompt. Do not change what works.",
    "Answer only with the JSON object of the schema.",
  ].join("\n");
  const errors = group.errors
    .slice(0, MAX_ERRORS_SHOWN)
    .map((error) => `- ${clip(error)}`)
    .join("\n");
  const user = [
    `Prompt "${group.prompt.name}", version ${group.prompt.version}:`,
    "<prompt>",
    group.prompt.text,
    "</prompt>",
    "",
    `${group.count} runs that used this version failed in the same way (${group.pattern}).`,
    "Their errors:",
    errors || "- (no error text)",
  ].join("\n");
  return { system, user };
}

/** The model's answer: its rationale and its edits, or null when it is not the schema's JSON. */
export function parseReply(text: string): { rationale: string; edits: PromptEdit[] } | null {
  try {
    const value = JSON.parse(text) as { rationale?: unknown; edits?: unknown };
    if (!Array.isArray(value.edits)) return null;
    const edits = value.edits.flatMap((edit): PromptEdit[] =>
      edit &&
      typeof edit === "object" &&
      typeof (edit as PromptEdit).find === "string" &&
      typeof (edit as PromptEdit).replace === "string"
        ? [{ find: (edit as PromptEdit).find, replace: (edit as PromptEdit).replace }]
        : [],
    );
    return { rationale: typeof value.rationale === "string" ? value.rationale : "", edits };
  } catch {
    return null;
  }
}

function clip(text: string, max = MAX_ERROR_CHARS): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
