import { Suspense } from "react";
import { SandboxSkeleton } from "@/components/console/sandboxes/SandboxesSkeletons";
import { SandboxSectionBody } from "../../sandbox-pages";

export const metadata = { title: "Configuration · Sandboxes" };

type SandboxConfigurationPageProps = {
  params: Promise<{ projectId: string; name: string }>;
  searchParams: Promise<{ version?: string | string[] }>;
};

/**
 * The parsed ratel.yaml of a version of the sandbox: `?version=<id>`, else the newest.
 *
 * Synchronous: the sandbox's layout draws the header and the tabs; the section loads in its own
 * Suspense.
 */
export default function SandboxConfigurationPage({
  params,
  searchParams,
}: SandboxConfigurationPageProps) {
  return (
    <Suspense fallback={<SandboxSkeleton />}>
      {Promise.all([params, searchParams]).then(([{ projectId, name }, { version }]) => (
        <SandboxSectionBody
          projectId={projectId}
          name={name}
          section="configuration"
          versionId={typeof version === "string" ? version : null}
        />
      ))}
    </Suspense>
  );
}
