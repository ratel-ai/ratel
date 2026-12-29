import { type SQL, sql } from "drizzle-orm";
import { LONG_JOB_KINDS } from "@/lib/jobs/kinds";
import type { JobKind } from "@/lib/jobs/runner";

/**
 * How the queue treats each job kind (RC-212): which tier it is claimed in,
 * and how long it is expected to run.
 *
 * Tiers, claimed lowest first (fairness across projects still applies within
 * a tier, see claimNextQueuedJob):
 * - 0, someone is waiting on the page: a simulation, a What-if step, an eval
 *   set refresh, a fix draft;
 * - 1, fresh data: the chain that turns new runs into readings (turns,
 *   signals, task names and scores, intents, the graph fold) and a match
 *   quality run, which a person can also start by hand;
 * - 2, sweeps that can wait: tool reading, drafted tools, query categories.
 * Imports and image builds have their own lanes in the worker and are not ranked there.
 */
export const JOB_TIER: Record<JobKind, 0 | 1 | 2> = {
  simulate_fix_eval: 0,
  simulate_task_eval: 0,
  what_if_step: 0,
  run_eval_set: 0,
  simulate_eval_set: 0,
  refresh_task_eval_set: 0,
  draft_fix: 0,
  // A member waits on the answer in the Agent tab.
  agent_run: 0,
  build_trace_turns: 1,
  compute_trace_signals: 1,
  label_workflows: 1,
  score_tasks: 1,
  assign_topics: 1,
  cluster_intents: 1,
  fold_intent_graph: 1,
  match_quality_run: 1,
  run_import: 1,
  // Last where there is no worker: a build can take many minutes, for one project.
  sandbox_image_build: 2,
  fill_trace_properties: 1,
  // A person who just linked a repository waits for its agents.
  repository_detect: 1,
  // A developer waits for the PR comment.
  repository_before_after: 1,
  // A build of a simulated sandbox: many minutes, nobody waits on the page.
  repository_sandbox_build: 2,
  explore_tool_usage: 2,
  // A model reads runs and the stored session issues: what it proves shows later, nobody waits.
  judge_session_issues: 2,
  craft_tools: 2,
  categorize_queries: 2,
  // RTL-2302: a fix that became ready opens its card; no model call, a few reads.
  reconcile_fix_requests: 1,
  propose_prompt_edits: 2,
  // Many short steps over hours: nobody waits on the page for one.
  advance_harness_run: 2,
};

/**
 * Expected run time per kind. Past it the runner logs `job_over_budget`
 * (alerted on in Datadog), so a kind that grows slower is seen before it
 * starves the queue. Soft on purpose: a handler cannot be stopped midway
 * without losing its writes, so the hard limits stay the pool's statement
 * timeout (lib/db/pool.ts) and the reaper, which re-queues a job whose
 * worker died (STALE_JOB_MS).
 */
export const JOB_BUDGET_MS: Record<JobKind, number> = {
  build_trace_turns: 60_000,
  compute_trace_signals: 6 * 60_000,
  label_workflows: 3 * 60_000,
  score_tasks: 2 * 60_000,
  assign_topics: 5 * 60_000,
  cluster_intents: 3 * 60_000,
  fold_intent_graph: 2 * 60_000,
  match_quality_run: 8 * 60_000,
  run_import: 30 * 60_000,
  sandbox_image_build: 15 * 60_000,
  fill_trace_properties: 10 * 60_000,
  repository_detect: 5 * 60_000,
  repository_before_after: 2 * 60_000,
  repository_sandbox_build: 30 * 60_000,
  explore_tool_usage: 3 * 60_000,
  // Up to ten model calls in a row, each with six sessions read.
  judge_session_issues: 5 * 60_000,
  craft_tools: 3 * 60_000,
  categorize_queries: 3 * 60_000,
  simulate_fix_eval: 5 * 60_000,
  simulate_task_eval: 5 * 60_000,
  what_if_step: 3 * 60_000,
  run_eval_set: 5 * 60_000,
  simulate_eval_set: 5 * 60_000,
  refresh_task_eval_set: 2 * 60_000,
  draft_fix: 2 * 60_000,
  agent_run: 5 * 60_000,
  reconcile_fix_requests: 2 * 60_000,
  propose_prompt_edits: 3 * 60_000,
  // One step after another for two minutes, and the last one ends its model call.
  advance_harness_run: 5 * 60_000,
};

/** A kind's tier; an unknown kind (a newer deploy's) waits with the sweeps. */
export function jobTier(kind: string): 0 | 1 | 2 {
  return (JOB_TIER as Record<string, 0 | 1 | 2>)[kind] ?? 2;
}

export function jobBudgetMs(kind: string): number {
  return (JOB_BUDGET_MS as Record<string, number>)[kind] ?? 5 * 60_000;
}

/**
 * The kinds whose wait is queue lag: tiers 0 and 1. Tier 2 waits behind them on
 * purpose, and an import waits for its own lane.
 */
export const QUEUE_LAG_KINDS: readonly string[] = (Object.keys(JOB_TIER) as JobKind[]).filter(
  (kind) => JOB_TIER[kind] < 2 && !(LONG_JOB_KINDS as readonly string[]).includes(kind),
);

/** The tier as a SQL expression over a jobs row's `kind`, for the claim's order. */
export function jobTierSql(kindColumn: SQL): SQL {
  const tiers = Object.entries(JOB_TIER).filter(([, tier]) => tier !== 2);
  return sql`(case ${kindColumn} ${sql.join(
    tiers.map(([kind, tier]) => sql`when ${kind} then ${sql.raw(String(tier))}`),
    sql` `,
  )} else 2 end)`;
}
