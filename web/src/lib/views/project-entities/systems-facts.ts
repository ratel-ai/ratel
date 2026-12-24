import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/platform/db/client";
import { sandboxNameOf } from "../repositories/source-build/config";
import type { EntityWindow } from "./queries";

/**
 * What the Overview map knows of each system besides its traffic, all from Postgres:
 * - its GitHub repository: an agent key linked to a code agent (`code_agent_links`, its sub-agents
 *   too), whose repository is linked to the project (`project_repositories`);
 * - its eval correctness: the newest completed eval run in the window of the code agent's sandbox
 *   (the builder names a sandbox after its code agent, `sandboxNameOf`), as the share of its scored
 *   trials that passed and the number of cases it ran;
 * - a provider's cost: the cost pipeline of `get_cost_by_day` (`event_metrics` of each priced
 *   model call) by the call's provider. It names no telemetry table, so it reads the same with
 *   ClickHouse as the only store. An agent's cost is in `systems-reads.ts`.
 *
 * Keys are raw: the map applies the merges of the agents.
 */

export interface EvalCorrectness {
  /** Passed trials over scored trials, 0 to 1. */
  correct: number;
  cases: number;
}

export interface SystemFacts {
  /** `owner/name` by agent key. */
  repos: Map<string, string>;
  evals: Map<string, EvalCorrectness>;
  costByProvider: Map<string, number>;
  /** `owner/name` by MCP server key ({@link mcpServerRepos}). */
  serverRepos?: Map<string, string>;
  /** By MCP server key ({@link mcpServerEvals}). */
  serverEvals?: Map<string, EvalCorrectness>;
}

export type SystemFactsSource = (projectId: string, window: EntityWindow) => Promise<SystemFacts>;

type ReadDb = Pick<ReturnType<typeof getDb>, "execute">;

export function postgresSystemFacts(db: ReadDb): SystemFactsSource {
  return async (projectId, window) => {
    const since = window.since.toISOString();
    const until = window.until.toISOString();
    const [links, runs, costs] = await Promise.all([
      db.execute(sql`
        select l.agent_key, l.sub_agents, a.name, r.full_name
        from code_agent_links l
        join code_agents a on a.id = l.code_agent_id and a.project_id = l.project_id
        left join project_repositories r
          on r.project_id = a.project_id and r.repository_id = a.repository_id
        where l.project_id = ${projectId}
        order by l.decided_at, l.agent_key`),
      db.execute(sql`
        select distinct on (e.sandbox_name) e.sandbox_name,
          (select count(*) filter (where t.result = 'pass') from eval_trials t
            where t.experiment_id = e.id)::int as passed,
          (select count(*) filter (where t.result in ('pass', 'fail')) from eval_trials t
            where t.experiment_id = e.id)::int as scored,
          (select count(distinct t.case_version_id) from eval_trials t
            where t.experiment_id = e.id)::int as cases
        from eval_experiments e
        where e.project_id = ${projectId} and e.state = 'completed'
          and e.created_at >= ${since}::timestamptz and e.created_at < ${until}::timestamptz
        order by e.sandbox_name, e.created_at desc, e.id`),
      db.execute(sql`
        select e.provider, coalesce(sum(m.cost_usd), 0)::float8 as cost
        from event_metrics m
        join events e on e.id = m.event_id
        where m.project_id = ${projectId} and m.cost_usd is not null and e.provider is not null
          and m.event_time >= ${since}::timestamptz and m.event_time < ${until}::timestamptz
        group by 1`),
    ]);
    return factsOf(rowsOf<LinkRow>(links), rowsOf<RunRow>(runs), rowsOf<CostRow>(costs));
  };
}

/**
 * The repository of each MCP server of the traces that is linked to a server of the code
 * (`code_mcp_server_links`), `owner/name` by server key: only a server that the last detection
 * found, in a repository that the project still links.
 */
export async function mcpServerRepos(db: ReadDb, projectId: string): Promise<Map<string, string>> {
  const links = await db.execute(sql`
    select l.server_key, r.full_name
    from code_mcp_server_links l
    join code_mcp_servers s on s.id = l.server_id and s.project_id = l.project_id
    join project_repositories r
      on r.project_id = s.project_id and r.repository_id = s.repository_id
    where l.project_id = ${projectId} and l.server_key is not null and s.status = 'detected'`);
  return new Map(
    rowsOf<{ server_key: string; full_name: string }>(links).map((row) => [
      row.server_key,
      row.full_name,
    ]),
  );
}

/**
 * The eval correctness of each MCP server of the traces that is linked to a server of the code, by
 * server key: the newest completed run in the window of an eval of that server, by the rule of an
 * agent. A server whose runs have no scored trial has none.
 */
export async function mcpServerEvals(
  db: ReadDb,
  projectId: string,
  window: EntityWindow,
): Promise<Map<string, EvalCorrectness>> {
  const rows = await db.execute(sql`
    select distinct on (l.server_key) l.server_key, t.passed, t.scored, t.cases
    from code_mcp_server_links l
    join code_mcp_servers s on s.id = l.server_id and s.project_id = l.project_id
    join project_repositories r
      on r.project_id = s.project_id and r.repository_id = s.repository_id
    join eval_experiments e on e.mcp_server_id = l.server_id and e.project_id = l.project_id
    cross join lateral (
      select count(*) filter (where result = 'pass')::int as passed,
        count(*) filter (where result in ('pass', 'fail'))::int as scored,
        count(distinct case_version_id)::int as cases
      from eval_trials where experiment_id = e.id) t
    where l.project_id = ${projectId} and l.server_key is not null and s.status = 'detected'
      and e.state = 'completed'
      and e.created_at >= ${window.since.toISOString()}::timestamptz
      and e.created_at < ${window.until.toISOString()}::timestamptz
    order by l.server_key, e.created_at desc, e.id`);
  return new Map(
    rowsOf<Omit<RunRow, "sandbox_name"> & { server_key: string }>(rows)
      .filter(({ scored }) => Number(scored) > 0)
      .map(({ server_key, passed, scored, cases }) => [
        server_key,
        { correct: Number(passed) / Number(scored), cases: Number(cases) },
      ]),
  );
}

// — Helpers ——————————————————————————————————————————————————————————————————

interface LinkRow {
  agent_key: string;
  sub_agents: string[] | null;
  name: string;
  full_name: string | null;
}

interface RunRow {
  sandbox_name: string;
  passed: number;
  scored: number;
  cases: number;
}

interface CostRow {
  provider: string;
  cost: number | string;
}

function factsOf(links: LinkRow[], runs: RunRow[], costs: CostRow[]): SystemFacts {
  const repos = new Map<string, string>();
  const evals = new Map<string, EvalCorrectness>();
  const bySandbox = new Map(runs.map((run) => [run.sandbox_name, run]));
  for (const link of links) {
    // The first link of a key wins: a key has one code agent, a sub-agent may follow several.
    if (link.full_name)
      for (const key of [link.agent_key, ...(link.sub_agents ?? [])])
        if (!repos.has(key)) repos.set(key, link.full_name);
    const run = bySandbox.get(sandboxNameOf(link.name));
    if (run && Number(run.scored) > 0 && !evals.has(link.agent_key))
      evals.set(link.agent_key, {
        correct: Number(run.passed) / Number(run.scored),
        cases: Number(run.cases),
      });
  }
  const costByProvider = new Map(costs.map((row) => [row.provider, Number(row.cost)]));
  return { repos, evals, costByProvider };
}

function rowsOf<T>(result: unknown): T[] {
  return (Array.isArray(result) ? result : (result as { rows: T[] }).rows) as T[];
}
