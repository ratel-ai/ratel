import { evalPage } from "../../evals-pages";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Eval" };

/** One eval: its definition, how each scorer moved, and its runs. */
export default async function EvalPage({
  params,
}: {
  params: Promise<{ projectId: string; evalId: string }>;
}) {
  const { projectId, evalId } = await params;
  return evalPage(projectId, evalId);
}
