import { getDb } from "@/lib/platform/db/client";
import { loadAskSourcesByTurn } from "@/lib/readings/trace-signals/workflows/label-queries";
import type { SentimentPageModel } from "@/lib/views/traces/sentiment/page-model";
import type { PageDb } from "@/lib/views/traces/sentiment/page-queries";

/**
 * The person's first request of each task Root cause analysis lists, so a
 * person can tell the tasks apart. People's text: read only for the tasks the
 * panel holds (`ROW_EXAMPLES` per root cause), only when the reader may read
 * content, cut short, never stored or logged. As `example.ts` reads it: the
 * turn's own prompt or message, never the agent's search text.
 */

/** A request is cut here: the list shows one or two lines of it. */
export const REQUEST_MAX_CHARS = 240;

export function cutRequest(text: string | null | undefined): string | null {
  const trimmed = text?.replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  return trimmed.length > REQUEST_MAX_CHARS
    ? `${trimmed.slice(0, REQUEST_MAX_CHARS - 1).trimEnd()}…`
    : trimmed;
}

/** Each given turn's request (a prompt or a message the person sent), by turn id. */
export async function loadTurnRequests(
  projectId: string,
  turnIds: readonly string[],
  db: PageDb = getDb(),
): Promise<Map<string, string>> {
  const asks = await loadAskSourcesByTurn(projectId, turnIds, db);
  return new Map(
    [...asks].flatMap(([turnId, ask]) => (ask.source === "search" ? [] : [[turnId, ask.text]])),
  );
}

/**
 * The page with each listed task's first request. `mayRead` false reads
 * nothing and marks every task's request as withheld.
 */
export async function withTaskRequests(
  model: SentimentPageModel,
  mayRead: boolean,
  load: (turnIds: string[]) => Promise<ReadonlyMap<string, string>>,
): Promise<SentimentPageModel> {
  const firstTurns = new Set<string>();
  for (const group of model.overview.groups)
    for (const row of group.rows)
      for (const example of row.examples) {
        const first = example.turnIds[0];
        if (first) firstTurns.add(first);
      }
  if (firstTurns.size === 0) return model;
  const requests = mayRead ? await load([...firstTurns]) : new Map<string, string>();
  return {
    ...model,
    overview: {
      ...model.overview,
      groups: model.overview.groups.map((group) => ({
        ...group,
        rows: group.rows.map((row) => ({
          ...row,
          examples: row.examples.map((example) => ({
            ...example,
            request: mayRead ? cutRequest(requests.get(example.turnIds[0] ?? "")) : null,
            requestWithheld: !mayRead,
          })),
        })),
      })),
    },
  };
}
