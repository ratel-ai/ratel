import { Suspense } from "react";
import { SandboxesListSkeleton } from "@/components/console/sandboxes/SandboxesSkeletons";
import { sandboxListPage } from "./sandbox-pages";

export const metadata = { title: "Sandboxes" };

type SandboxesPageProps = {
  params: Promise<{ projectId: string }>;
};

/**
 * The sandboxes of the project, the "New sandbox" dialog and the project secrets.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function SandboxesPage(props: SandboxesPageProps) {
  return (
    <Suspense fallback={<SandboxesListSkeleton />}>
      <SandboxesPageContent {...props} />
    </Suspense>
  );
}

async function SandboxesPageContent({ params }: SandboxesPageProps) {
  return sandboxListPage((await params).projectId);
}
