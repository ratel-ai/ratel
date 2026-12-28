import { Suspense } from "react";
import { CatalogHomeV2Page } from "@/components/console/catalog/CatalogPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";

export const metadata = { title: "Catalog" };

type CatalogsPageProps = { params: Promise<{ projectId: string }> };

/** Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once. */
export default function CatalogsPage(props: CatalogsPageProps) {
  return (
    <Suspense fallback={<CatalogSkeleton page="home" />}>
      <CatalogsPageContent {...props} />
    </Suspense>
  );
}

async function CatalogsPageContent({ params }: CatalogsPageProps) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Catalog">
        The catalog becomes available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const { projectId } = await params;
  const { project, organization } = await requireProjectScope(projectId);
  return <CatalogHomeV2Page project={project} organization={organization} />;
}
