import { Suspense } from "react";
import { SandboxSkeleton } from "@/components/console/sandboxes/SandboxesSkeletons";
import { sandboxSectionPage } from "../../sandbox-pages";

export const metadata = { title: "Versions · Sandboxes" };

type SandboxVersionsPageProps = {
  params: Promise<{ projectId: string; name: string }>;
};

/** Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once. */
export default function SandboxVersionsPage(props: SandboxVersionsPageProps) {
  return (
    <Suspense fallback={<SandboxSkeleton section="versions" />}>
      <SandboxVersionsPageContent {...props} />
    </Suspense>
  );
}

async function SandboxVersionsPageContent({ params }: SandboxVersionsPageProps) {
  const { projectId, name } = await params;
  return sandboxSectionPage(projectId, name, "versions");
}
