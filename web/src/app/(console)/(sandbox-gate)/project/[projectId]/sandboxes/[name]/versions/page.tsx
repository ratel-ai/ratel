import { Suspense } from "react";
import { SandboxSkeleton } from "@/components/console/sandboxes/SandboxesSkeletons";
import { SandboxSectionBody } from "../../sandbox-pages";

export const metadata = { title: "Versions · Sandboxes" };

type SandboxVersionsPageProps = {
  params: Promise<{ projectId: string; name: string }>;
};

/**
 * Synchronous: the sandbox's layout draws the header and the tabs; the section loads in its own
 * Suspense.
 */
export default function SandboxVersionsPage({ params }: SandboxVersionsPageProps) {
  return (
    <Suspense fallback={<SandboxSkeleton />}>
      {params.then(({ projectId, name }) => (
        <SandboxSectionBody projectId={projectId} name={name} section="versions" />
      ))}
    </Suspense>
  );
}
