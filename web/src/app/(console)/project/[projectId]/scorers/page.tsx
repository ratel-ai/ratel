import { redirect } from "next/navigation";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { dashboardsHref } from "@/lib/views/dashboards/links";
import { resolveScorersPage } from "./context";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/** No page lists scorers: each is picked where it is used. An old link to the list opens Dashboards. */
export default async function ScorersPage({ params }: { params: Promise<{ projectId: string }> }) {
  const page = await resolveScorersPage((await params).projectId);
  if (!page)
    return (
      <DatabaseUnavailable title="Scorers">
        Scorers need a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailable>
    );
  redirect(dashboardsHref(page.projectId));
}
