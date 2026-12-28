import { createHash } from "node:crypto";
import { and, desc, eq, like, sql } from "drizzle-orm";
import { loadToolCorpus } from "@/lib/ingest/runtime-catalog/inventory";
import { STALE_JOB_MS } from "@/lib/jobs/queries";
import { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";
import { parseChange } from "@/lib/views/eval-gate/change";
import type { EvalDb } from "@/lib/views/eval-gate/runs";
import { lockOrganizationSpend, organizationModelSpendSince } from "@/lib/views/eval-gate/store";
import type { CraftedToolDef } from "@/lib/views/eval-gate/types";
import { fixDrafts } from "@/lib/views/fix-drafts/schema";

/** Read the newest draft in this project. */
export async function latestFixDraft(projectId: string, fixId: string, db: EvalDb = getDb()) {
  const [row] = await db
    .select()
    .from(fixDrafts)
    .where(and(eq(fixDrafts.projectId, projectId), eq(fixDrafts.fixId, fixId)))
    .orderBy(desc(fixDrafts.createdAt), desc(fixDrafts.id))
    .limit(1);
  return row ? { ...row, change: parseChange(row.change) } : null;
}

/** The newest ready draft of each of the project's missing abilities. */
async function abilityDrafts(projectId: string, db: Pick<EvalDb, "select">) {
  const rows = await db
    .select({ fixId: fixDrafts.fixId, change: fixDrafts.change, createdAt: fixDrafts.createdAt })
    .from(fixDrafts)
    .where(
      and(
        eq(fixDrafts.projectId, projectId),
        eq(fixDrafts.status, "ready"),
        like(fixDrafts.fixId, "ability:%"),
      ),
    )
    .orderBy(fixDrafts.fixId, desc(fixDrafts.createdAt));
  return rows
    .filter((row, at) => row.fixId !== rows[at - 1]?.fixId)
    .map((row) => ({
      fixId: row.fixId,
      createdAt: row.createdAt,
      change: parseChange(row.change),
      toolsKey: (row.change as { toolsKey?: unknown } | null)?.toolsKey,
    }));
}

/** The tool drafted for each of the project's missing abilities, by fix id. */
export async function draftedAbilityTools(
  projectId: string,
  db: Pick<EvalDb, "select"> = getDb(),
): Promise<Map<string, CraftedToolDef>> {
  return new Map(
    (await abilityDrafts(projectId, db)).flatMap(
      ({ fixId, change }): [string, CraftedToolDef][] => {
        const tool = change.replay?.tools.find((item) => item.added);
        return tool ? [[fixId, tool]] : [];
      },
    ),
  );
}

/** One word for the agent's tool list: another word says a tool came, went or was reworded. */
export const toolListKey = (tools: readonly { name: string; description?: string | null }[]) =>
  createHash("sha256")
    .update(JSON.stringify(tools.map((tool) => [tool.name, tool.description ?? ""]).sort()))
    .digest("hex")
    .slice(0, 16);

/**
 * The abilities a draft found another tool for, with when it did, by fix id. A
 * draft made over another tool list says nothing any more, and is left out.
 */
export async function coveredAbilities(
  projectId: string,
  db: Pick<EvalDb, "select"> = getDb(),
): Promise<Map<string, Date>> {
  const covered = (await abilityDrafts(projectId, db)).filter(
    ({ change }) => change.unsupportedReason !== null,
  );
  if (covered.length === 0) return new Map();
  const key = toolListKey(await loadToolCorpus(projectId, db));
  return new Map(
    covered.flatMap(({ fixId, toolsKey, createdAt }): [string, Date][] =>
      toolsKey === key ? [[fixId, createdAt]] : [],
    ),
  );
}

/**
 * Reserve the full draft cap under the organization lock. Other drafts see this reservation.
 * Owned (ADR-0004): the lock is `lockOrganizationSpend`, as the core has no organizations table.
 */
export async function reserveFixDraft(
  input: {
    projectId: string;
    fixId: string;
    model: string;
    capUsd: number;
    dailyBudgetUsd: number;
    now: Date;
    actor: string;
    /** The ready draft this one is made to replace; any other ready draft is kept. */
    replaces?: string;
  },
  db: ReturnType<typeof getDb>,
) {
  return db.transaction(async (tx) => {
    if (!(await lockOrganizationSpend(input.projectId, tx)))
      throw new Error("The draft project does not exist.");
    const latest = await latestFixDraft(input.projectId, input.fixId, tx);
    if (latest?.status === "ready" && latest.id !== input.replaces)
      return { row: latest, created: false };
    if (latest?.status === "drafting") {
      if (latest.createdAt.getTime() > input.now.getTime() - STALE_JOB_MS)
        return { row: latest, created: false };
      await tx.update(fixDrafts).set({ status: "failed" }).where(eq(fixDrafts.id, latest.id));
    }
    const spent = await organizationModelSpendSince(
      input.projectId,
      new Date(input.now.getTime() - 86_400_000),
      tx,
    );
    const allowed = input.capUsd > 0 && spent + input.capUsd <= input.dailyBudgetUsd;
    const [row] = await tx
      .insert(fixDrafts)
      .values({
        projectId: input.projectId,
        fixId: input.fixId,
        model: input.model,
        createdBy: input.actor,
        createdAt: input.now,
        status: allowed ? "drafting" : "budget_refused",
        spend: { usd: allowed ? input.capUsd : 0, reserved: allowed },
      })
      .returning();
    return { row: { ...row, change: parseChange(row.change) }, created: true };
  });
}

/**
 * What this organization's drafts spent since `since`, counting every reservation still held.
 * Upstream sums it inside `eval-gate/store.ts#organizationModelSpendSince`; here it is a reader
 * on `evalGateSeams.spendSince`, which `register.ts` adds.
 */
export async function fixDraftSpendSince(
  projectId: string,
  since: Date,
  db: EvalDb = getDb(),
): Promise<number> {
  const [drafts] = await db
    .select({
      usd: sql<string | number | null>`coalesce(sum((${fixDrafts.spend}->>'usd')::numeric), 0)`,
    })
    .from(fixDrafts)
    .innerJoin(projects, eq(projects.id, fixDrafts.projectId))
    .where(
      and(
        sql`${projects.organizationId} = (select ${projects.organizationId} from ${projects} where ${projects.id} = ${projectId})`,
        sql`(${fixDrafts.createdAt} >= ${since.toISOString()}::timestamptz or ${fixDrafts.status} = 'drafting')`,
      ),
    );
  return Number(drafts?.usd ?? 0);
}
