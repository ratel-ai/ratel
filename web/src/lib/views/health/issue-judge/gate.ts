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

/**
 * Whether a model reads runs with the four fixed questions (`sessionIssueReads`,
 * `FF_SESSION_ISSUE_READS`), for the PROJECT's organization. Off by default, and off when the
 * switch cannot be read: no question is asked and no row is stored then.
 */
export const SESSION_ISSUE_READS_FLAG = "sessionIssueReads" as const;

export async function sessionIssueReadsEnabled(
  organization: Pick<Organization, "id"> | null | undefined,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  if (!organization?.id) return false;
  try {
    return await featureEnabled(
      SESSION_ISSUE_READS_FLAG,
      { organizationId: organization.id },
      deps,
    );
  } catch {
    return false;
  }
}

/**
 * Whether Ratel's Project Agent investigates the stored issues (`sessionIssueAgent`,
 * `FF_SESSION_ISSUE_AGENT`), for the PROJECT's organization. Off by default, and off when the
 * switch cannot be read. It works only where `agents` is on too: the agents layer answers that.
 */
export const SESSION_ISSUE_AGENT_FLAG = "sessionIssueAgent" as const;

export async function sessionIssueAgentEnabled(
  organization: Pick<Organization, "id"> | null | undefined,
  deps: Partial<FeatureFlagDeps> = {},
): Promise<boolean> {
  if (!organization?.id) return false;
  try {
    return await featureEnabled(
      SESSION_ISSUE_AGENT_FLAG,
      { organizationId: organization.id },
      deps,
    );
  } catch {
    return false;
  }
}
