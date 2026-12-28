import { cn } from "@ratel/design-system/cn";
import { Page, PageBody } from "@ratel/design-system/page-header";
import { PENDING_REGION } from "@ratel/design-system/pending-reach";
import { Suspense } from "react";
import {
  TEMPLATES_DESCRIPTION,
  TemplatesSkeleton,
} from "@/components/console/dashboards/DashboardsSkeletons";
import { TemplatesPage } from "@/components/console/dashboards/TemplatesPage";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { dashboardsCrumbs } from "@/lib/console/crumbs";
import { getDb } from "@/lib/platform/db/client";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import {
  type BrowseUrlQuery,
  browseTemplates,
  parseBrowseQuery,
} from "@/lib/views/dashboards/templates/browse";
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
 * Synchronous: the whole header is known, so it draws at once; the templates wait in a Suspense.
 */
export default function DashboardTemplatesPage({
  params,
  searchParams,
}: DashboardTemplatesPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title="Templates"
        crumbs={dashboardsCrumbs()}
        description={TEMPLATES_DESCRIPTION}
      />
      <PageBody className={cn("gap-5", PENDING_REGION)}>
        <Suspense fallback={<TemplatesSkeleton />}>
          {Promise.all([params, searchParams]).then(([{ projectId }, search]) => (
            <TemplatesBody projectId={projectId} query={parseBrowseQuery(search)} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

async function TemplatesBody({ projectId, query }: { projectId: string; query: BrowseUrlQuery }) {
  const scope = await dashboardsScope(projectId);
  if (!scope)
    return (
      <DatabaseUnavailableNotice>
        Dashboard templates become available once setup finishes.
      </DatabaseUnavailableNotice>
    );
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
