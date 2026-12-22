import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { NewProject, ProjectsPage } from "@/components/console/org/ProjectsPage";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";

export const metadata = { title: "Projects" };

type OrganizationProjectsPageProps = {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * The organization's projects.
 *
 * Synchronous: the page draws its header, "New project" in a small Suspense, then the projects in
 * their own, so a click shows the header before any read.
 */
export default function OrganizationProjectsPage({
  params,
  searchParams,
}: OrganizationProjectsPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title="Projects"
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-32" />}>
            {params.then(({ orgSlug }) => (
              <ProjectsAction slug={orgSlug} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<OrgSkeleton variant="projects" body />}>
        {Promise.all([params, searchParams]).then(([{ orgSlug }, search]) => (
          <ProjectsBody slug={orgSlug} searchParams={search} />
        ))}
      </Suspense>
    </Page>
  );
}

async function ProjectsAction({ slug }: { slug: string }) {
  return (await dbConfigured()) ? <NewProject slug={slug} /> : null;
}

async function ProjectsBody({
  slug,
  searchParams,
}: {
  slug: string;
  searchParams: Record<string, string | string[] | undefined>;
}) {
  if (!(await dbConfigured())) {
    return (
      <PageBody>
        <DatabaseUnavailableNotice>
          Projects become available once setup finishes.
        </DatabaseUnavailableNotice>
      </PageBody>
    );
  }
  return <ProjectsPage slug={slug} searchParams={searchParams} />;
}
