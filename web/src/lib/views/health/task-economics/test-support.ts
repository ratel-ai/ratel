import assert from "node:assert/strict";
import { computeProjectTraceSignals } from "@/lib/readings/trace-signals/signals/compute-job";
import {
  jobDeps,
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { fresh, times } from "@/lib/readings/trace-signals/signals/test-fixtures";

/**
 * Seeded task rows for the task economics tests (the loader's and MCP's): a
 * signal run writes the rows, then they are spread over two days, priced (four
 * unpriced) and ten of them placed in one intent.
 */

export { PROJECT_ID };

export const NOW = new Date("2026-09-03T00:00:00Z");
const BASE = Date.parse("2026-09-01T09:00:00Z");
const INTENT = "bbbbbbbb-0000-4000-8000-000000000001";

/** 24 sessions of one run: 0-15 work, 16-23 fail twice with nothing after. */
function fixtures() {
  return times(24, (i) => {
    const run = fresh({
      session: `s-${i.toString().padStart(2, "0")}`,
      start: BASE + i * 60_000,
    }).search(["find_task", "send_report"]);
    if (i < 16) return run.invoke("find_task");
    return run
      .invoke("send_report")
      .error("send_report")
      .invoke("send_report")
      .error("send_report");
  });
}

export async function seededTaskEconomics() {
  const { client, db } = await setupDb();
  await seedLedger(client, db, fixtures());
  const result = await computeProjectTraceSignals(
    PROJECT_ID,
    { trigger: "manual" },
    jobDeps(db, NOW),
  );
  assert.equal(result.outcome, "completed");
  await client.exec(`
    -- Sessions 12-23 end a day later, so the window has two days with tasks.
    update trace_task_outcomes set ended_at = ended_at + interval '1 day' where session_id >= 's-12';
    -- Every task costs $0.50 and is priced, but sessions 0-3 have an unpriced call.
    update trace_task_outcomes set cost_usd = 0.5, tokens = 100, priced = session_id >= 's-04';
    -- Sessions 0-9 asked for one intent.
    insert into intent_clusters (id, project_id, level, label, children)
      values ('${INTENT}', '${PROJECT_ID}', 0, 'find a task', '[]'::jsonb);
    insert into intent_cluster_assignments (project_id, trace_event_id, cluster_id, kind, session_id, occurred_at)
    select s.project_id, s.trace_event_id, '${INTENT}'::uuid, 'search', t.session_id, s.occurred_at
      from trace_turn_steps s join trace_turns t on t.id = s.turn_id
     where s.kind = 'search' and s.ordinal = 1 and t.session_id < 's-10';
  `);
  return { client, db };
}
