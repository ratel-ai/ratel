import { notFound, permanentRedirect } from "next/navigation";
import { composition, OSS_EDITION } from "@/lib/composition";
import { legacyRouteHref } from "@/lib/console/scope/legacy-route";
import type { RouteSearchParams } from "@/lib/console/scope/sentinel";
import { getConsoleScope } from "@/lib/console/shell-data";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * `/members`, now the organization's Team page. Owned (ADR-0004): upstream's proxy redirects it;
 * here the route does. Members are the edition's page, or the open-source login's (ADR-0027);
 * without either the old address stays a 404.
 */
export default async function LegacyMembersPage({
  searchParams,
}: {
  searchParams: Promise<RouteSearchParams>;
}) {
  const members =
    (await composition.ui?.())?.MembersPage !== undefined || composition.edition === OSS_EDITION;
  if (!members) notFound();
  const href = await legacyRouteHref("/members", await searchParams, await getConsoleScope());
  if (!href) notFound();
  permanentRedirect(href);
}
