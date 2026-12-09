import { datasetsPage } from "../evals-pages";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Datasets" };

/** The datasets of the project, a filter, and "New dataset". */
export default async function DatasetsPage({ params }: { params: Promise<{ projectId: string }> }) {
  return datasetsPage((await params).projectId);
}
