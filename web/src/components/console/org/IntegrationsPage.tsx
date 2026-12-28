import { PageBody } from "@ratel/design-system/page-header";
import { McpSetupGuide } from "@/components/console/mcp-setup/McpSetupGuide";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";

/**
 * Integrations: the MCP server, at organization scope like the v1 page. Any organization the
 * reader belongs to (any other slug is a 404). A project's MCP page draws the same guide. The page
 * draws the header: "Integrations" and `MCP_DESCRIPTION_LEAD` with `OrganizationName`.
 */
export async function IntegrationsPage({ slug }: { slug: string }) {
  const { organization } = await requireOrganizationScope(slug);
  return (
    <PageBody className="*:min-w-0">
      <McpSetupGuide organization={organization} />
    </PageBody>
  );
}

/** The organization's name, where the header's sentence ends. */
export async function OrganizationName({ slug }: { slug: string }) {
  return (await requireOrganizationScope(slug)).organization.name;
}
