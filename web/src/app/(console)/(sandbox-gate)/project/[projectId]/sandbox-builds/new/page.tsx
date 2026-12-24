import { redirect } from "next/navigation";
import { wizardHref } from "@/lib/console/sandboxes/create-wizard";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/** The wizard starts at the list of the agents and the MCP servers. */
export default async function NewSandboxPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  redirect(wizardHref((await params).projectId, "agent"));
}
