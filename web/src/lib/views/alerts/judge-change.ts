import type { SqlQuery } from "@/lib/contracts/query";
import { listScorers, type ScorerDb } from "@/lib/views/scorers/store";

/**
 * A judge that starts to read the tool calls of a run gives other answers, so the scores before and
 * after that time are not one measure. A rule waits until its window has the scores of one reading
 * only. Null: it does not have to. Else why it waits, for a person.
 */
export async function judgeChangeWait(
  projectId: string,
  { query, windowMinutes }: { query: Pick<SqlQuery, "text"> | null; windowMinutes: number },
  now: Date,
  db: ScorerDb,
): Promise<string | null> {
  if (!query || !/\bscores\b/i.test(query.text)) return null;
  const from = now.getTime() - windowMinutes * 60_000;
  const scorers = await listScorers(projectId, db);
  const named = scorers.filter(
    ({ id, name }) =>
      query.text.includes(id) || query.text.includes(`'${name.replaceAll("'", "''")}'`),
  );
  const changed = (named.length > 0 ? named : scorers)
    .flatMap((scorer) =>
      scorer.kind === "judge" && scorer.config.readsSince
        ? [{ name: scorer.name, since: new Date(scorer.config.readsSince) }]
        : [],
    )
    .filter(({ since }) => since.getTime() > from)
    .toSorted((a, b) => b.since.getTime() - a.since.getTime());
  const [last] = changed;
  if (!last) return null;
  const until = new Date(last.since.getTime() + windowMinutes * 60_000);
  return `The judge of “${last.name}” also reads the tool calls since ${minute(last.since)}, and its scores from before are not comparable. This alert starts again at ${minute(until)}.`;
}

function minute(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}
