import { PageBody } from "@ratel/design-system/page-header";
import type { ProjectScope } from "@/lib/console/scope/project-scope";
import { DEFAULT_PII_SETTINGS } from "@/lib/ingest/pii/settings";
import { loadPiiSettings } from "@/lib/ingest/pii/store";
import { PiiRedactionForm } from "./PiiRedactionForm";

/** Settings > Privacy: the project's PII Redaction choice. Its salt stays on the server. */
export async function PiiRedactionSection({
  scope: { project, role },
}: {
  scope: Pick<ProjectScope, "project" | "role">;
}) {
  const stored = await loadPiiSettings(project.id);
  const { enabled, preset, overrides, maskStyle, rules } = stored ?? DEFAULT_PII_SETTINGS;
  return (
    <PageBody className="*:min-w-0">
      <PiiRedactionForm
        projectId={project.id}
        initial={{ enabled, preset, overrides, maskStyle, rules }}
        canChange={role === "admin"}
      />
    </PageBody>
  );
}
