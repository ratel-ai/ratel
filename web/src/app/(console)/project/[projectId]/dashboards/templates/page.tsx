import { Suspense } from "react";
import { TemplatesSkeleton } from "@/components/console/dashboards/DashboardsSkeletons";
import { TemplatesPage } from "@/components/console/dashboards/TemplatesPage";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { getDb } from "@/lib/platform/db/client";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { browseTemplates, parseBrowseQuery } from "@/lib/views/dashboards/templates/browse";
import { loadTemplateFacts, templateCards } from "@/lib/views/dashboards/templates/data";
import { dashboardsScope } from "../context";

export const metadata = { title: "Dashboard templates" };

type DashboardTemplatesPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * The dashboard templates of the project (decision `templates-page`): search, category, page size
 * and page come from the URL, so a reload and Back keep them.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function DashboardTemplatesPage(props: DashboardTemplatesPageProps) {
  return (
    <Suspense fallback={<TemplatesSkeleton />}>
      <DashboardTemplatesPageContent {...props} />
    </Suspense>
  );
}

async function DashboardTemplatesPageContent({
  params,
  searchParams,
}: DashboardTemplatesPageProps) {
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
