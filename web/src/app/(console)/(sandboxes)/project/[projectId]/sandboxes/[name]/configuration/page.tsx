import { Suspense } from "react";
import { SandboxSkeleton } from "@/components/console/sandboxes/SandboxesSkeletons";
import { sandboxSectionPage } from "../../sandbox-pages";

export const metadata = { title: "Configuration · Sandboxes" };

type SandboxConfigurationPageProps = {
  params: Promise<{ projectId: string; name: string }>;
  searchParams: Promise<{ version?: string | string[] }>;
};

/**
 * The parsed ratel.yaml of a version of the sandbox: `?version=<id>`, else the newest.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function SandboxConfigurationPage(props: SandboxConfigurationPageProps) {
  return (
    <Suspense fallback={<SandboxSkeleton section="configuration" />}>
      <SandboxConfigurationPageContent {...props} />
    </Suspense>
  );
}

async function SandboxConfigurationPageContent({
  params,
  searchParams,
}: SandboxConfigurationPageProps) {
  const { projectId, name } = await params;
  const { version } = await searchParams;
  return sandboxSectionPage(
    projectId,
    name,
    "configuration",
    typeof version === "string" ? version : null,
  );
}
