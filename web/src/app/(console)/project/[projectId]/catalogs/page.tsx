import { cacheLife } from "next/cache";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { CatalogHomeV2Page } from "@/components/console/catalog/CatalogPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { CLIENT_CACHE_LIFE, clientCacheOn } from "@/lib/console/client-cache";
import { dbConfigured } from "@/lib/platform/db/request";
import { getProjectById } from "@/lib/platform/projects/queries";
import { getSessionContext } from "@/lib/platform/session";

/** Partial Prefetching for this page alone: a `<Link prefetch>` to it carries its content. */
export const prefetch = "partial";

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
  const { projectId } = await params;
  if (await clientCacheOn({ projectId })) return <PrivateCatalog projectId={projectId} />;
  return <ProjectCatalog projectId={projectId} />;
}

/** The page from a private cache (`clientCache`): a prefetch carries it, the browser reuses it. */
async function PrivateCatalog({ projectId }: { projectId: string }) {
  "use cache: private";
  cacheLife(CLIENT_CACHE_LIFE);
  return <ProjectCatalog projectId={projectId} />;
}

async function ProjectCatalog({ projectId }: { projectId: string }) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Catalog">
        The catalog becomes available once setup finishes.
      </DatabaseUnavailable>
    );
  }

  const context = await getSessionContext();
  if (!context) notFound();

  // The project layout already checked the reader may see the project (a member of its organization).
  const project = await getProjectById(projectId);
  if (!project) notFound();
  const { organization } = context;
  return <CatalogHomeV2Page project={project} organization={organization} />;
}
