import { Page, PageBody } from "@ratel/design-system/page-header";
import { TextPlaceholder } from "@ratel/design-system/states";
import { cache, Suspense } from "react";
import { McpSetupGuide } from "@/components/console/mcp-setup/McpSetupGuide";
import { MCP_DESCRIPTION_LEAD } from "@/components/console/org/copy";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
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
 * Synchronous: the header draws at once, the organization's name in its line in a small Suspense,
 * the guide in its own; the scope is read once (`readScope`).
 */
export default function ProjectMcpSetupPage({ params }: ProjectMcpSetupPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title="MCP"
        description={
          <>
            {MCP_DESCRIPTION_LEAD}{" "}
            <Suspense fallback={<TextPlaceholder className="w-28" />}>
              {params.then(({ projectId }) => (
                <OrganizationName projectId={projectId} />
              ))}
            </Suspense>
            .
          </>
        }
      />
      <Suspense fallback={<OrgSkeleton variant="mcp" body />}>
        {params.then(({ projectId }) => (
          <McpSetupBody projectId={projectId} />
        ))}
      </Suspense>
    </Page>
  );
}

/** The project and its organization, once per request; null without a database. */
const readScope = cache(async (projectId: string) =>
  (await dbConfigured()) ? requireProjectScope(projectId) : null,
);

async function OrganizationName({ projectId }: { projectId: string }) {
  const scope = await readScope(projectId);
  return scope ? scope.organization.name : "your organization";
}

async function McpSetupBody({ projectId }: { projectId: string }) {
  const scope = await readScope(projectId);
  if (!scope)
    return (
      <PageBody>
        <DatabaseUnavailableNotice>
          The MCP server becomes available once setup finishes.
        </DatabaseUnavailableNotice>
      </PageBody>
    );
  return (
    <PageBody className="*:min-w-0">
      <McpSetupGuide organization={scope.organization} projectId={scope.project.id} />
    </PageBody>
  );
}
