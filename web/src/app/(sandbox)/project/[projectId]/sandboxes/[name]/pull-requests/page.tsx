import { sandboxSectionPage } from "../../sandbox-pages";

export const dynamic = "force-dynamic";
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
