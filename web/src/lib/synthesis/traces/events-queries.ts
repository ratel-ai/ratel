import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import * as fromClickHouse from "./clickhouse/readers";

export type EventQueriesDb = Pick<ReturnType<typeof getDb>, "select">;

export interface EventCursor {
  occurredAt: Date;
  id: string;
}

export interface ListProjectEventsOptions {
  since?: Date;
  until?: Date;
  eventName?: string;
  experiment?: string;
  tracelessOnly?: boolean;
  cursor?: EventCursor;
  limit?: number;
}

export interface ProjectEventSummary {
  id: string;
  occurredAt: Date;
  eventName: string;
  traceId: string | null;
  spanId: string | null;
  serviceName: string | null;
  experimentName: string | null;
  experimentArm: string | null;
  experimentRole: string | null;
  body: unknown;
  experimentAttrs: Record<string, unknown>;
  attributes: Record<string, unknown>;
  attrsTruncated: boolean;
}

export interface ProjectEventPage {
  items: ProjectEventSummary[];
  hasMore: boolean;
  nextCursor: EventCursor | null;
}

export const DEFAULT_EVENT_PAGE_SIZE = 50;
export const MAX_EVENT_PAGE_SIZE = 100;

/**
 * List project-scoped retained events in newest-first order, from the ClickHouse `logs` table.
 */
export async function listProjectEvents(
  projectId: string,
  options: ListProjectEventsOptions = {},
  _db?: EventQueriesDb,
): Promise<ProjectEventPage> {
  const limit = eventPageSize(options.limit);
  const rows = await fromClickHouse.listProjectEvents(
    await telemetryReadClient(),
    projectId,
    options,
    limit,
  );
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  const last = items.at(-1);

  return {
    items,
    hasMore,
    nextCursor: hasMore && last ? { occurredAt: last.occurredAt, id: last.id } : null,
  };
}

function eventPageSize(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return DEFAULT_EVENT_PAGE_SIZE;
  }
  return Math.min(MAX_EVENT_PAGE_SIZE, Math.max(1, Math.trunc(limit)));
}
