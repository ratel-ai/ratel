import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import type { AttributeConcept, AttributeMappings } from "./concepts";
import { type DecisionMapping, decisionKeys } from "./decision";
import { projectAttributeMappings } from "./schema";

/** The Postgres side of a project's attribute mappings. */

export type MappingDb = Pick<ReturnType<typeof getDb>, "select" | "insert" | "delete">;

/** Every mapping of a project. Empty when it has none. */
export async function loadAttributeMappings(
  projectId: string,
  db: Pick<MappingDb, "select"> = getDb(),
): Promise<AttributeMappings> {
  const rows = await db
    .select({
      concept: projectAttributeMappings.concept,
      keys: projectAttributeMappings.keys,
      decisions: projectAttributeMappings.decisions,
    })
    .from(projectAttributeMappings)
    .where(eq(projectAttributeMappings.projectId, projectId));
  const session = rows.find((row) => row.concept === "session")?.keys;
  const decision = rows.find((row) => row.concept === "decision")?.decisions;
  return { ...(session ? { session } : {}), ...(decision?.length ? { decision } : {}) };
}

export async function saveSessionKeys(
  projectId: string,
  keys: readonly string[],
  db: Pick<MappingDb, "insert"> = getDb(),
): Promise<void> {
  await save({ projectId, concept: "session", keys: [...keys] }, db);
}

/** Replaces all the decisions of the project. At least one: {@link deleteAttributeMapping} is for none. */
export async function saveDecisionMappings(
  projectId: string,
  decisions: readonly DecisionMapping[],
  db: Pick<MappingDb, "insert"> = getDb(),
): Promise<void> {
  const keys = [...new Set(decisions.flatMap(decisionKeys).map(({ key }) => key))];
  await save({ projectId, concept: "decision", keys, decisions: [...decisions] }, db);
}

async function save(
  row: typeof projectAttributeMappings.$inferInsert,
  db: Pick<MappingDb, "insert">,
): Promise<void> {
  const { keys, decisions } = row;
  await db
    .insert(projectAttributeMappings)
    .values(row)
    .onConflictDoUpdate({
      target: [projectAttributeMappings.projectId, projectAttributeMappings.concept],
      set: { keys, decisions: decisions ?? null, updatedAt: sql`now()` },
    });
}

export async function deleteAttributeMapping(
  projectId: string,
  concept: AttributeConcept,
  db: Pick<MappingDb, "delete"> = getDb(),
): Promise<void> {
  await db
    .delete(projectAttributeMappings)
    .where(
      and(
        eq(projectAttributeMappings.projectId, projectId),
        eq(projectAttributeMappings.concept, concept),
      ),
    );
}
