import { type PiiSettings, parsePiiSettings } from "@/lib/ingest/pii/settings";

export interface PiiActionDeps {
  findProjectScope(projectId: string): Promise<{
    project: { id: string };
    organization: { id: string };
    user: { externalId: string };
    role: string | null;
  } | null>;
  /** An admin support session may look but not change. */
  isRestricted(): Promise<boolean>;
  /** The `piiRedaction` switch for the project. */
  available(projectId: string, organizationId: string): Promise<boolean>;
  save(projectId: string, settings: PiiSettings, updatedBy: string): Promise<void>;
  /** The change, for product analytics: who made it, and whether redaction is on after it. */
  observe(fields: {
    project_id: string;
    organization_id: string;
    /** The admin who saved, as the identity provider names them. */
    external_id: string;
    field: "pii_redaction";
    enabled: boolean;
  }): Promise<void>;
}

/** Change what a project redacts: an admin, outside a support session. Data received from then on. */
export async function changePiiSettings(
  projectId: string,
  raw: unknown,
  deps: PiiActionDeps,
): Promise<{ ok: true; settings: PiiSettings } | { ok: false; error: string }> {
  const scope = await deps.findProjectScope(projectId);
  if (scope?.role !== "admin")
    return { ok: false, error: "Only organization admins can change PII Redaction." };
  if (await deps.isRestricted())
    return { ok: false, error: "A support session cannot change settings." };
  if (!(await deps.available(scope.project.id, scope.organization.id)))
    return { ok: false, error: "PII Redaction is not available for this project." };
  const parsed = parsePiiSettings(raw);
  if (!parsed.ok) return parsed;
  await deps.save(scope.project.id, parsed.settings, scope.user.externalId);
  await deps.observe({
    project_id: scope.project.id,
    organization_id: scope.organization.id,
    external_id: scope.user.externalId,
    field: "pii_redaction",
    enabled: parsed.settings.enabled,
  });
  return parsed;
}
