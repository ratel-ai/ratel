import { permanentRedirect } from "next/navigation";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/** No teasers (DESIGN.md, Information architecture): an old link lands on the Catalog. */
export default async function FactsCatalogPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  permanentRedirect(`/project/${encodeURIComponent(projectId)}/catalogs`);
}
