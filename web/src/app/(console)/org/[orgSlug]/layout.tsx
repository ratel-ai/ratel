import type { ReactNode } from "react";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import { dbConfigured } from "@/lib/platform/db/request";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/** Any organization the reader belongs to opens, as upstream; any other slug is a 404, never a page. */
export default async function OrganizationLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ orgSlug: string }>;
}) {
  if (!(await dbConfigured())) return children;
  const { orgSlug } = await params;
  await requireOrganizationScope(orgSlug);
  return children;
}
