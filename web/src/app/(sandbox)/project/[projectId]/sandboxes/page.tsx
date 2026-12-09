import { sandboxListPage } from "./sandbox-pages";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Sandboxes" };

/** The sandboxes of the project, the "New sandbox" dialog and the project secrets. */
export default async function SandboxesPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  return sandboxListPage((await params).projectId);
}
