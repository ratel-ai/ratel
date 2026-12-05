import type { FixGroup } from "@/lib/views/fixes/groups";

/**
 * The fix a session issue leads to, as the Session issues page shows it: an
 * issue's row and Panel open the fix on Fixes. This file holds the shape and
 * the words only; the links themselves are built from Fixes, and land with
 * the session fixes.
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
}

/** What a row's link says, by what a person does with the fix. */
export const ISSUE_FIX_ACTION: Readonly<Record<FixGroup, string>> = {
  descriptions: "Update description",
  tools: "Fix",
  skills: "Add skill",
  ranking: "Fix",
};
