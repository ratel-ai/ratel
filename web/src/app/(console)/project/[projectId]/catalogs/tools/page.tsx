import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ToolsV2Page } from "@/components/console/catalog/CatalogPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";
import { getProjectById } from "@/lib/platform/projects/queries";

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
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Tools">Tools appear once setup finishes.</DatabaseUnavailable>
    );
  }
  const { projectId } = await params;
  // The project layout already checked the reader may see the project (a member of its organization).
  const project = await getProjectById(projectId);
  if (!project) notFound();
  return <ToolsV2Page project={project} />;
}
