import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { getDb } from "@/lib/platform/db/client";
import type { Language } from "../domain/frameworks";
import { EDITABLE_FIELDS } from "../domain/merge";
import type { CodeAgentStore } from "../ports";
import { type CodeAgentRow, codeAgents } from "../schema";

type Db = Pick<ReturnType<typeof getDb>, "select" | "insert" | "update">;

/** The code agents in Postgres. */
export function createDrizzleCodeAgentStore(db: Db): CodeAgentStore & {
  rows(projectId: string): Promise<CodeAgentRow[]>;
} {
  return {
    async list(projectId, repositoryId) {
      const rows = await db
        .select({
          id: codeAgents.id,
          folder: codeAgents.folder,
          language: codeAgents.language,
          agentKey: codeAgents.agentKey,
          manual: codeAgents.manual,
          modelFacts: codeAgents.modelFacts,
        })
        .from(codeAgents)
        .where(and(eq(codeAgents.projectId, projectId), eq(codeAgents.repositoryId, repositoryId)));
      return rows.map((row) => ({ ...row, language: row.language as Language }));
    },

    async save({ projectId, repositoryId, sha, now }, agents) {
      for (const agent of agents) {
        const values = {
          ...agent.fields,
          modelFacts: agent.modelFacts ?? null,
          status: agent.status,
          detectedAtSha: sha,
          detectedAt: now,
          updatedAt: now,
        };
        await db
          .insert(codeAgents)
          .values({
            projectId,
            repositoryId,
            folder: agent.folder,
            language: agent.language,
            agentKey: agent.agentKey ?? "",
            ...values,
          })
          .onConflictDoUpdate({
            target: [
              codeAgents.projectId,
              codeAgents.repositoryId,
              codeAgents.language,
              codeAgents.folder,
              codeAgents.agentKey,
            ],
            // A field the customer fixed since the detection read `manual` stays theirs.
            set: { ...values, ...keepManual() },
          });
      }
    },

    async markMissing(ids, { sha, now }) {
      if (ids.length === 0) return;
      await db
        .update(codeAgents)
        .set({ status: "missing", detectedAtSha: sha, updatedAt: now })
        .where(inArray(codeAgents.id, [...ids]));
    },

    rows: (projectId) =>
      db
        .select()
        .from(codeAgents)
        .where(eq(codeAgents.projectId, projectId))
        .orderBy(
          codeAgents.repositoryId,
          codeAgents.folder,
          codeAgents.language,
          codeAgents.agentKey,
        ),
  };
}

/** For each editable column: the stored value when `manual` names its field, else the new one. */
function keepManual(): Record<string, SQL> {
  return Object.fromEntries(
    EDITABLE_FIELDS.map((field) => {
      const column = codeAgents[field];
      return [
        field,
        sql`case when jsonb_exists(${codeAgents.manual}, ${field}) then ${column} else excluded.${sql.identifier(column.name)} end`,
      ];
    }),
  );
}
