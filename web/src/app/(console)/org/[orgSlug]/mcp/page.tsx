import { Suspense } from "react";
import { IntegrationsPage } from "@/components/console/org/IntegrationsPage";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";

export const metadata = { title: "Integrations" };

type OrganizationMcpPageProps = {
  params: Promise<{ orgSlug: string }>;
};

/**
 * The connect surface for the MCP server, at organization scope.
 *
 * It lived under a project first, which was wrong in a way the navigation made
 * obvious: the header entry had to guess which project to link to, because
 * nothing about connecting is per-project. There is one endpoint per
 * deployment; a key belongs to one project, and that is a choice made inside
 * the page rather than in the URL.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function OrganizationMcpPage(props: OrganizationMcpPageProps) {
  return (
    <Suspense fallback={<OrgSkeleton variant="integrations" />}>
      <OrganizationMcpPageContent {...props} />
    </Suspense>
  );
}

async function OrganizationMcpPageContent({ params }: OrganizationMcpPageProps) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Integrations">
        The MCP server becomes available once setup finishes.
      </DatabaseUnavailable>
    );
  }

  const { orgSlug } = await params;
  return <IntegrationsPage slug={orgSlug} />;
}
