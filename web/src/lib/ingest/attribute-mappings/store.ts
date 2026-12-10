import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { ATTRIBUTE_CONCEPTS, type AttributeConcept, type AttributeMappings } from "./concepts";
import { projectAttributeMappings } from "./schema";

/** The Postgres side of a project's attribute mappings. */

export type MappingDb = Pick<ReturnType<typeof getDb>, "select" | "insert" | "delete">;

/** Every mapping of a project. Empty when it has none. */
export async function loadAttributeMappings(
  projectId: string,
  db: Pick<MappingDb, "select"> = getDb(),
): Promise<AttributeMappings> {
  const rows = await db
    .select({ concept: projectAttributeMappings.concept, keys: projectAttributeMappings.keys })
    .from(projectAttributeMappings)
    .where(eq(projectAttributeMappings.projectId, projectId));
  return Object.fromEntries(
    rows
      .filter((row) => ATTRIBUTE_CONCEPTS.includes(row.concept))
      .map((row) => [row.concept, row.keys]),
  );
}

export async function saveAttributeMapping(
  projectId: string,
  concept: AttributeConcept,
  keys: readonly string[],
  db: Pick<MappingDb, "insert"> = getDb(),
): Promise<void> {
  await db
    .insert(projectAttributeMappings)
    .values({ projectId, concept, keys: [...keys] })
    .onConflictDoUpdate({
      target: [projectAttributeMappings.projectId, projectAttributeMappings.concept],
      set: { keys: [...keys], updatedAt: sql`now()` },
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
