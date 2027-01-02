/**
 * What an organization may have and use. The open-source edition has no plans and answers
 * "unlimited", except where the deployment sets a limit; the Cloud edition answers from its billing tables. Pure and synchronous on
 * purpose, except the event counter: callers hold the organization row already and decide
 * inline (a creation path, a page slice), and the Cloud side keeps the plan columns on the row
 * it is handed. The two event-quota operations are async because the counting edition reads
 * and writes a table for them.
 */
export interface PlanLimits {
  maxProjects: number;
  maxSkillsPerProject: number;
  maxMembers: number;
  monthlyEventLimit: number;
  embeddingMonthlyAllowanceUsd: number;
  matchQualityRunsPerMonth: number;
  agentHealthSignalsShown: number;
  agentHealthEvidenceTurns: number;
  agentHealthWindowDays: number;
  toolPickerMonthlyAllowanceUsd: number;
  /**
   * How many trace properties of its own (not standard ones) a project may index (RTL-395). The
   * only cap: core adds none. Zero: none can be indexed. Optional so an edition built against an
   * older core still type-checks; absent, it reads as zero.
   */
  maxIndexedPropertiesPerProject?: number;
  /**
   * The days of history that the Traces pages open. Absent or infinite: no limit. The page of one
   * trace, the API, MCP and RQL keep the full history.
   */
  traceHistoryDays?: number;
}

/**
 * The organization as the port sees it: its id and any per-organization overrides, plus
 * whatever else the row carries (the Cloud adapter reads its plan columns from there).
 */
export type OrgLimitView = {
  id: string;
  limitOverrides?: Partial<PlanLimits> | null;
} & Record<string, unknown>;

/** Countable resources with a creation cap. */
export type QuotaKey = "maxProjects" | "maxSkillsPerProject" | "maxMembers";

/** Per-period allowances, as opposed to caps on what may exist. */
export type MeteredFeatureKey = "matchQualityRunsPerMonth";

export type QuotaResult =
  | { ok: true }
  | { ok: false; plan: string; limit: number; message: string };

export type FeatureAccess =
  | { ok: true; limit: number; used: number; remaining: number }
  | { ok: false; reason: "not_on_plan"; plan: string; message: string }
  | { ok: false; reason: "exhausted"; plan: string; limit: number; message: string };

/** A limit whose notice the edition writes. */
export type LimitNoticeKey = "maxIndexedPropertiesPerProject";

/** What a person is told when a limit stops them: what they can do next, and the link to it. */
export type LimitNotice = { message: string; action: { label: string; href: string } | null };

/**
 * The answer to "may this organization accept more events this period?", asked before an ingest
 * write. `used` and `limit` let the caller report how far over the cap the organization is.
 */
export type EventQuotaResult =
  | { ok: true }
  | { ok: false; plan: string; limit: number; used: number; message: string };

/**
 * An organization's plan and subscription state as the console and the MCP server report it.
 * Only an edition that sells plans has one.
 */
export type PlanSummary = {
  /** The plan identifier, as `planId` answers it. */
  id: string;
  /** Its display name ("Plus"). */
  name: string;
  /** Whether the plan is a paid one. */
  paid: boolean;
  /** The billing provider's subscription status, null with no subscription. */
  subscriptionStatus: string | null;
  /** Paid, with a failed renewal still being retried. */
  pastDue: boolean;
  /** End of the current paid period (ISO 8601), null when unknown. */
  currentPeriodEnd: string | null;
  /** Whether the organization picks and changes its own plan; false when it is set by hand. */
  selfServeBilling: boolean;
};

/** The plan table of an edition that sells plans. */
export type PlanCatalog = {
  /** The organization's plan and subscription state. */
  summary(org: OrgLimitView): PlanSummary;
  /** The cheapest plan whose Agent health window reaches `days`: its id. */
  withAgentHealthWindow(days: number): string;
  /**
   * The cheapest plan that shows every Agent health issue with its example turns: its id. The
   * locks on hidden issues and examples name it ("Example turns are on Plus."). Optional so an
   * edition built against an older core still type-checks; without it the locks name no plan.
   */
  withFullAgentHealth?(): string;
  /** A plan's display name, by id. */
  name(planId: string): string;
};

