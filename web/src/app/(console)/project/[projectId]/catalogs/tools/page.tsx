import { Suspense } from "react";
import { ToolsV2Page } from "@/components/console/catalog/CatalogPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";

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
  const { project } = await requireProjectScope(projectId);
  return <ToolsV2Page project={project} />;
}
