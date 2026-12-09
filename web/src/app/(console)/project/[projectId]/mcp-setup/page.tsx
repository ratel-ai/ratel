import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { McpSetupGuide } from "@/components/console/mcp-setup/McpSetupGuide";
import { MCP_DESCRIPTION_LEAD } from "@/components/console/org/copy";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "MCP" };

/**
 * The organization's Integrations guide, inside the project: the rail's MCP item, so a reader
 * connects a client without leaving the project. The key choice starts on this project. Not
 * `/mcp`, which is Traces › MCP servers.
 */
export default async function ProjectMcpSetupPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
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
      <PageHeader title="MCP" description={`${MCP_DESCRIPTION_LEAD} ${organization.name}.`} />
      <PageBody className="*:min-w-0">
        <McpSetupGuide organization={organization} projectId={project.id} />
      </PageBody>
    </Page>
  );
}
