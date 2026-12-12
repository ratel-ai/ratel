import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Suspense } from "react";
import { McpSetupGuide } from "@/components/console/mcp-setup/McpSetupGuide";
import { MCP_DESCRIPTION_LEAD } from "@/components/console/org/copy";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { revampForOrganization } from "@/lib/console/revamp-gate";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";

export const metadata = { title: "MCP" };

type ProjectMcpSetupPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * The organization's Integrations guide, inside the project: the rail's MCP item, so a reader
 * connects a client without leaving the project. The key choice starts on this project. Not
 * `/mcp`, which is Traces › MCP servers.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function ProjectMcpSetupPage(props: ProjectMcpSetupPageProps) {
  return (
    <Suspense fallback={<OrgSkeleton variant="mcp" />}>
      <ProjectMcpSetupPageContent {...props} />
    </Suspense>
  );
}

async function ProjectMcpSetupPageContent({ params }: ProjectMcpSetupPageProps) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="MCP">
        The MCP server becomes available once setup finishes.
      </DatabaseUnavailable>
    );
  }

  const { projectId } = await params;
  const { project, organization } = await requireProjectScope(projectId);
  return (
    <Page>
      <PageHeader
        title={(await revampForOrganization(organization.id)) ? "Connect" : "MCP"}
        description={`${MCP_DESCRIPTION_LEAD} ${organization.name}.`}
      />
      <PageBody className="*:min-w-0">
        <McpSetupGuide organization={organization} projectId={project.id} />
      </PageBody>
    </Page>
  );
}
