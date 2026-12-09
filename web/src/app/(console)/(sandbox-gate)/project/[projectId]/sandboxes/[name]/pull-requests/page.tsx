import { Suspense } from "react";
import { SandboxSkeleton } from "@/components/console/sandboxes/SandboxesSkeletons";
import { sandboxSectionPage } from "../../sandbox-pages";

export const metadata = { title: "Pull requests · Sandboxes" };

type SandboxPullRequestsPageProps = {
  params: Promise<{ projectId: string; name: string }>;
};

/**
 * The pull request checks that ran on this sandbox (`githubRepositories` on, else 404).
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function SandboxPullRequestsPage(props: SandboxPullRequestsPageProps) {
  return (
    <Suspense fallback={<SandboxSkeleton section="pull-requests" />}>
      <SandboxPullRequestsPageContent {...props} />
    </Suspense>
  );
}

async function SandboxPullRequestsPageContent({ params }: SandboxPullRequestsPageProps) {
  const { projectId, name } = await params;
  return sandboxSectionPage(projectId, name, "pull-requests");
}
