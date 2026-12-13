import assert from "node:assert/strict";
import { test } from "node:test";
import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import {
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { fresh, times } from "@/lib/readings/trace-signals/signals/test-fixtures";
import { loadProjectSources } from "@/lib/views/sources/queries";

const NOW = new Date("2026-09-02T00:00:00Z");

test("the picker lists the agents and MCP servers the project's turns came from, busiest first", async () => {
  const { client, db } = await setupDb();
  await seedLedger(
    client,
    db,
    times(6, () => fresh().search(["a"]).invoke("a")),
  );
  await client.exec(`
    with ranked as (select id, row_number() over (order by id) as n from trace_turns)
    update trace_turns t set
      agent_key = case when r.n <= 3 then 'writer' when r.n = 4 then 'planner' end,
      mcp_server = case when r.n >= 5 then 'ratel-mcp' end
    from ranked r where r.id = t.id
  `);

  const sources = await loadProjectSources(PROJECT_ID, db as unknown as BoundReadDb, NOW);

  assert.deepEqual(sources, {
    agents: [
      { key: "writer", turns: 3 },
      { key: "planner", turns: 1 },
    ],
    mcpServers: [{ key: "ratel-mcp", turns: 2 }],
  });
});

test("a project whose turns name no source lists none", async () => {
  const { client, db } = await setupDb();
  await seedLedger(
    client,
    db,
    times(2, () => fresh().search(["a"]).invoke("a")),
  );

  assert.deepEqual(await loadProjectSources(PROJECT_ID, db as unknown as BoundReadDb, NOW), {
    agents: [],
    mcpServers: [],
  });
});
