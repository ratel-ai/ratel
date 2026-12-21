import { cacheLife } from "next/cache";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ToolsV2Page } from "@/components/console/catalog/CatalogPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { CLIENT_CACHE_LIFE, clientCacheOn } from "@/lib/console/client-cache";
import { dbConfigured } from "@/lib/platform/db/request";
import { getProjectById } from "@/lib/platform/projects/queries";

/** Partial Prefetching for this page alone: a `<Link prefetch>` to it carries its content. */
export const prefetch = "partial";

export const metadata = { title: "Tools" };

type ToolsCatalogPageProps = {
  params: Promise<{ projectId: string }>;
};

/** Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once. */
export default function ToolsCatalogPage(props: ToolsCatalogPageProps) {
  return (
    <Suspense fallback={<CatalogSkeleton page="tools" />}>
      <ToolsCatalogPageContent {...props} />
    </Suspense>
  );
}

async function ToolsCatalogPageContent({ params }: ToolsCatalogPageProps) {
  const { projectId } = await params;
  if (await clientCacheOn({ projectId })) return <PrivateToolsCatalog projectId={projectId} />;
  return <ProjectToolsCatalog projectId={projectId} />;
}

/** The page from a private cache (`clientCache`): a prefetch carries it, the browser reuses it. */
async function PrivateToolsCatalog({ projectId }: { projectId: string }) {
  "use cache: private";
  cacheLife(CLIENT_CACHE_LIFE);
  return <ProjectToolsCatalog projectId={projectId} />;
}

async function ProjectToolsCatalog({ projectId }: { projectId: string }) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Tools">Tools appear once setup finishes.</DatabaseUnavailable>
    );
  }
  // The project layout already checked the reader may see the project (a member of its organization).
  const project = await getProjectById(projectId);
  if (!project) notFound();
  return <ToolsV2Page project={project} />;
}
