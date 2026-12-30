import type { ReactNode } from "react";
import ProjectLayout from "@/app/(console)/project/[projectId]/layout";
import { readSentimentScope } from "./sentiment-scope";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * Sentiment analysis, behind `sentimentAnalysis`, under the shared console shell so a navigation
 * to or from it keeps the sidebar mounted. With the switch off for the project's organization the
 * page is the console's not-found page, its header never drawn; the shell has already streamed, so
 * the status stays 200 and the page carries `noindex` (ADR 0023).
 */
export default async function SentimentGateLayout(props: {
  children: ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await props.params;
  await readSentimentScope(projectId);
  return ProjectLayout(props);
}
