import { and, eq } from "drizzle-orm";
import { runtimeCatalogEntries } from "@/lib/ingest/runtime-catalog/schema";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { type FeedbackWindow, readFeedbackRows } from "./clickhouse-reads";
import { buildFeedback, type CatalogTool, type FeedbackItem } from "./model";

export interface WindowFeedback {
  /** Newest first. */
  items: FeedbackItem[];
  /** The window has more feedback than one read takes: the oldest is left out. */
  capped: boolean;
}

export type CatalogDb = Pick<ReturnType<typeof getDb>, "select">;

/** A project's agent feedback in a window, from the stored spans and the tool catalog. */
export async function loadAgentFeedback(
  projectId: string,
  window: FeedbackWindow,
  db: CatalogDb = getDb(),
): Promise<WindowFeedback> {
  const { rows, capped } = await readFeedbackRows(await telemetryReadClient(), projectId, window);
  const catalog = rows.length > 0 ? await catalogTools(projectId, db) : [];
  return { items: buildFeedback(rows, catalog), capped };
}

function catalogTools(projectId: string, db: CatalogDb): Promise<CatalogTool[]> {
  return db
    .select({ toolId: runtimeCatalogEntries.entryId, name: runtimeCatalogEntries.name })
    .from(runtimeCatalogEntries)
    .where(
      and(eq(runtimeCatalogEntries.projectId, projectId), eq(runtimeCatalogEntries.kind, "tool")),
    );
}
