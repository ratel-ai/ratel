import { sandboxSectionPage } from "../../sandbox-pages";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Configuration · Sandboxes" };

/** The parsed ratel.yaml of a version of the sandbox: `?version=<id>`, else the newest. */
export default async function SandboxConfigurationPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string; name: string }>;
  searchParams: Promise<{ version?: string | string[] }>;
}) {
  const { projectId, name } = await params;
  const { version } = await searchParams;
  return sandboxSectionPage(
    projectId,
    name,
    "configuration",
    typeof version === "string" ? version : null,
  );
}
