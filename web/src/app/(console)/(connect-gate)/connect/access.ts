import { notFound } from "next/navigation";
import { cache } from "react";
import { dbConfigured } from "@/lib/platform/db/request";
import { organizationIdsWithFeature } from "@/lib/platform/experimental-features";
import { getSessionContext } from "@/lib/platform/session";

type Organization = NonNullable<
  Awaited<ReturnType<typeof getSessionContext>>
>["memberships"][number]["organization"];

export type ConnectAccess =
  | { database: false }
  | { database: true; organizations: Organization[]; enabled: string[] };

/**
 * Who may approve a device here, once per request (React `cache`): the reader's organizations and
 * those with `agentConnect` on. Not signed in, or the switch off for all of them, it is the
 * console's not-found page. Without a database there is nothing to decide: the page says so.
 * The layout reads it before the page's header draws, and the page again for its data.
 */
export const readConnectAccess = cache(async (): Promise<ConnectAccess> => {
  if (!(await dbConfigured())) return { database: false };
  const session = await getSessionContext();
  if (!session) notFound();
  const organizations = session.memberships.map((membership) => membership.organization);
  const enabled = await organizationIdsWithFeature("agentConnect", organizations);
  if (enabled.length === 0) notFound();
  return { database: true, organizations, enabled };
});
