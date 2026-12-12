import { permanentRedirect } from "next/navigation";
import { projectSettingsRoot, withQuery } from "@/lib/console/settings/tabs";
import type { RuntimeEventsSearchParams } from "@/lib/ingest/runtime-events/view";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * Runtime events moved to Settings > Developer as SDK events. Gated like that
 * page; a link keeps its filters and the event it opened.
 */
export default async function RuntimeEventsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<RuntimeEventsSearchParams>;
}) {
  const [{ projectId }, search] = await Promise.all([params, searchParams]);
  permanentRedirect(withQuery(`${projectSettingsRoot(projectId)}/developer`, { ...search }));
}
