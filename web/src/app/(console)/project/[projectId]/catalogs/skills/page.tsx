import { Page, PageBody } from "@ratel/design-system/page-header";
import { Suspense } from "react";
import { SkillsCatalogBody } from "@/components/console/catalog/CatalogPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { NewItemButton } from "@/components/console/catalog/NewItemButton";
import { ToolsSkillsHeaderTabs } from "@/components/console/catalog/ToolsSkillsTabs";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { catalogCrumbs } from "@/lib/console/crumbs";
import { readCatalogScope } from "../reads";

export const metadata = { title: "Skills" };

type ScopedSkillsCatalogPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * `/catalogs/skills`. Synchronous: the header (crumb, title, tabs, New skill) draws at once, the
 * table in its Suspense.
 */
export default function ScopedSkillsCatalogPage({ params }: ScopedSkillsCatalogPageProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={catalogCrumbs()}
        title="Tools & Skills"
        tabs={<ToolsSkillsHeaderTabs active="Skills" />}
        actions={<NewItemButton noun="skill" />}
      />
      <Suspense fallback={<CatalogSkeleton page="skills" />}>
        {params.then(({ projectId }) => (
          <SkillsBody projectId={projectId} />
        ))}
      </Suspense>
    </Page>
  );
}

async function SkillsBody({ projectId }: { projectId: string }) {
  const scope = await readCatalogScope(projectId);
  if (!scope)
    return (
      <PageBody>
        <DatabaseUnavailableNotice>
          Skills become available once setup finishes.
        </DatabaseUnavailableNotice>
      </PageBody>
    );
  return <SkillsCatalogBody project={scope.project} organization={scope.organization} />;
}
