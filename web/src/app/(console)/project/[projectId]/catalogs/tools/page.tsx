import { Page, PageBody } from "@ratel/design-system/page-header";
import { Suspense } from "react";
import { ToolsCatalogBody } from "@/components/console/catalog/CatalogPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { ToolsSkillsHeaderTabs } from "@/components/console/catalog/ToolsSkillsTabs";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { catalogCrumbs } from "@/lib/console/crumbs";
import { readCatalogScope } from "../reads";

export const metadata = { title: "Tools" };

type ToolsCatalogPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * `/catalogs/tools`. Synchronous: the header (crumb, title, tabs) draws at once, the table in its
 * Suspense.
 */
export default function ToolsCatalogPage({ params }: ToolsCatalogPageProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={catalogCrumbs()}
        title="Tools & Skills"
        tabs={<ToolsSkillsHeaderTabs active="Tools" />}
      />
      <Suspense fallback={<CatalogSkeleton page="tools" />}>
        {params.then(({ projectId }) => (
          <ToolsBody projectId={projectId} />
        ))}
      </Suspense>
    </Page>
  );
}

async function ToolsBody({ projectId }: { projectId: string }) {
  const scope = await readCatalogScope(projectId);
  if (!scope)
    return (
      <PageBody>
        <DatabaseUnavailableNotice>Tools appear once setup finishes.</DatabaseUnavailableNotice>
      </PageBody>
    );
  return <ToolsCatalogBody project={scope.project} />;
}
