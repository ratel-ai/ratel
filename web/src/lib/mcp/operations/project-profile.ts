import { z } from "zod";
import { projectSettingsRoot } from "@/lib/console/settings/tabs";
import { isProjectBound, type McpAuthContext } from "@/lib/mcp/auth";
import { McpOperationError } from "@/lib/mcp/errors";
import { mcpActor, mcpEventContext } from "@/lib/mcp/operations/loop/tasks";
import { callerRole, refusal } from "@/lib/mcp/operations/monitoring/deps";
import { projectScoped } from "@/lib/mcp/operations/params";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";
import { getDb } from "@/lib/platform/db/client";
import { projectProfilesOn } from "@/lib/platform/project-profiles-flag";
import { trackServerEvent } from "@/lib/platform/telemetry";
import { changeProjectProfile } from "@/lib/readings/trace-signals/profile-actions";
import {
  loadDetectedProfile,
  loadProfileOverride,
  resolvedProfileFor,
  saveProfileOverride,
} from "@/lib/readings/trace-signals/profile-store";
import {
  CONTENT_KINDS,
  CONTENT_LABEL,
  CONTENT_MEANING,
  type ResolvedProfile,
  WATCH_KINDS,
  WATCH_LABEL,
  WATCH_MEANING,
} from "@/lib/readings/trace-signals/project-profile";
import { detectedLine } from "@/lib/views/project-profile/copy";

/**
 * The project's profile over MCP (RTL-410): what Agent health, Traces and
 * Session replay read the project as, and the kind an admin sets over the
 * detection. The same action as Settings > General > Project kind. Behind
 * `projectProfiles`: off, both refuse as forbidden and read nothing.
 */

export interface ProfileOperationDeps {
  db(): ReturnType<typeof getDb>;
  trackServerEvent: typeof trackServerEvent;
  /** `projectProfiles` for the project and its organization. */
  enabled: (projectId: string, organizationId: string) => Promise<boolean>;
}

export const defaultProfileOperationDeps: ProfileOperationDeps = {
  db: () => getDb(),
  trackServerEvent,
  enabled: (projectId, organizationId) =>
    projectProfilesOn(organizationId ? { projectId, organizationId } : { projectId }),
};

/** Refuses as forbidden while `projectProfiles` is off for the project. */
async function requireProfiles(deps: ProfileOperationDeps, ctx: OperationContext): Promise<void> {
  const { projectId, organizationId } = callerOf(ctx);
  if (!(await deps.enabled(projectId, organizationId))) {
    throw new McpOperationError(
      "forbidden",
      "The project kind is not available for this project.",
      {
        reason: "project_profiles_off",
      },
    );
  }
}

/** Who calls, as stored rows and events name them. */
function callerOf(ctx: OperationContext) {
  return {
    projectId: ctx.projectId,
    organizationId: ctx.organizationId ?? "",
    actor: mcpActor(ctx.auth, ctx.projectId),
  };
}

async function resolved(
  deps: ProfileOperationDeps,
  projectId: string,
): Promise<ResolvedProfile | null> {
  return resolvedProfileFor(projectId, null, {
    // The operations check the flag first (`requireProfiles`).
    enabled: async () => true,
    detected: (id) => loadDetectedProfile(id, deps.db()),
    override: (id) => loadProfileOverride(id, deps.db()),
  });
}

/** The profile as rows: one per axis, its value, the detection and where the value comes from. */
export function profileShown(projectId: string, profile: ResolvedProfile) {
  const detected = profile.detected;
  return {
    summary: detectedLine(profile),
    watchLabel: WATCH_LABEL[profile.watch],
    contentLabel: CONTENT_LABEL[profile.content],
    source: !detected ? "default" : profile.overridden ? "set" : "detected",
    profile,
    rows: [
      {
        key: "watch",
        axis: "Who we watch",
        value: WATCH_LABEL[profile.watch],
        meaning: WATCH_MEANING[profile.watch],
        detected: detected ? WATCH_LABEL[detected.watch] : null,
        source: detected && detected.watch === profile.watch ? "detected" : "set",
      },
      {
        key: "content",
        axis: "What content exists",
        value: CONTENT_LABEL[profile.content],
        meaning: CONTENT_MEANING[profile.content],
        detected: detected ? CONTENT_LABEL[detected.content] : null,
        source: detected && detected.content === profile.content ? "detected" : "set",
      },
    ],
    href: projectSettingsRoot(projectId),
  };
}

