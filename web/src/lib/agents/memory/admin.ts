import type { getDb } from "@/lib/platform/db/client";
import { isAdmin } from "@/lib/platform/organization";
import { getUserMemberships } from "@/lib/platform/organizations";
import { createDrizzleMemoryStore } from "./store";
import { ADMIN_LIST } from "./types";

/**
 * What the organization's admins wrote in the project's memory, for a run of a system routine. Every
 * member writes memory, but only an admin's item can stop the card of a known fix (`FIX_RULE`), so
 * the role of the author is read when the run starts.
 */

/** The newest items only, so the list cannot fill the run's budget. */
export const MAX_ADMIN_ITEMS = 20;

export type MembershipsOf = typeof getUserMemberships;

/** The admins' items as a part of the run's conversation; empty without items. */
export async function adminInstructions(
  db: ReturnType<typeof getDb>,
  project: { projectId: string; organizationId: string },
  now: Date,
  membershipsOf: MembershipsOf = getUserMemberships,
): Promise<string> {
  // The feedback on a card counts for the finding of that card only.
  const facts = (await createDrizzleMemoryStore(db).list(project.projectId, null, now)).filter(
    (item) => item.kind === "fact",
  );
  const authors = [...new Set(facts.map((item) => item.authorId))];
  const roles = await Promise.all(
    authors.map(
      async (author) =>
        (await membershipsOf(author)).find(
          ({ organization }) => organization.id === project.organizationId,
        )?.role,
    ),
  );
  const admins = new Set(authors.filter((_, i) => isAdmin(roles[i])));
  const lines = facts
    .filter((item) => admins.has(item.authorId))
    .slice(0, MAX_ADMIN_ITEMS)
    // JSON keeps a text on its line, so it cannot add an item to the list.
    .map((item) => `- [memory:${item.id}] ${JSON.stringify(item.content)}`);
  return lines.length > 0 ? [`${ADMIN_LIST}:`, ...lines].join("\n") : "";
}
