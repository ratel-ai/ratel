import { Suspense } from "react";
import { SandboxSkeleton } from "@/components/console/sandboxes/SandboxesSkeletons";
import { SandboxSectionBody } from "../../sandbox-pages";

export const metadata = { title: "Secrets · Sandboxes" };

type SandboxSecretsPageProps = {
  params: Promise<{ projectId: string; name: string }>;
};

/**
 * Synchronous: the sandbox's layout draws the header and the tabs; the section loads in its own
 * Suspense.
 */
export default function SandboxSecretsPage({ params }: SandboxSecretsPageProps) {
  return (
    <Suspense fallback={<SandboxSkeleton />}>
      {params.then(({ projectId, name }) => (
        <SandboxSectionBody projectId={projectId} name={name} section="secrets" />
      ))}
    </Suspense>
  );
}
