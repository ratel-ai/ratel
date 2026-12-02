import { playgroundPreset } from "@/lib/views/sandboxes/run-form";
import { sandboxSectionPage } from "../sandbox-pages";

export const dynamic = "force-dynamic";
export const metadata = { title: "Playground · Sandboxes" };

/**
 * The Playground. `?version=<id>&params=<JSON object>` chooses a version and fills its params: the
 * button of a pull request check.
 */
export default async function SandboxPlaygroundPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string; name: string }>;
  searchParams: Promise<{ version?: string | string[]; params?: string | string[] }>;
}) {
  const [{ projectId, name }, query] = await Promise.all([params, searchParams]);
  return sandboxSectionPage(projectId, name, "playground", null, playgroundPreset(query));
}
