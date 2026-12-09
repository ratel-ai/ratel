import { notFound } from "next/navigation";
import { ToolsV2Page } from "@/components/console/catalog/CatalogPages";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";
import { getProjectById } from "@/lib/platform/projects/queries";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Tools" };

export default async function ToolsCatalogPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Tools">Tools appear once setup finishes.</DatabaseUnavailable>
    );
  }
  const { projectId } = await params;
  // The project layout already checked the reader may see the project (a member of its organization).
  const project = await getProjectById(projectId);
  if (!project) notFound();
  return <ToolsV2Page project={project} />;
}
