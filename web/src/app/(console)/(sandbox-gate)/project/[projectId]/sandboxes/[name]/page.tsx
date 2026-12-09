import { Suspense } from "react";
import { SandboxSkeleton } from "@/components/console/sandboxes/SandboxesSkeletons";
import { repositoriesEnabledForProject } from "@/lib/views/repositories";
import { playgroundPreset } from "@/lib/views/sandboxes/run-form";
import { sandboxSectionPage } from "../sandbox-pages";

export const metadata = { title: "Playground · Sandboxes" };

type SandboxPlaygroundPageProps = {
  params: Promise<{ projectId: string; name: string }>;
  searchParams: Promise<{ version?: string | string[]; params?: string | string[] }>;
};

/**
 * The Playground. `?version=<id>&params=<JSON object>` chooses a version and fills its params: the
 * button of a pull request check, so only with `githubRepositories` on.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function SandboxPlaygroundPage(props: SandboxPlaygroundPageProps) {
  return (
    <Suspense fallback={<SandboxSkeleton section="playground" />}>
      <SandboxPlaygroundPageContent {...props} />
    </Suspense>
  );
}

async function SandboxPlaygroundPageContent({ params, searchParams }: SandboxPlaygroundPageProps) {
  const [{ projectId, name }, query] = await Promise.all([params, searchParams]);
  const preset = (await repositoriesEnabledForProject(projectId)) ? playgroundPreset(query) : null;
  return sandboxSectionPage(projectId, name, "playground", null, preset);
}
