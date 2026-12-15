import { Suspense } from "react";
import { SandboxSkeleton } from "@/components/console/sandboxes/SandboxesSkeletons";
import { sandboxSectionPage } from "../../sandbox-pages";

export const metadata = { title: "Secrets · Sandboxes" };

type SandboxSecretsPageProps = {
  params: Promise<{ projectId: string; name: string }>;
};

/** Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once. */
export default function SandboxSecretsPage(props: SandboxSecretsPageProps) {
  return (
    <Suspense fallback={<SandboxSkeleton section="secrets" />}>
      <SandboxSecretsPageContent {...props} />
    </Suspense>
  );
}

async function SandboxSecretsPageContent({ params }: SandboxSecretsPageProps) {
  const { projectId, name } = await params;
  return sandboxSectionPage(projectId, name, "secrets");
}
