import { runPage } from "../../../../evals-pages";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Eval run" };

/**
 * One run of an eval: its rows, the output and each scorer, the variants side by side.
 * `?against=<run>` compares it with another run of the eval.
 */
export default async function RunPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string; evalId: string; runId: string }>;
  searchParams: Promise<{ against?: string | string[] }>;
}) {
  const [{ projectId, evalId, runId }, { against }] = await Promise.all([params, searchParams]);
  return runPage(projectId, evalId, runId, typeof against === "string" ? against : null);
}