/** Who an agent's model call is billed to (ADR-0016): the organization, and the person if any. */
export type AgentBudgetRequest = {
  organizationId: string;
  /** The person who started the work; null for the agent's own work, which counts to the organization only. */
  userId: string | null;
  /**
   * The worst-case cost in USD of the model call about to start: a cap refuses it when it may pass
   * the budget, so no cap is ever passed. Absent when the caller only reads the limit's state.
   */
  reserveUsd?: number;
};

/** The cap an answer is about: the organization's, or the person's across their organizations. */
export type AgentBudgetCap = "organization" | "user";

/**
 * Whether an agent may make one more model call. Allowed may carry a warning near a cap; refused
 * names the cap that is full and when it resets, so the console can offer the right upgrade.
 */
export type AgentBudgetAnswer =
  | {
      allowed: true;
      warning?: { cap: AgentBudgetCap; usedShare: number; resetsAt: string | null };
    }
  | {
      allowed: false;
      cap: AgentBudgetCap;
      resetsAt: string | null;
      message: string;
      /** The budget could not be read, so the call is refused: no cap is known to be full. */
      unchecked?: true;
    };

export type EntitlementsPort = {
  /**
   * The edition's plans, when it sells them. Absent in the open-source edition: no plan is
   * named, no billing is self-serve, and the quota tool carries no plan block.
   */
  plans?: PlanCatalog;
  /** A short plan identifier for display and analytics (`"oss"`, `"free"`, `"pro"`, ...). */
  planId(org: OrgLimitView): string;
  getLimits(org: OrgLimitView): PlanLimits;
  /** Whether creating one more `key` is allowed given the current count. */
  checkQuota(org: OrgLimitView, key: QuotaKey, currentCount: number): QuotaResult;
  /** Whether a metered feature is on the plan and has budget left this period. */
  checkMeteredFeature(
    org: OrgLimitView,
    key: MeteredFeatureKey,
    used: number,
    noun: string,
  ): FeatureAccess;
  /**
   * The notice of a limit that is reached, passed (it was lowered) or 0. Core shows it wherever the
   * limit stops a person, before and after the try, and adds nothing about plans or settings.
   * Optional so an edition built against an older core still type-checks; absent, core says only
   * the count and the limit.
   */
  limitNotice?(
    org: OrgLimitView,
    key: LimitNoticeKey,
    state: { limit: number; used: number },
  ): LimitNotice;
  /**
   * Before an ingest write: whether the organization may accept more events in the current
   * period. Async, unlike the operations above, because an edition that counts keeps the counter
   * in a table (and resets an elapsed period here). The open-source edition has no cap.
   */
  checkEventQuota(org: OrgLimitView): Promise<EventQuotaResult>;
  /**
   * After an ingest write: count the events actually stored, which is only known then. Two
   * operations rather than one so a batch partly rejected by validation is never over-counted.
   * Best-effort: an implementation must never throw into the caller, and the ingest result never
   * depends on it. `stored` may be 0 (nothing to count; the caller may skip the call, as upstream
   * does, or make it) and is never negative.
   */
  recordEventUsage(org: OrgLimitView, stored: number): Promise<void>;
  /**
   * Before each agent model call: whether the caps that apply leave room. The core keeps no limit
   * logic: the open-source edition always allows (a self-hosted deployment has no usage limit),
   * and an edition with plans answers from its own usage windows. Optional so an edition built
   * against an older core still type-checks; absent, every call is allowed.
   */
  checkAgentBudget?(request: AgentBudgetRequest): Promise<AgentBudgetAnswer>;
};

/**
 * The count and the limit of a reached limit above 0, and what makes room: to stop some, or
 * `otherWay` ("ask ..."). Past the limit (it was lowered) it says that the indexed ones keep working.
 */
export function indexedLimitMessage(
  { limit, used }: { limit: number; used: number },
  otherWay?: string,
): string {
  const over = used > limit;
  const properties = used === 1 ? "trace property" : "trace properties";
  return [
    `This project indexes ${used} ${properties} of its own, and the limit is ${limit}.`,
    ...(over ? ["They keep working."] : []),
    `Stop ${over ? used - limit + 1 : "one"} to index another${otherWay ? `, or ${otherWay}` : ""}.`,
  ].join(" ");
}

/** What a limit of 0 leaves as it is; nothing to say when none is indexed. */
export function indexedKeepWorking(used: number): string {
  return used > 0 ? " The ones already indexed keep working." : "";
}
