import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { loadProjectSources, type ProjectSources } from "@/lib/views/sources/queries";

const NONE: ProjectSources = { agents: [], mcpServers: [] };

/** The picker's sources for a page: a failed read lists none, so the picker hides, not the page. */
export function loadPickerSources(projectId: string): Promise<ProjectSources> {
  return loadOrFallback({
    operation: "source_picker_sources",
    distinctId: `project:${projectId}`,
    fallback: NONE,
    load: () =>
      withStatementTimeout((db) => loadProjectSources(projectId, db), {
        operation: "source_picker_sources",
      }),
  });
}
