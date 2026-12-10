import { Suspense } from "react";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { ProjectsPage } from "@/components/console/org/ProjectsPage";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";

export const metadata = { title: "Projects" };

type OrganizationProjectsPageProps = {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/** Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once. */
export default function OrganizationProjectsPage(props: OrganizationProjectsPageProps) {
  return (
    <Suspense fallback={<OrgSkeleton variant="projects" />}>
      <OrganizationProjectsPageContent {...props} />
    </Suspense>
  );
}

async function OrganizationProjectsPageContent({
  params,
  searchParams,
}: OrganizationProjectsPageProps) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Projects">
        Projects become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const [{ orgSlug }, search] = await Promise.all([params, searchParams]);
  return <ProjectsPage slug={orgSlug} searchParams={search} />;
}
