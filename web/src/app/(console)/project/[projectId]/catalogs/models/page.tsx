import { Page } from "@ratel/design-system/page-header";
import { cacheLife } from "next/cache";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ModelsCatalog } from "@/components/console/catalog/agent-config/ConfigPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { CLIENT_CACHE_LIFE, clientCacheOn } from "@/lib/console/client-cache";
import { dbConfigured } from "@/lib/platform/db/request";
import { getProjectById } from "@/lib/platform/projects/queries";
import { getSessionContext } from "@/lib/platform/session";
import { loadModelsPage } from "@/lib/views/agent-config/load";

/** Partial Prefetching for this page alone: a `<Link prefetch>` to it carries its content. */
export const prefetch = "partial";

export const metadata = { title: "Models" };

type ModelsCatalogPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * `/catalogs/models`: the project's model settings (ADR-0019).
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function ModelsCatalogPage(props: ModelsCatalogPageProps) {
  return (
    <Suspense fallback={<CatalogSkeleton page="models" />}>
      <ModelsCatalogPageContent {...props} />
    </Suspense>
  );
}

async function ModelsCatalogPageContent({ params }: ModelsCatalogPageProps) {
  const { projectId } = await params;
  if (await clientCacheOn({ projectId })) return <PrivateModelsCatalog projectId={projectId} />;
  return <ProjectModelsCatalog projectId={projectId} />;
}

/** The page from a private cache (`clientCache`): a prefetch carries it, the browser reuses it. */
async function PrivateModelsCatalog({ projectId }: { projectId: string }) {
  "use cache: private";
  cacheLife(CLIENT_CACHE_LIFE);
  return <ProjectModelsCatalog projectId={projectId} />;
}

async function ProjectModelsCatalog({ projectId }: { projectId: string }) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Models">
        Models become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  if (!(await getSessionContext())) notFound();
  // The project layout already checked the reader may see the project (a member of its organization).
  const project = await getProjectById(projectId);
  if (!project) notFound();
  const data = await loadModelsPage(project.id);
  return (
    <Page>
      <ModelsCatalog projectId={project.id} now={new Date().toISOString()} data={data} />
    </Page>
  );
}
