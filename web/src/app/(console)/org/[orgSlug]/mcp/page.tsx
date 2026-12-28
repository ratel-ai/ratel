import { Page, PageBody } from "@ratel/design-system/page-header";
import { TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { MCP_DESCRIPTION_LEAD } from "@/components/console/org/copy";
import { IntegrationsPage, OrganizationName } from "@/components/console/org/IntegrationsPage";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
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
 * Synchronous: the page draws its header, the organization's name in a small Suspense, then the
 * guide in its own, so a click shows the header before any read.
 */
export default function OrganizationMcpPage({ params }: OrganizationMcpPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title="Integrations"
        description={
          <>
            {MCP_DESCRIPTION_LEAD}{" "}
            <Suspense fallback={<TextPlaceholder className="w-28" />}>
              {params.then(({ orgSlug }) => (
                <IntegrationsOrganization slug={orgSlug} />
              ))}
            </Suspense>
            .
          </>
        }
      />
      <Suspense fallback={<OrgSkeleton variant="integrations" body />}>
        {params.then(({ orgSlug }) => (
          <IntegrationsBody slug={orgSlug} />
        ))}
      </Suspense>
    </Page>
  );
}

async function IntegrationsOrganization({ slug }: { slug: string }) {
  return (await dbConfigured()) ? <OrganizationName slug={slug} /> : "this organization";
}

async function IntegrationsBody({ slug }: { slug: string }) {
  if (!(await dbConfigured())) {
    return (
      <PageBody>
        <DatabaseUnavailableNotice>
          The MCP server becomes available once setup finishes.
        </DatabaseUnavailableNotice>
      </PageBody>
    );
  }
  return <IntegrationsPage slug={slug} />;
}
