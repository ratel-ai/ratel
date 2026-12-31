import type { SqlQuery } from "@/lib/contracts/query";
import type { SqlScope } from "@/lib/synthesis/metrics/catalog";
import { type MetricsDb, QueryError, runQuery } from "@/lib/synthesis/metrics/query";
import type { RqlContentAccess } from "@/lib/synthesis/rql/compile";
import type { Measurement } from "@/lib/views/alerts/domain";
import { contentOptIn } from "@/lib/views/session-replay/runs";
// Kind sql runs through the seam this module registers.
import "@/lib/synthesis/rql/query";

const NUMERIC_TYPES: readonly string[] = ["number", "integer"];
/** Kind sql reads through the RQL pool: the primary database is never asked. */
const RQL_ONLY = {
  execute: () => Promise.reject(new Error("a query of kind sql reads through the RQL pool")),
} as unknown as MetricsDb;

/**
 * RQL text on the read-only RQL path, over the rule's window. The evaluator reads on the reserved
 * path of alerts (`reserved`: the alert gate and `RQL_LIMITS.alertTimeoutMs`); a preview of the form
 * does not, so previews never queue in front of a rule. Every rule reads here. A refusal of RQL, or
 * a result that is not one row with one number, is the error the rule shows. The window's
 * `by: "known"` reads rows by when they became known, so a late trace is counted when it arrives,
 * as the metric form counted it.
 */
export async function measureSqlValue(
  projectId: string,
  query: SqlQuery,
  { since, until, by, content }: SqlScope,
  /** The evaluator's read: the reserved path. A preview of the form stays on the interactive one. */
  { reserved = false }: { reserved?: boolean } = {},
): Promise<Measurement | { error: string }> {
  try {
    const { columns, rows } = await runQuery(
      projectId,
      query,
      {
        since,
        until,
        content,
        ...(reserved ? { purpose: "alert" as const } : {}),
        ...(by ? { by } : {}),
      },
      RQL_ONLY,
    );
    if (columns.length !== 1 || !NUMERIC_TYPES.includes(columns[0].type))
      return { error: "The query must give one column with a number." };
    if (rows.length > 1) return { error: `The query gave ${rows.length} rows: it must give one.` };
    const value = rows[0]?.[0];
    return { value: typeof value === "number" ? value : null };
  } catch (error) {
    if (error instanceof QueryError) {
      const { message, detail } = error;
      // A rule has no reader: only the setting of the project withholds captured text from it.
      const off =
        reserved && detail?.code === "no_content_access"
          ? "Content reading is off in the settings of this project. "
          : "";
      return { error: detail ? `${off}${message} Fix: ${detail.fix}` : message };
    }
    throw error;
  }
}

/**
 * What a rule may read of captured text, in its value and in its chart. A rule has no reader, so the
 * project's content reading decides, at each read. With it off, a rule that needs content access shows the
 * refusal as its error and keeps its state; every other rule runs.
 */
export async function ruleContent(
  projectId: string,
  db?: Parameters<typeof contentOptIn>[1],
): Promise<RqlContentAccess> {
  return (await contentOptIn(projectId, db)) ? "allowed" : "withheld";
}
