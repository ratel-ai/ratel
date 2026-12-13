import { type FeatureFlagDeps, featureEnabled } from "@/lib/platform/experimental-features";
import type { Organization } from "@/lib/platform/organizations";

/**
 * Whether a model supports the stored session issues (`sessionIssueModel`,
 * `FF_SESSION_ISSUE_MODEL`), for the PROJECT's organization. Off by default, and off when the
 * switch cannot be read: no job is queued and no model is called then. The judge, the reads and
 * the Project Agent all read this one switch; the agent runs where it has its model, and the
 * judge runs elsewhere (`job.ts`).
 */
export const SESSION_ISSUE_MODEL_FLAG = "sessionIssueModel" as const;

export const SESSION_ISSUE_JUDGE_FLAG = SESSION_ISSUE_MODEL_FLAG;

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
 * Whether a model reads runs with the four fixed questions (`sessionIssueModel`), for the
 * PROJECT's organization. Off by default, and off when the
 * switch cannot be read: no question is asked and no row is stored then.
 */
export const SESSION_ISSUE_READS_FLAG = SESSION_ISSUE_MODEL_FLAG;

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
 * Whether Ratel's Project Agent investigates the stored issues (`sessionIssueModel`), for the
 * PROJECT's organization. Off by default, and off when the
 * switch cannot be read. It works only where the agent has its model: the agents layer answers that.
 */
export const SESSION_ISSUE_AGENT_FLAG = SESSION_ISSUE_MODEL_FLAG;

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
