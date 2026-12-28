import { eq } from "drizzle-orm";
import type { Config } from "@/config";
import { ratelBudgetCostFor } from "@/lib/ingest/pricing";
import { loadToolCorpus } from "@/lib/ingest/runtime-catalog/inventory";
import type { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { emptyChange } from "@/lib/views/eval-gate/change";
import { DAILY_ORG_BUDGET_USD, mockModelsEnabled } from "@/lib/views/eval-gate/models";
import {
  ABILITY_DRAFT_SCHEMA,
  abilityDraftPrompt,
  existingToolOf,
  parseAbilityDraft,
  standInAbilityModel,
} from "@/lib/views/fix-drafts/ability-draft";
import {
  DEFAULT_DRAFT_MODEL,
  DRAFT_BUDGET_USD,
  DRAFT_MAX_TOKENS,
  type DraftModel,
  draftModelFromEnv,
  recordNoDraftKey,
} from "@/lib/views/fix-drafts/model";
import { fixDrafts } from "@/lib/views/fix-drafts/schema";
import {
  draftedAbilityTools,
  latestFixDraft,
  reserveFixDraft,
  toolListKey,
} from "@/lib/views/fix-drafts/store";
import { abilityOfFixTitle } from "@/lib/views/fixes/ability-fixes";
import type { Fix } from "@/lib/views/fixes/types";

const logger = getLogger("fix-drafts/ability-job");
/** Tools of the agent the prompt lists, for the style and so the draft repeats none. */
const PROMPT_TOOLS = 40;

export interface AbilityDraftDeps {
  db: ReturnType<typeof getDb>;
  config: Config;
  environment?: string;
  now?: () => Date;
  model?: DraftModel;
  dailyBudgetUsd?: number;
}

/**
 * Draft the tool of a "Build a tool to …" fix: one model call, inside the draft cap and the
 * organization's daily budget, as a rewrite's draft is. The prompt holds the ability's name and
 * the agent's tool names and descriptions: no message of a person.
 */
export async function draftAbilityFix(
  projectId: string,
  fix: Pick<Fix, "id" | "title" | "recheck">,
  actor: string,
  deps: AbilityDraftDeps,
) {
  const { db, config } = deps;
  const ability = abilityOfFixTitle(fix.title);
  if (!ability) return { status: "not_needed" };
  const existing = await latestFixDraft(projectId, fix.id, db);
  // A draft that found another tool is made again once the fix is listed again (`Fix.recheck`).
  const replaces =
    existing?.status === "ready" && existing.change.unsupportedReason !== null && fix.recheck
      ? existing.id
      : undefined;
  if (existing?.status === "ready" && !replaces) return { status: "ready", id: existing.id };
  const model =
    deps.model ??
    (mockModelsEnabled(config, deps.environment)
      ? standInAbilityModel(ability, DEFAULT_DRAFT_MODEL)
      : draftModelFromEnv(config, deps.environment));
  if (!model) {
    recordNoDraftKey(config);
    return { status: "no_model" };
  }
  const corpus = await loadToolCorpus(projectId, db);
  // The tools drafted for other requests count as listed: two names for one need get one tool.
  const drafted = [...(await draftedAbilityTools(projectId, db))]
    .filter(([fixId]) => fixId !== fix.id)
    .map(([, { name, description }]) => ({ name, description }));
  const listed = [
    ...drafted,
    ...corpus.slice(0, PROMPT_TOOLS).map((tool) => ({
      name: tool.name,
      description: (tool.description ?? tool.searchable).slice(0, 300),
    })),
  ];
  const prompt = abilityDraftPrompt(ability, listed);
  // UTF-8 bytes bound input tokens. The allowance covers message framing and the schema.
  const inputBound = Buffer.byteLength(prompt.system + prompt.user, "utf8") + 2048;
  const worstCost = ratelBudgetCostFor(model.model, {
    input_tokens: inputBound,
    output_tokens: DRAFT_MAX_TOKENS,
  });
  const priced =
    /^claude-sonnet-/.test(model.model) && worstCost !== null && worstCost <= DRAFT_BUDGET_USD;
  const { row, created } = await reserveFixDraft(
    {
      projectId,
      fixId: fix.id,
      model: model.model,
      capUsd: priced ? DRAFT_BUDGET_USD : 0,
      dailyBudgetUsd: deps.dailyBudgetUsd ?? DAILY_ORG_BUDGET_USD,
      now: (deps.now ?? (() => new Date()))(),
      actor,
      ...(replaces ? { replaces } : {}),
    },
    db,
  );
  if (row.status !== "drafting") return { status: row.status, id: row.id };
  // A concurrent handler must not use another handler's reservation.
  if (!created) return { status: "drafting", id: row.id };
  let spend:
    | { usd: number; calls: number; models: string[]; inputTokens: number; outputTokens: number }
    | undefined;
  try {
    const reply = await model.complete({
      ...prompt,
      maxTokens: DRAFT_MAX_TOKENS,
      schema: ABILITY_DRAFT_SCHEMA,
    });
    spend = {
      usd:
        ratelBudgetCostFor(model.model, {
          input_tokens: reply.usage.inputTokens,
          output_tokens: reply.usage.outputTokens,
        }) ?? DRAFT_BUDGET_USD,
      calls: 1,
      models: [model.model],
      inputTokens: reply.usage.inputTokens,
      outputTokens: reply.usage.outputTokens,
    };
    const existing = existingToolOf(reply.text, new Set(listed.map((tool) => tool.name)));
    if (existing) {
      const change = {
        ...emptyChange(),
        unsupportedReason: drafted.some((tool) => tool.name === existing)
          ? `${existing}, drafted for another request, already does this.`
          : `The agent already has ${existing}, which may do this.`,
        toolsKey: toolListKey(corpus),
      };
      await db
        .update(fixDrafts)
        .set({ change, spend, status: "ready" })
        .where(eq(fixDrafts.id, row.id));
      return { status: "ready", id: row.id };
    }
    const tool = parseAbilityDraft(reply.text, new Set(corpus.map((entry) => entry.name)));
    if (!tool) {
      logger.warn({ project_id: projectId, fix_id: fix.id }, "ability draft had no usable tool");
      await db.update(fixDrafts).set({ status: "failed", spend }).where(eq(fixDrafts.id, row.id));
      return { status: "failed", id: row.id, reason: "no_usable_draft" };
    }
    const change = {
      ...emptyChange(),
      replay: { tools: [tool], failClearly: [], prerequisite: null, skill: null },
    };
    await db
      .update(fixDrafts)
      .set({ change, spend, status: "ready" })
      .where(eq(fixDrafts.id, row.id));
    logger.info(
      { project_id: projectId, fix_id: fix.id, model: model.model, cost_usd: spend.usd },
      "ability_draft_finished",
    );
    return { status: "ready", id: row.id };
  } catch (err) {
    logger.error({ err, project_id: projectId, fix_id: fix.id }, "ability draft failed");
    // Retain the reservation when the provider may have charged a failed call.
    await db
      .update(fixDrafts)
      .set({ status: "failed", ...(spend ? { spend } : {}) })
      .where(eq(fixDrafts.id, row.id));
    throw err;
  }
}
