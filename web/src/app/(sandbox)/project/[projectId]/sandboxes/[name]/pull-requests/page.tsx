import { sandboxSectionPage } from "../../sandbox-pages";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Pull requests · Sandboxes" };

/** The pull request checks that ran on this sandbox (`githubRepositories` on, else 404). */
export default async function SandboxPullRequestsPage({
  params,
}: {
  params: Promise<{ projectId: string; name: string }>;
}) {
  const { projectId, name } = await params;
  return sandboxSectionPage(projectId, name, "pull-requests");
}
