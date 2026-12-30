import { and, eq, sql } from "drizzle-orm";
import { type Config, getConfig } from "@/config";
import { jobs } from "@/lib/jobs/schema";
import { getDb } from "@/lib/platform/db/client";
import { providersForProject } from "@/lib/platform/provider-routing";
import { changeOf, emptyChange, hasEffect } from "@/lib/views/eval-gate/change";
import type { EvalDb } from "@/lib/views/eval-gate/runs";
import type { FixChange } from "@/lib/views/eval-gate/types";
import { draftModelAvailable } from "@/lib/views/fix-drafts/model";
import { latestFixDraft } from "@/lib/views/fix-drafts/store";
import type { Fix } from "@/lib/views/fixes/types";

export const DRAFTING_MESSAGE =
  "The fix draft is being prepared. Try the simulation again when the draft is ready.";
export const NO_DRAFT_MODEL_MESSAGE =
  "No model is configured (MODEL_PROVIDER, or ANTHROPIC_API_KEY), so this fix's text can't be drafted.";
export const DRAFT_FIX_ACTOR = "system:fix-drafts";

/** A `draft_fix` job's payload: the fix, and the actor who asked for it (a user id or {@link DRAFT_FIX_ACTOR}). */
export interface DraftFixJobPayload {
  fixId: string;
  requestedBy: string;
}

/** Owned (ADR-0004): `config` says which model drafts, where upstream takes flag deps. */
export interface ResolveDraftDeps {
  db?: EvalDb;
  actor?: string;
  config?: Config;
  environment?: string;
}

/** Resolve a server-side change. The client-safe changeOf function performs no database reads. */
export async function resolveFixChange(
  projectId: string,
  fix: Fix,
  deps: ResolveDraftDeps = {},
): Promise<{ status: "ready" | "drafting" | "unsupported"; change: FixChange }> {
  const db = deps.db ?? getDb();
  const config = deps.config ?? getConfig();
  const fallback = changeOf(fix);
  const draft = await latestFixDraft(projectId, fix.id, db);
  // A tool to build: its drafted definition is the whole change. The first ask queues the draft.
  if (fix.source === "ability") {
    if (draft?.status === "ready" && draft.change.replay?.tools.some((tool) => tool.added))
      return { status: "ready", change: draft.change };
    // Another tool already does it: there is nothing to build, until the fix is listed again.
    if (draft?.status === "ready" && draft.change.unsupportedReason && !fix.recheck)
      return { status: "unsupported", change: draft.change };
    if (!draftModelAvailable(config, deps.environment))
      return {
        status: "unsupported",
        change: { ...emptyChange(), unsupportedReason: NO_DRAFT_MODEL_MESSAGE },
      };
    await enqueueDraftFix(projectId, fix.id, deps.actor ?? DRAFT_FIX_ACTOR, db);
    return {
      status: "drafting",
      change: { ...emptyChange(), unsupportedReason: DRAFTING_MESSAGE },
    };
  }
  if (draft?.status === "ready" && hasEffect(draft.change))
    return { status: "ready", change: changeOf(fix, draft.change) };
  if (hasEffect(fallback)) return { status: "ready", change: fallback };
  if (fix.kind !== "rewrite" && fix.kind !== "tell-apart")
    return { status: "unsupported", change: fallback };
  // Owned (ADR-0004): with no model there is nothing to draft, so nothing is queued.
  const { claude } = await providersForProject(projectId, { db });
  if (!draftModelAvailable(config, deps.environment, claude))
    return {
      status: "unsupported",
      change: { ...emptyChange(), unsupportedReason: NO_DRAFT_MODEL_MESSAGE },
    };
  await enqueueDraftFix(projectId, fix.id, deps.actor ?? DRAFT_FIX_ACTOR, db);
  return { status: "drafting", change: { ...emptyChange(), unsupportedReason: DRAFTING_MESSAGE } };
}

/** Coalesce requests for the same fix while its job waits or runs. */
export async function enqueueDraftFix(
  projectId: string,
  fixId: string,
  requestedBy = DRAFT_FIX_ACTOR,
  db: EvalDb = getDb(),
): Promise<void> {
  const pending = and(
    eq(jobs.projectId, projectId),
    eq(jobs.kind, "draft_fix"),
    sql`${jobs.payload}->>'fixId' = ${fixId}`,
    sql`${jobs.status} in ('queued', 'running')`,
  );
  const [existing] = await db.select({ id: jobs.id }).from(jobs).where(pending).limit(1);
  if (existing) return;
  await db
    .insert(jobs)
    .values({
      projectId,
      kind: "draft_fix",
      payload: { fixId, requestedBy } satisfies DraftFixJobPayload,
    })
    .onConflictDoNothing();
}