export function projectProfileReadOperations(
  deps: ProfileOperationDeps = defaultProfileOperationDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "get_project_profile",
      domain: "observability",
      title: "Get the project kind",
      description:
        "What the project is read as: who we watch (a chat agent, an agent host whose callers are someone else's agents, a tool server, a search gateway or a pipeline) and what content exists (words sent, turned off, none by design, partial), as detected from its traces and as set over the detection. Agent health, Traces and Session replay follow it. set_project_profile changes it.",
      keywords: ["project kind", "project profile", "agent host", "content capture"],
      scope: "project",
      mutates: false,
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        await requireProfiles(deps, ctx);
        const { projectId } = callerOf(ctx);
        const profile = await resolved(deps, projectId);
        if (!profile) throw new McpOperationError("unavailable", "The project kind is unreadable.");
        return {
          data: profileShown(projectId, profile),
          hint: "An organization admin sets it over the detection with set_project_profile.",
        };
      },
    }),
  ];
}

export function projectProfileWriteOperations(
  deps: ProfileOperationDeps = defaultProfileOperationDeps,
): McpOperation[] {
  return [
    defineOperation({
      id: "set_project_profile",
      domain: "writes",
      title: "Set the project kind",
      description:
        "Set what the project is read as over its detection (organization admins only): who we watch and what content exists. Pass null (or leave out) an axis to follow the detection; both null clears the setting. Read it with get_project_profile.",
      keywords: ["set project kind", "override project profile"],
      scope: "project",
      mutates: true,
      params: z.object({
        ...projectScoped,
        watch: z
          .enum(WATCH_KINDS)
          .nullable()
          .optional()
          .describe("Who we watch; null follows the detection."),
        content: z
          .enum(CONTENT_KINDS)
          .nullable()
          .optional()
          .describe("What content exists; null follows the detection."),
      }),
      async execute(ctx, params) {
        await requireProfiles(deps, ctx);
        const { projectId } = callerOf(ctx);
        const result = await changeProjectProfile(
          projectId,
          { watch: params.watch ?? null, content: params.content ?? null },
          {
            findProjectScope: async () => ({
              project: { id: ctx.projectId },
              organization: { id: ctx.organizationId ?? "" },
              role: callerRole(ctx),
            }),
            enabled: (id, organizationId) => deps.enabled(id, organizationId),
            // A support session is a browser's.
            isRestricted: async () => false,
            save: (id, override) => saveProfileOverride(id, override, deps.db()),
            observe: async (fields) => {
              ctx.logger.info({ ...fields, surface: "mcp" }, "project_settings_updated");
              await deps.trackServerEvent("project_settings_updated", mcpEventContext(ctx), {
                ...fields,
                surface: "mcp",
              });
            },
          },
        );
        if (!result.ok) throw refusal(result.error);
        const profile = await resolved(deps, projectId);
        if (!profile) throw new McpOperationError("unavailable", "The project kind is unreadable.");
        return {
          data: profileShown(projectId, profile),
          hint: "Agent health, Traces and Session replay read the project as this kind from now on.",
        };
      },
    }),
  ];
}

/**
 * `projectProfiles` for an MCP caller: whether `get_project_profile` and `set_project_profile`
 * exist. A project key asks for its project; a person's connection for any organization they
 * belong to. A failed decision is off.
 */
export async function projectProfilesForCaller(auth: McpAuthContext): Promise<boolean> {
  try {
    if (isProjectBound(auth)) {
      return await projectProfilesOn({
        projectId: auth.projectId,
        ...(auth.organization ? { organizationId: auth.organization.id } : {}),
      });
    }
    const checks = await Promise.all(
      auth.memberships.map(({ organizationId }) => projectProfilesOn({ organizationId })),
    );
    return checks.some(Boolean);
  } catch {
    return false;
  }
}
