import type { AgentOverride, AgentOverrideChange, OverrideRejection } from "../domain/overrides";
import type {
  AgentActivity,
  AgentDetail,
  AgentHandoff,
  AgentList,
  AgentReadOptions,
  AgentWindow,
} from "../domain/types";

/**
 * The read port of the Agents page. Every read is scoped to one project and
 * bounded by a window, and applies the project's agent overrides (RC-776).
 */
export interface AgentStore {
  /**
   * `listAgents`, `listHandoffs` and the runs per day in one scan of the window's spans. A page
   * that shows more than one of them reads this, not each of them.
   */
  readActivity(
    projectId: string,
    window: AgentWindow,
    options?: AgentReadOptions,
  ): Promise<AgentActivity>;
  /** The project's agents in the window, busiest first; hidden ones only with `showHidden`. */
  listAgents(
    projectId: string,
    window: AgentWindow,
    options?: AgentReadOptions,
  ): Promise<AgentList>;
  /** Every environment of the window's traces with an agent; the window's `environment` is ignored. */
  listAgentEnvironments(projectId: string, window: AgentWindow): Promise<string[]>;
  /** One agent's stats, tools, MCP servers and handoffs; a merged key reads as its target; null with no span in the window. */
  getAgent(projectId: string, key: string, window: AgentWindow): Promise<AgentDetail | null>;
  /** Every handoff between two agents in the window, busiest first; none with a hidden agent unless `showHidden`. */
  listHandoffs(
    projectId: string,
    window: AgentWindow,
    options?: AgentReadOptions,
  ): Promise<AgentHandoff[]>;
  /** Of these projects, the ones with multi-agent data since `now` less `AGENTS_NAV_WINDOW_DAYS`. */
  projectsWithAgents(projectIds: readonly string[], now: Date): Promise<string[]>;
  /** The project's overrides. */
  listOverrides(projectId: string): Promise<AgentOverride[]>;
}

/** The write port of agent overrides. */
export interface AgentOverrideStore {
  /**
   * Applies one change to one agent's override, checked against the project's
   * other overrides in the same transaction. An override that changes nothing
   * is deleted.
   */
  changeOverride(
    projectId: string,
    change: AgentOverrideChange,
    actor: string,
  ): Promise<{ ok: true; override: AgentOverride } | { ok: false; reason: OverrideRejection }>;
}

/**
 * The rows behind `readActivity`, keys after merges and before names and hidden flags: the list
 * (at most 200 agents, busiest first), the handoffs (at most 500), the runs per agent and window
 * day, and every environment of the window's traces with an agent. Postgres or ClickHouse reads
 * them (RTL-17); the store decorates them the same way.
 */
export interface AgentActivityRows {
  agents: AgentStatsRow[];
  handoffs: AgentHandoffRow[];
  daily: { key: string; day: number | string; count: number | string }[];
  environments: string[];
}

export interface AgentStatsRow {
  workflow?: boolean;
  key: string;
  calls: number | string;
  errors: number | string;
  cost_usd: number | string | null;
  p95_ms: number | string | null;
  first_seen_at: Date | string;
  last_seen_at: Date | string;
}

export interface AgentHandoffRow {
  from_key: string;
  to_key: string;
  count: number | string;
}

/** Reads the activity rows of one project's window, with the project's merges (source → target). */
export type AgentActivitySource = (
  projectId: string,
  window: AgentWindow,
  merges: ReadonlyMap<string, string>,
) => Promise<AgentActivityRows>;
