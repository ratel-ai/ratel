import { z } from "zod";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { readMissingParentRuns } from "@/lib/readings/trace-signals/missing-parent-gate";
import { readUnifiedRunStatus } from "@/lib/readings/trace-signals/run-status-gate";
import { listSpans, listTraces } from "@/lib/synthesis/traces/queries";
import { listSessionsById } from "@/lib/synthesis/traces/v2/sessions-list";
import { toSpanSummaryView } from "@/lib/synthesis/traces/view";
import {
  type TracesSessionsRouteDeps,
  tracesSessionsResponse,
} from "@/lib/synthesis/traces-sessions/route";
import { askCopy, firstMessageFallback, readsAsRuns } from "@/lib/views/project-profile/copy";
import { RECORDS_PAGE_SIZE, type Records, type RecordsRequest } from "./records";
import { loadRunRows } from "./run-rows";
import { traceProfileFor } from "./trace-profile";

/** The server side of `records.ts`: one read of one page of ids, for a member of the project. */

interface ProjectScope {
  projectId: string;
  organizationId: string;
}

export interface RecordsRouteDeps extends TracesSessionsRouteDeps {
  loadRecords: (scope: ProjectScope, request: RecordsRequest) => Promise<Records>;
}

/** An id is a cell of a result, which RQL cuts at 2,000 characters. */
const id = z.string().min(1).max(2_000);
const page = <T extends z.ZodType>(item: T) => z.array(item).min(1).max(RECORDS_PAGE_SIZE);
const requestSchema: z.ZodType<RecordsRequest> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("trace"), ids: page(id) }),
  z.object({ kind: z.literal("session"), ids: page(id) }),
  z.object({ kind: z.literal("span"), keys: page(z.object({ traceId: id, spanId: id })) }),
]);

export async function recordsResponse(
  projectId: string,
  request: Request,
  deps: RecordsRouteDeps,
): Promise<Response> {
  const asked = requestSchema.safeParse(await request.json().catch(() => null));
  if (!asked.success)
    return Response.json(
      { ok: false, message: `Name 1 to ${RECORDS_PAGE_SIZE} traces, sessions or spans.` },
      { status: 400 },
    );
  return tracesSessionsResponse(
    projectId,
    (id, organizationId) => deps.loadRecords({ projectId: id, organizationId }, asked.data),
    deps,
  );
}

/**
 * The records as the Traces lists read them: the same readers, the same title and ask, the same
 * failed-run rule. Each read names the project.
 */
export async function loadRecords(
  { projectId, organizationId }: ProjectScope,
  request: RecordsRequest,
): Promise<Records> {
  switch (request.kind) {
    case "trace": {
      const missingParentRuns = await readMissingParentRuns(projectId, organizationId);
      const [page, unified, profile] = await Promise.all([
        withStatementTimeout(
          (db) =>
            listTraces(
              projectId,
              {
                traceIds: request.ids,
                limit: request.ids.length,
                ...(missingParentRuns ? { missingParentRuns: true } : {}),
              },
              db,
            ),
          { operation: "trace_records" },
        ),
        readUnifiedRunStatus(projectId, organizationId),
        traceProfileFor(projectId),
      ]);
      return { kind: "trace", ...(await loadRunRows(projectId, page.items, unified)), profile };
    }
    case "session": {
      const [rows, profile] = await Promise.all([
        withStatementTimeout((db) => listSessionsById(projectId, request.ids, {}, db), {
          operation: "session_records",
        }),
        traceProfileFor(projectId),
      ]);
      return {
        kind: "session",
        rows,
        emptyMessage: firstMessageFallback(profile),
        askNote: askCopy(profile),
        asRuns: readsAsRuns(profile),
      };
    }
    case "span": {
      const { items } = await withStatementTimeout(
        (db) => listSpans(projectId, { spanKeys: request.keys, limit: request.keys.length }, db),
        { operation: "span_records" },
      );
      return { kind: "span", rows: items.map(toSpanSummaryView) };
    }
  }
}
