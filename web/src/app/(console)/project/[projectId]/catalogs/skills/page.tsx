import { notFound } from "next/navigation";
import { Suspense } from "react";
import { SkillsV2Page } from "@/components/console/catalog/CatalogPages";
import { CatalogSkeleton } from "@/components/console/catalog/CatalogSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";
import { getProjectById } from "@/lib/platform/projects/queries";
import { getSessionContext } from "@/lib/platform/session";

export const metadata = { title: "Skills" };

type ScopedSkillsCatalogPageProps = {
  params: Promise<{ projectId: string }>;
};

/** Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once. */
export default function ScopedSkillsCatalogPage(props: ScopedSkillsCatalogPageProps) {
  return (
    <Suspense fallback={<CatalogSkeleton page="skills" />}>
      <ScopedSkillsCatalogPageContent {...props} />
    </Suspense>
  );
}

async function ScopedSkillsCatalogPageContent({ params }: ScopedSkillsCatalogPageProps) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Skills">
        Skills become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const { projectId } = await params;
  const context = await getSessionContext();
  if (!context) notFound();
  // The project layout already checked the reader may see the project (a member of its organization).
  const project = await getProjectById(projectId);
  if (!project) notFound();
  const { organization } = context;
  return <SkillsV2Page project={project} organization={organization} />;
}
