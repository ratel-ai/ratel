import type { ArchivedHealthIssue } from "./archived";

/**
 * Archived Agent health issues as the list showed them: one group per kind, since the list draws
 * one row per kind and archiving that row archives each issue it stands for. Newest group first,
 * each group in the order read. Pure and client-safe.
 */
export function archivedHealthGroups(
  issues: readonly ArchivedHealthIssue[],
): ArchivedHealthIssue[][] {
  const groups = new Map<string, ArchivedHealthIssue[]>();
  for (const issue of issues) {
    const group = groups.get(issue.title);
    if (group) group.push(issue);
    else groups.set(issue.title, [issue]);
  }
  return [...groups.values()];
}
