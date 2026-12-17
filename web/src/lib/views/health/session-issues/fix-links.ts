import type { FixGroup } from "@/lib/views/fixes/groups";
import { fixHref } from "@/lib/views/fixes/href";
import type { Fix } from "@/lib/views/fixes/types";

/**
 * The fix each session issue leads to, for the Session issues page: an issue's
 * row and Panel open the fix on Fixes, where the change, its steps and its
 * effect are. Read from the fixes as Fixes builds them, so an issue and its
 * fix never disagree: an issue whose fix was dismissed or marked applied has
 * none here. Pure.
 */

export interface IssueFixLink {
  fixId: string;
  /** The fix open on Fixes. */
  href: string;
  /** The fix's title, verb first. */
  title: string;
  group: FixGroup;
  /** What the link says: the fix's one action. */
  action: string;
  /** The fix was shipped and measured as working: the issue is verified. Absent otherwise. */
  working?: boolean;
}

/** What a row's link says, by what a person does with the fix. */
export const ISSUE_FIX_ACTION: Readonly<Record<FixGroup, string>> = {
  descriptions: "Update description",
  prompts: "Review the change",
  tools: "Fix",
  skills: "Add skill",
  ranking: "Fix",
};

/**
 * Each listed issue's fix, by its id on the page: a session issue's
 * `<kind>:<subject>`, and `health:<issue id>` for one of Agent health's own.
 * Fixes come biggest effect first: the first one that names an issue is its fix.
 */
export function issueFixLinks(
  projectId: string,
  fixes: readonly Fix[],
): Record<string, IssueFixLink> {
  const out: Record<string, IssueFixLink> = {};
  for (const fix of fixes) {
    for (const issue of fix.issues) {
      const id = issue.problemId ?? `health:${issue.id}`;
      if (out[id]) continue;
      out[id] = {
        fixId: fix.id,
        href: fixHref(projectId, { peek: fix.id }),
        title: fix.title,
        group: fix.group,
        action: ISSUE_FIX_ACTION[fix.group],
        ...(fix.detail.source === "session" && fix.detail.measured?.verdict === "working"
          ? { working: true }
          : {}),
      };
    }
  }
  return out;
}
