import { getConfig } from "@/config";
import {
  type EntitlementsPort,
  indexedKeepWorking,
  indexedLimitMessage,
  type OrgLimitView,
  type PlanLimits,
} from "@/lib/contracts/entitlements";

export const OSS_PLAN_ID = "oss";

/**
 * No plans in the open-source edition: every cap here is unlimited. The two Agent health knobs that
 * are windows rather than caps keep the widest Cloud values so the pages slice the same way. The
 * one cap that is not here, `maxIndexedPropertiesPerProject`, is a setting of the deployment.
 */
export const OSS_LIMITS: PlanLimits = Object.freeze({
  maxProjects: Number.POSITIVE_INFINITY,
  maxSkillsPerProject: Number.POSITIVE_INFINITY,
  maxMembers: Number.POSITIVE_INFINITY,
  monthlyEventLimit: Number.POSITIVE_INFINITY,
  embeddingMonthlyAllowanceUsd: Number.POSITIVE_INFINITY,
  matchQualityRunsPerMonth: Number.POSITIVE_INFINITY,
  agentHealthSignalsShown: Number.POSITIVE_INFINITY,
  agentHealthEvidenceTurns: 6,
  agentHealthWindowDays: 90,
  toolPickerMonthlyAllowanceUsd: Number.POSITIVE_INFINITY,
});

/** The environment variable of `ingest.maxIndexedPropertiesPerProject`. */
const INDEXED_PROPERTIES_VARIABLE = "MAX_INDEXED_PROPERTIES_PER_PROJECT";

/** Overrides win: an operator may set a limit on purpose through `limit_overrides`. */
function limitsFor(org: OrgLimitView): PlanLimits {
  return {
    ...OSS_LIMITS,
    maxIndexedPropertiesPerProject: getConfig().ingest.maxIndexedPropertiesPerProject,
    ...org.limitOverrides,
  };
}

export const ossEntitlements: EntitlementsPort = {
  // A self-hosted deployment has no agent usage limit (ADR-0016); metering stays on.
  async checkAgentBudget() {
    return { allowed: true };
  },
  planId() {
    return OSS_PLAN_ID;
  },
  getLimits(org) {
    return limitsFor(org);
  },
  checkQuota(org, key, currentCount) {
    const limit = limitsFor(org)[key];
    if (currentCount < limit) return { ok: true };
    return {
      ok: false,
      plan: OSS_PLAN_ID,
      limit,
      message: `This workspace is limited to ${limit} ${key.replace(/^max/, "").toLowerCase()}.`,
    };
  },
  checkMeteredFeature(org, key, used, noun) {
    const limit = limitsFor(org)[key];
    if (limit <= 0) {
      return {
        ok: false,
        reason: "not_on_plan",
        plan: OSS_PLAN_ID,
        message: `${noun} is turned off for this workspace.`,
      };
    }
    if (used >= limit) {
      return {
        ok: false,
        reason: "exhausted",
        plan: OSS_PLAN_ID,
        limit,
        message: `All ${limit} ${noun.toLowerCase()} runs for this period are used.`,
      };
    }
    return {
      ok: true,
      limit,
      used,
      remaining: limit === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : limit - used,
    };
  },
  // Only the operator can give more room: the notice names what to raise.
  limitNotice(org, key, { limit, used }) {
    const overridden = org.limitOverrides?.[key] !== undefined;
    const raise = `ask an admin of the deployment to raise ${
      overridden ? `${key} in this organization's limit_overrides` : INDEXED_PROPERTIES_VARIABLE
    }`;
    if (limit > 0) return { message: indexedLimitMessage({ limit, used }, raise), action: null };
    const where = overridden ? "for this organization" : "in this deployment";
    return {
      message: `Indexing your own trace properties is turned off ${where}.${indexedKeepWorking(used)} To turn it on, ${raise}.`,
      action: null,
    };
  },
  // No event cap in the open-source edition, and no counter: an operator's `monthlyEventLimit`
  // override has nothing to compare against, so it is accepted and ignored.
  async checkEventQuota() {
    return { ok: true };
  },
  async recordEventUsage() {},
};
