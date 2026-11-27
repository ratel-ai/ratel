import {
  isContentKind,
  isWatchKind,
  type ProfileOverride,
} from "@/lib/readings/trace-signals/project-profile";

/**
 * The one change to a project's profile (RTL-410): an organization admin sets
 * either axis over the detection, or both back to it. The console's server
 * action and MCP's `set_project_profile` both call {@link changeProjectProfile}.
 */

export interface ProfileActionDeps {
  findProjectScope(projectId: string): Promise<{
    project: { id: string };
    organization: { id: string };
    role: string | null;
  } | null>;
  /** The `projectProfiles` flag for the organization. */
  enabled(subject: { organizationId: string; projectId: string }): Promise<boolean>;
  /** An admin support session may look but not change. */
  isRestricted(): Promise<boolean>;
  save(projectId: string, override: ProfileOverride): Promise<void>;
  observe(fields: {
    project_id: string;
    organization_id: string;
    field: "project_profile";
  }): Promise<void>;
}

export type ProfileActionResult =
  | { ok: true; override: ProfileOverride }
  | { ok: false; error: string };

/** An empty string or an absent axis follows the detection. */
const unset = (value: unknown): boolean => value === undefined || value === null || value === "";

/** `{ watch, content }` from the caller, each a known kind or unset. */
export function parseProfileOverride(
  raw: unknown,
): { ok: true; override: ProfileOverride } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return { ok: false, error: "Pass who we watch and what content exists." };
  const { watch, content } = raw as { watch?: unknown; content?: unknown };
  if (!unset(watch) && !isWatchKind(watch))
    return { ok: false, error: "That is not a kind of project for who we watch." };
  if (!unset(content) && !isContentKind(content))
    return { ok: false, error: "That is not a kind of project for what content exists." };
  return {
    ok: true,
    override: {
      watch: isWatchKind(watch) ? watch : null,
      content: isContentKind(content) ? content : null,
    },
  };
}

/** Set the project's profile over its detection: an admin, the flag on, outside a support session. */
export async function changeProjectProfile(
  projectId: string,
  raw: unknown,
  deps: ProfileActionDeps,
): Promise<ProfileActionResult> {
  const scope = await deps.findProjectScope(projectId);
  if (!scope || scope.role !== "admin")
    return { ok: false, error: "Only organization admins can change the project kind." };
  if (!(await deps.enabled({ organizationId: scope.organization.id, projectId: scope.project.id })))
    return { ok: false, error: "Project profiles are off for this project." };
  if (await deps.isRestricted())
    return { ok: false, error: "A support session cannot change settings." };
  const parsed = parseProfileOverride(raw);
  if (!parsed.ok) return parsed;
  await deps.save(scope.project.id, parsed.override);
  await deps.observe({
    project_id: scope.project.id,
    organization_id: scope.organization.id,
    field: "project_profile",
  });
  return parsed;
}
