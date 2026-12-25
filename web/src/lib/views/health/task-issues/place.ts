import type { GroupCategory } from "@/lib/views/health/grouped-issues";
import type { OneIssueListModel } from "@/lib/views/health/session-issues/one-list";
import type { IssueHomes, TaskIssueRow, TaskIssuesView } from "./view";

/**
 * Where the issues behind failed tasks stand in the one Issues list: in the row that tells the same
 * problem, or as a row of their own in the group they belong to. Never a list of their own. Pure.
 */

/** Each session issue a listed row already tells, with that row and the member it is. */
export function issueHomes(
  categories: readonly Pick<GroupCategory, "rows">[],
  matched: NonNullable<OneIssueListModel["health"]>["matched"] | undefined,
): IssueHomes {
  const rowOf = new Map(
    categories.flatMap(({ rows }) =>
      rows.flatMap((row) => row.memberIds.map((id) => [id, row.key] as const)),
    ),
  );
  return Object.fromEntries(
    Object.entries(matched ?? {}).flatMap(([issueId, matches]) => {
      const home = matches.find((match) => rowOf.has(match.signalId));
      return home
        ? [[issueId, { row: rowOf.get(home.signalId) as string, signal: home.signalId }]]
        : [];
    }),
  );
}

/** What placing reads and writes of a group; the list's own shape has more. */
export interface PlacedGroup {
  level: string;
  issues: number;
  healthy: boolean;
  quiet?: boolean;
  sessionRows?: readonly { id: string }[];
  /** Issues known by the tasks they hurt, that no other row tells. */
  taskRows?: readonly TaskIssueRow[];
}

/**
 * The groups with the task issues in them. The groups and rows already listed keep their place, so
 * nothing moves when the tasks arrive; a new group goes after them, before the quiet ones.
 */
export function placeTaskIssues<T extends PlacedGroup>(
  categories: readonly T[],
  view: Pick<TaskIssuesView, "rows"> | null,
  newGroup: (row: TaskIssueRow) => T,
): T[] {
  const told = new Set(categories.flatMap((one) => (one.sessionRows ?? []).map(({ id }) => id)));
  const byGroup = new Map<string, TaskIssueRow[]>();
  for (const row of view?.rows ?? [])
    if (!told.has(row.id)) byGroup.set(row.group, [...(byGroup.get(row.group) ?? []), row]);
  if (byGroup.size === 0) return [...categories];
  const add = (one: T, taskRows: readonly TaskIssueRow[]): T => ({
    ...one,
    taskRows,
    issues: one.issues + taskRows.length,
    healthy: false,
  });
  const placed = categories.map((one) => {
    const own = byGroup.get(one.level);
    byGroup.delete(one.level);
    return own ? add(one, own) : one;
  });
  const added = [...byGroup.values()].map((rows) => add(newGroup(rows[0] as TaskIssueRow), rows));
  const quiet = placed.findIndex((one) => one.quiet);
  const at = quiet === -1 ? placed.length : quiet;
  return [...placed.slice(0, at), ...added, ...placed.slice(at)];
}
