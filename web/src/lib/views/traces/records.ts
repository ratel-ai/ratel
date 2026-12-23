import type { ReadProfile } from "@/lib/readings/trace-signals/project-profile";
import type { RunRow } from "@/lib/synthesis/traces/v2/runs";
import type { SessionListRow } from "@/lib/synthesis/traces/v2/sessions-list";
import type { SpanSummaryView } from "@/lib/synthesis/traces/view";
import type { AskCopy } from "@/lib/views/project-profile/copy";

/**
 * The records behind the rows of an RQL result (`POST /api/projects/:projectId/traces/records`):
 * what the Traces lists show of these traces, sessions or spans, read by their ids for one shown
 * page. Safe for the browser; `records-route.ts` is the server side.
 */

/** Rows of a result shown at once, and so the most records of one read. */
export const RECORDS_PAGE_SIZE = 50;

export type RecordsRequest =
  | { kind: "trace"; ids: string[] }
  | { kind: "session"; ids: string[] }
  | { kind: "span"; keys: { traceId: string; spanId: string }[] };

/** In no order. An id with no record in the project is left out. */
export type Records =
  | {
      kind: "trace";
      rows: RunRow[];
      /** Tools and asks did not load: the rows show their run names, or no tools. */
      detailsUnavailable: boolean;
      /** What content the traces hold (ADR-0020), for the words of the Panel. */
      profile: ReadProfile | null;
    }
  | {
      kind: "session";
      rows: SessionListRow[];
      /** What a session without a message reads as. */
      emptyMessage: string;
      askNote: AskCopy | null;
      asRuns: boolean;
    }
  | { kind: "span"; rows: SpanSummaryView[] };

export type LoadRecords = (
  projectId: string,
  request: RecordsRequest,
  signal?: AbortSignal,
) => Promise<Records>;

/** Reads the records through the route. Throws when they could not be read. */
export const fetchRecords: LoadRecords = async (projectId, request, signal) => {
  const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/traces/records`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
    signal,
  });
  const body = (await response.json()) as { ok: boolean; data?: Records; message?: string };
  if (!response.ok || !body.ok || !body.data)
    throw new Error(body.message ?? `records read failed (${response.status})`);
  return body.data;
};
