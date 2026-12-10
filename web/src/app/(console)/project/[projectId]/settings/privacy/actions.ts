"use server";

import { revalidatePath } from "next/cache";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { changePiiSettings } from "@/lib/ingest/pii/actions";
import { savePiiSettings } from "@/lib/ingest/pii/store";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { piiRedactionOn } from "@/lib/platform/pii-redaction-flag";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { reportServerException, trackProductEvent } from "@/lib/platform/telemetry";

const logger = getLogger("settings/privacy");

/** What a project redacts, changed by an admin. Ingest reads it within a minute. */
export async function savePiiSettingsAction(
  projectId: string,
  raw: unknown,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isDbConfigured()) return { ok: false, error: "No database is connected." };
  try {
    const result = await changePiiSettings(projectId, raw, {
      findProjectScope: (id) => findProjectScope(id),
      isRestricted: isRestrictedBySupportSession,
      available: (id, organizationId) => piiRedactionOn({ projectId: id, organizationId }),
      save: (id, settings, updatedBy) => savePiiSettings(id, settings, updatedBy),
      observe: ({ project_id, organization_id, external_id, field, enabled }) =>
        trackProductEvent(
          "project_settings_updated",
          { externalId: external_id, orgId: organization_id, projectId: project_id },
          { field, enabled },
        ),
    });
    if (!result.ok) return result;
    revalidatePath(`/project/${projectId}/settings/privacy`);
    return { ok: true };
  } catch (err) {
    logger.error({ err }, "pii redaction settings save failed");
    reportServerException(err, "system:settings", { operation: "pii_redaction" });
    return { ok: false, error: "Could not save. Try again." };
  }
}
