import { Suspense } from "react";
import { SandboxSkeleton } from "@/components/console/sandboxes/SandboxesSkeletons";
import { playgroundPreset } from "@/lib/views/sandboxes/run-form";
import { SandboxSectionBody } from "../sandbox-pages";

export const metadata = { title: "Playground · Sandboxes" };

type SandboxPlaygroundPageProps = {
  params: Promise<{ projectId: string; name: string }>;
  searchParams: Promise<{ version?: string | string[]; params?: string | string[] }>;
};

/**
 * The Playground. `?version=<id>&params=<JSON object>` chooses a version and fills its params: the
 * button of a pull request check.
 *
 * Synchronous: the sandbox's layout draws the header and the tabs; the section loads in its own
 * Suspense.
 */
export default function SandboxPlaygroundPage({
  params,
  searchParams,
}: SandboxPlaygroundPageProps) {
  return (
    <Suspense fallback={<SandboxSkeleton />}>
      {Promise.all([params, searchParams]).then(([{ projectId, name }, query]) => (
        <SandboxSectionBody
          projectId={projectId}
          name={name}
          section="playground"
          preset={playgroundPreset(query)}
        />
      ))}
    </Suspense>
  );
}
