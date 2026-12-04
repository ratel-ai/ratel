"use server";

import { revalidatePath } from "next/cache";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { projectProfilesOn } from "@/lib/platform/project-profiles-flag";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { reportServerException, trackProductEvent } from "@/lib/platform/telemetry";
import { changeProjectProfile } from "@/lib/readings/trace-signals/profile-actions";
import { saveProfileOverride } from "@/lib/readings/trace-signals/profile-store";

const logger = getLogger("settings/profile");

/** The project's kind over its detection (RTL-410), by an admin. */
export async function saveProjectProfileAction(
  projectId: string,
  raw: unknown,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isDbConfigured()) return { ok: false, error: "No database is connected." };
  try {
    const result = await changeProjectProfile(projectId, raw, {
      findProjectScope: (id) => findProjectScope(id),
      enabled: (id, organizationId) => projectProfilesOn({ projectId: id, organizationId }),
      isRestricted: isRestrictedBySupportSession,
      save: (id, override) => saveProfileOverride(id, override),
      observe: async ({ project_id, organization_id, field }) => {
        const scope = await findProjectScope(project_id);
        await trackProductEvent(
          "project_settings_updated",
          {
            externalId: scope?.user.externalId ?? "",
            orgId: organization_id,
            projectId: project_id,
          },
          { field },
        );
        // The profile changes how Agent health, Traces and Session replay read.
        revalidatePath(`/project/${project_id}`, "layout");
      },
    });
    return result.ok ? { ok: true } : result;
  } catch (err) {
    logger.error({ err }, "project profile save failed");
    reportServerException(err, "system:settings", { operation: "project_profile" });
    return { ok: false, error: "Could not save. Try again." };
  }
}
