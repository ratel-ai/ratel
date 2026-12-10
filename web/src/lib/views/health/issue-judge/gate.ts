import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";
import type { Organization } from "@/lib/platform/organizations";

/**
 * Whether a model reads the stored session issues (`sessionIssueJudge`, `FF_SESSION_ISSUE_JUDGE`),
 * for the PROJECT's organization. Off by default, and off when the switch cannot be read: no job is
 * queued and no model is called then.
 */
export const SESSION_ISSUE_JUDGE_FLAG = "sessionIssueJudge" as const;

export async function sessionIssueJudgeEnabled(
  organization: Pick<Organization, "id"> | null | undefined,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  if (!organization?.id) return false;
  try {
    return await featureEnabled(
      SESSION_ISSUE_JUDGE_FLAG,
      { organizationId: organization.id },
      deps,
    );
  } catch {
    return false;
  }
}
