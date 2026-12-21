import { DashboardsListView } from "@/components/console/dashboards/DashboardsListView";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { askConfigured } from "@/lib/views/ask/model";
import { readDashboards } from "./reads";

/** The project's dashboards: the body `page.tsx` shows under its header. */
export async function DashboardsList({ projectId }: { projectId: string }) {
  const read = await readDashboards(projectId);
  if (!read)
    return (
      <DatabaseUnavailableNotice>
        Dashboards become available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  const { scope, restricted, dashboards } = read;
  return (
    <DashboardsListView
      projectId={scope.project.id}
      now={new Date().toISOString()}
      // A support session may not ask for a draft.
      ask={askConfigured() && !restricted}
      dashboards={dashboards.map(({ id, name, widgetCount, updatedAt, updatedByName }) => ({
        id,
        name,
        widgets: widgetCount,
        updatedAt: updatedAt.toISOString(),
        updatedBy: updatedByName,
      }))}
    />
  );
}
