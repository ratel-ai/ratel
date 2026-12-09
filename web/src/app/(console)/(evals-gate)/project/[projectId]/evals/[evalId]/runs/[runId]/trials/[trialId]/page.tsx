import { trialPage } from "../../../../../../evals-pages";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Eval trial" };

/** One trial next to the baseline trial: output, tools, scorer reasons, trace and session replay. */
export default async function TrialPage({
  params,
}: {
  params: Promise<{ projectId: string; evalId: string; runId: string; trialId: string }>;
}) {
  const { projectId, evalId, runId, trialId } = await params;
  return trialPage(projectId, evalId, runId, trialId);
}
