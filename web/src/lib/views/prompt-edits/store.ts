import { and, desc, eq, gte, inArray, ne, notInArray, or, sql } from "drizzle-orm";
import { prompts } from "@/lib/catalog/agent-config/schema";
import { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";
import { lockOrganizationSpend, organizationModelSpendSince } from "@/lib/views/eval-gate/store";
import { codeAgents } from "@/lib/views/repositories/code-agents/schema";
import {
  type NewPromptEditProposalRow,
  type PromptEditProposalRow,
  promptEditProposals,
} from "./schema";

/**
 * The reads and writes of proposed prompt edits (RTL-2303). Each helper takes the database, so
 * the PGlite tests run the real functions.
 */

type Db = ReturnType<typeof getDb>;

/** The statuses that hold the one open proposal of a prompt and pattern. */
export const OPEN_STATUSES = [
  "drafting",
  "ready",
  "failed",
  "budget_refused",
  "pr_open",
  "blocked",
] as const;

/** A draft left `drafting` longer than this lost its job: a new run may replace it. */
const STALE_DRAFT_MS = 30 * 60_000;

/** How long a published proposal stays on Improvements, for its Restore action. */
const PUBLISHED_SHOWN_DAYS = 30;

export type Reservation =
  | { status: "reserved"; row: PromptEditProposalRow }
  | { status: "budget_refused"; row: PromptEditProposalRow }
  | { status: "taken" };

/**
 * Reserve one draft in the organization's daily model budget, as a fix draft does
 * (`fix-drafts/store.ts`): under the organization's spend lock, the cap counts until the draft
 * ends. A refused budget is stored too, so the fix says why it has no change. `supersede` names
 * the open proposal that the new draft replaces. `taken`: another open proposal holds the prompt
 * and pattern.
 */
export async function reserveProposal(
  input: {
    row: Omit<NewPromptEditProposalRow, "status" | "spendUsd">;
    capUsd: number;
    dailyBudgetUsd: number;
    now: Date;
    supersede: string | null;
  },
  db: Db,
): Promise<Reservation> {
  return db.transaction(async (tx) => {
    if (!(await lockOrganizationSpend(input.row.projectId, tx)))
      throw new Error("The project of the prompt edit does not exist.");
    if (input.supersede) {
      await tx
        .update(promptEditProposals)
        .set({ status: "superseded", updatedAt: input.now })
        .where(
          and(
            eq(promptEditProposals.id, input.supersede),
            inArray(promptEditProposals.status, [...OPEN_STATUSES]),
          ),
        );
    }
    const spent = await organizationModelSpendSince(
      input.row.projectId,
      new Date(input.now.getTime() - 86_400_000),
      tx,
    );
    const allowed = input.capUsd > 0 && spent + input.capUsd <= input.dailyBudgetUsd;
    const [row] = await tx
      .insert(promptEditProposals)
      .values({
        ...input.row,
        status: allowed ? "drafting" : "budget_refused",
        spendUsd: allowed ? input.capUsd : 0,
        createdAt: input.now,
        updatedAt: input.now,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) return { status: "taken" as const };
    return { status: allowed ? ("reserved" as const) : ("budget_refused" as const), row };
  });
}

/** The open proposal of a prompt and pattern, when one exists. */
export async function openProposal(
  projectId: string,
  targetKey: string,
  pattern: string,
  db: Db,
): Promise<PromptEditProposalRow | null> {
  const [row] = await db
    .select()
    .from(promptEditProposals)
    .where(
      and(
        eq(promptEditProposals.projectId, projectId),
        eq(promptEditProposals.targetKey, targetKey),
        eq(promptEditProposals.pattern, pattern),
        inArray(promptEditProposals.status, [...OPEN_STATUSES]),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** Whether an open proposal may be replaced by a new draft: it holds no change in flight. */
export function replaceable(row: PromptEditProposalRow, now: Date): boolean {
  if (row.status === "failed" || row.status === "budget_refused") return true;
  if (row.status === "drafting")
    return row.updatedAt.getTime() < now.getTime() - STALE_DRAFT_MS;
  return false;
}

export async function updateProposal(
  id: string,
  patch: Partial<NewPromptEditProposalRow>,
  db: Db,
  onlyFrom?: readonly string[],
): Promise<PromptEditProposalRow | null> {
  const [row] = await db
    .update(promptEditProposals)
    .set({ ...patch, updatedAt: patch.updatedAt ?? new Date() })
    .where(
      and(
        eq(promptEditProposals.id, id),
        onlyFrom ? inArray(promptEditProposals.status, [...onlyFrom]) : undefined,
      ),
    )
    .returning();
  return row ?? null;
}

export async function getProposal(
  projectId: string,
  id: string,
  db: Db = getDb(),
): Promise<PromptEditProposalRow | null> {
  const [row] = await db
    .select()
    .from(promptEditProposals)
    .where(and(eq(promptEditProposals.projectId, projectId), eq(promptEditProposals.id, id)))
    .limit(1);
  return row ?? null;
}

/**
 * The proposals Improvements lists: every open one, and the published ones of the last
 * `PUBLISHED_SHOWN_DAYS` (their Restore stays in reach). Newest first. With the live version of
 * each Catalog prompt, for the "live prompt changed" check.
 */
export async function listShownProposals(
  projectId: string,
  now: Date,
  db: Pick<Db, "select"> = getDb(),
): Promise<
  (PromptEditProposalRow & {
    liveVersion: number | null;
    liveStatus: string | null;
    agentRepositoryId: number | null;
  })[]
> {
  return db
    .select({
      proposal: promptEditProposals,
      liveVersion: prompts.version,
      liveStatus: prompts.status,
      agentRepositoryId: codeAgents.repositoryId,
    })
    .from(promptEditProposals)
    .leftJoin(prompts, eq(prompts.id, promptEditProposals.promptId))
    .leftJoin(codeAgents, eq(codeAgents.id, promptEditProposals.codeAgentId))
    .where(
      and(
        eq(promptEditProposals.projectId, projectId),
        ne(promptEditProposals.status, "superseded"),
        or(
          ne(promptEditProposals.status, "published"),
          gte(
            promptEditProposals.updatedAt,
            new Date(now.getTime() - PUBLISHED_SHOWN_DAYS * 86_400_000),
          ),
        ),
      ),
    )
    .orderBy(desc(promptEditProposals.createdAt))
    .limit(200)
    .then((rows) =>
      rows.map((row) => ({
        ...row.proposal,
        liveVersion: row.liveVersion,
        liveStatus: row.liveStatus,
        agentRepositoryId: row.agentRepositoryId,
      })),
    );
}

/**
 * What the organization's prompt drafts spent since `since`, with every reservation still held:
 * a reader on `evalGateSeams.spendSince` (`register.ts`), so they share the one daily budget.
 */
export async function promptEditSpendSince(
  projectId: string,
  since: Date,
  db: Pick<Db, "select"> = getDb(),
): Promise<number> {
  const [row] = await db
    .select({
      usd: sql<string | number | null>`coalesce(sum(${promptEditProposals.spendUsd}), 0)`,
    })
    .from(promptEditProposals)
    .innerJoin(projects, eq(projects.id, promptEditProposals.projectId))
    .where(
      and(
        sql`${projects.organizationId} = (select ${projects.organizationId} from ${projects} where ${projects.id} = ${projectId})`,
        or(
          gte(promptEditProposals.createdAt, since),
          eq(promptEditProposals.status, "drafting"),
        ),
        notInArray(promptEditProposals.status, ["budget_refused"]),
      ),
    );
  return Number(row?.usd ?? 0);
}
