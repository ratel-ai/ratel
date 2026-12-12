/**
 * Naming the workspace with its first project (the onboarding's naming step). Absent in the
 * open-source edition, whose one organization is named by `RATEL_ORG_NAME`, so the step never
 * asks. With it, the edition says when a person names the workspace and renames it as its own
 * settings do.
 */
export type WorkspaceNamePort = {
  /**
   * The name to prefill when this person names the workspace, or null when they are not asked:
   * they did not make it, or it already has a name of its own. The core asks only an admin of a
   * workspace with no project of its own (`lib/console/onboarding/workspace-name.ts`).
   */
  proposal(input: { organizationId: string; externalId: string }): Promise<string | null>;
  /** Renames the workspace with the settings' rules and refusals (an admin only). */
  rename(input: {
    organizationId: string;
    name: string;
    externalId: string;
  }): Promise<{ ok: true } | { ok: false; error: string }>;
};
