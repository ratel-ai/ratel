import { TemplatesPage } from "@/components/console/dashboards/TemplatesPage";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { getDb } from "@/lib/platform/db/client";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { browseTemplates, parseBrowseQuery } from "@/lib/views/dashboards/templates/browse";
import { loadTemplateFacts, templateCards } from "@/lib/views/dashboards/templates/data";
import { dashboardsScope } from "../context";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Dashboard templates" };

/**
 * The dashboard templates of the project (decision `templates-page`): search, category, page size
 * and page come from the URL, so a reload and Back keep them.
 */
export default async function DashboardTemplatesPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { projectId } = await params;
  const scope = await dashboardsScope(projectId);
  if (!scope)
    return (
      <DatabaseUnavailable title="Dashboard templates">
        Dashboard templates become available once setup finishes.
      </DatabaseUnavailable>
    );
  const query = parseBrowseQuery(await searchParams);
  const [facts, restricted] = await Promise.all([
    loadTemplateFacts(scope.project.id, getDb()),
    isRestrictedBySupportSession(),
  ]);
  const cards = templateCards(facts);
  return (
    <TemplatesPage
      projectId={scope.project.id}
      query={query}
      result={browseTemplates(cards, query)}
      // The preview of a card that is not on this page still opens from its link.
      all={cards}
      properties={facts.properties}
      // A support session may look but not change.
      canUse={!restricted}
    />
  );
}
