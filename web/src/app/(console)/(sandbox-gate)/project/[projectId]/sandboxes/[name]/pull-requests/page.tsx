import { Suspense } from "react";
import { SandboxSkeleton } from "@/components/console/sandboxes/SandboxesSkeletons";
import { SandboxSectionBody } from "../../sandbox-pages";

export const metadata = { title: "Pull requests · Sandboxes" };

type SandboxPullRequestsPageProps = {
  params: Promise<{ projectId: string; name: string }>;
};

/**
 * The pull request checks that ran on this sandbox.
 *
 * Synchronous: the sandbox's layout draws the header and the tabs; the section loads in its own
 * Suspense.
 */
export default function SandboxPullRequestsPage({ params }: SandboxPullRequestsPageProps) {
  return (
    <Suspense fallback={<SandboxSkeleton />}>
      {params.then(({ projectId, name }) => (
        <SandboxSectionBody projectId={projectId} name={name} section="pull-requests" />
      ))}
    </Suspense>
  );
}
