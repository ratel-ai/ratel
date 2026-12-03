import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { createFakeSimulatorModel } from "@/lib/contracts/simulator-model.fake";
import type { getDb } from "@/lib/platform/db/client";
import * as platform from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { createDrizzleDailySpend } from "../budget/daily-spend";
import { createDrizzleCodeAgentStore } from "../code-agents/adapters/drizzle-store";
import { createDrizzleSimulatorStore, recordingStore } from "./adapters/drizzle-store";
import { argsHash } from "./domain/args";
import { createRecordingRedactor, REDACTED } from "./domain/redact";
import { fakeSimulateDeps } from "./fakes";
import { MAX_RECORDINGS_PER_TOOL, recordToolCalls } from "./record";
import { simulateToolCall } from "./simulate";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-11-30T09:00:00Z");

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;
let agentId: string;

/** One tool span of the agent key `support-agent`, `minutesAgo` before {@link NOW}. */
async function toolSpan(tool: string, args: unknown, result: unknown, minutesAgo: number) {
  const at = new Date(NOW.getTime() - minutesAgo * 60_000);
  await client.query(
    `insert into otel_spans (id, project_id, trace_id, span_id, name, kind, span_class, started_at, ended_at, duration_ms, status_code, attributes, agent_key, operation_name)
     values ($1, $2, $3, $4, 'execute_tool', 1, 'genai', $5, $5, 1, 0, $6, 'support-agent', 'execute_tool')`,
    [
      randomUUID(),
      PROJECT,
      randomUUID().replaceAll("-", ""),
      randomUUID().replaceAll("-", "").slice(0, 16),
      at,
      JSON.stringify({
        "gen_ai.tool.name": tool,
        "gen_ai.tool.call.arguments": JSON.stringify(args),
        "gen_ai.tool.call.result": JSON.stringify(result),
      }),
    ],
  );
}

const drain = () =>
  recordToolCalls({
    ...recordingStore(db),
    enabled: async () => true,
    redactor: createRecordingRedactor(),
    now: () => NOW,
  });

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema: platform }) as unknown as ReturnType<typeof getDb>;
  await client.exec(
    `insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agents', 'agents');`,
  );
  await createDrizzleCodeAgentStore(db).save(
    { projectId: PROJECT, repositoryId: 4242, sha: "a".repeat(40), now: NOW },
    [
      {
        folder: "agents/support",
        language: "python",
        status: "detected",
        manual: {},
        fields: {
          name: "Support",
          entryPoint: "main.py",
          framework: "openai-agents",
          model: null,
          prompts: [],
          tools: [
            {
              name: "lookup_order",
              description: "Finds an order.",
              schema: { type: "object" },
              kind: "tool",
            },
            { name: "crm", description: null, schema: null, kind: "mcp" },
          ],
          dockerfilePath: null,
          configPath: null,
        },
      },
    ],
  );
  const { rows } = await client.query<{ id: string }>("select id from code_agents");
  agentId = rows[0]?.id ?? "";
  await client.query(
    `insert into code_agent_links (code_agent_id, project_id, agent_key, source, confidence) values ($1, $2, 'support-agent', 'name', 1)`,
    [agentId, PROJECT],
  );
});

after(async () => {
  await client.close();
});

test("the drain step writes a simulator per declared tool and redacted recordings", async () => {
  await toolSpan(
    "lookup_order",
    { orderId: "A1", api_key: "live-key-123456" }, // gitleaks:allow (fake test value)
    { status: "shipped", note: "auth Bearer abcdefghijklmnopqrstu" },
    30,
  );
  await toolSpan("send_email", { to: "a@example.com" }, "sent", 20);

  assert.deepEqual(await drain(), { projects: 1, recorded: 2 });

  const simulators = await client.query<{
    tool_name: string;
    source: string;
    example_count: number;
    description: string | null;
  }>(
    "select tool_name, source, example_count, description from tool_simulators order by tool_name",
  );
  assert.deepEqual(simulators.rows, [
    {
      tool_name: "lookup_order",
      source: "recorded",
      example_count: 1,
      description: "Finds an order.",
    },
    { tool_name: "send_email", source: "recorded", example_count: 1, description: null },
  ]);
  const { rows } = await client.query<{
    args: Record<string, unknown>;
    result: Record<string, unknown>;
    args_hash: string;
  }>(
    `select r.args, r.result, r.args_hash from tool_recordings r join tool_simulators s on s.id = r.tool_simulator_id where s.tool_name = 'lookup_order'`,
  );
  assert.deepEqual(rows[0]?.args, { orderId: "A1", api_key: REDACTED });
  assert.deepEqual(rows[0]?.result, { status: "shipped", note: `auth ${REDACTED}` });
  assert.equal(rows[0]?.args_hash, argsHash({ orderId: "A1", api_key: REDACTED }));
  assert.ok(!JSON.stringify(rows).includes("live-key-123456"));

  // A second run records nothing twice.
  assert.deepEqual(await drain(), { projects: 1, recorded: 0 });
  const count = await client.query<{ n: number }>("select count(*)::int as n from tool_recordings");
  assert.equal(count.rows[0]?.n, 2);
});

test("a tool keeps at most 200 recordings, the newest", async () => {
  for (let i = 0; i < MAX_RECORDINGS_PER_TOOL + 15; i += 1) {
    // Oldest first: i = 0 is 1000 minutes ago, the last one is the newest.
    await toolSpan("lookup_order", { orderId: `N${i}` }, { n: i }, 1000 - i);
  }
  // The cursor starts after the newest recording: these spans are older, so a fresh agent
  // cursor is simulated by clearing the first test's recordings.
  await client.query("delete from tool_recordings");
  await drain();
  const { rows } = await client.query<{ n: number; oldest: number; example_count: number }>(
    `select count(*)::int as n, min((r.result->>'n')::int) as oldest, max(s.example_count) as example_count
     from tool_recordings r join tool_simulators s on s.id = r.tool_simulator_id where s.tool_name = 'lookup_order'`,
  );
  // 215 new calls and the first test's call (30 minutes ago, the newest): the 199 newest N calls stay.
  assert.equal(rows[0]?.n, MAX_RECORDINGS_PER_TOOL);
  assert.equal(rows[0]?.oldest, 16);
  assert.equal(rows[0]?.example_count, MAX_RECORDINGS_PER_TOOL);
});

test("the simulate service answers an exact match from Postgres with no model call", async () => {
  const model = createFakeSimulatorModel();
  const answer = await simulateToolCall(
    { organizationId: ORG, projectId: PROJECT },
    { tool: "lookup_order", args: { orderId: "N150" } },
    fakeSimulateDeps({ store: createDrizzleSimulatorStore(db), model }),
  );
  assert.deepEqual(answer, {
    ok: true,
    result: { n: 150 },
    source: "recorded",
    simulator: "recorded",
  });
  assert.equal(model.requests.length, 0);
});

test("the Postgres spend holds within the budget and settles to what was spent", async () => {
  const spend = createDrizzleDailySpend(db, "tool_simulator");
  const builder = createDrizzleDailySpend(db, "repo_builder");
  assert.equal(await spend.hold(ORG, "2026-11-30", 0.6, 1), true);
  assert.equal(await spend.hold(ORG, "2026-11-30", 0.6, 1), false);
  await spend.settle(ORG, "2026-11-30", 0.6, 0.1);
  assert.equal(await spend.hold(ORG, "2026-11-30", 0.6, 1), true);
  // Another budget of the same organization and day is apart.
  assert.equal(await builder.hold(ORG, "2026-11-30", 0.9, 1), true);
  const { rows } = await client.query<{ budget: string; usd: number }>(
    "select budget, usd from repository_daily_spend order by budget",
  );
  assert.equal(rows[0]?.budget, "repo_builder");
  assert.ok(Math.abs((rows[1]?.usd ?? 0) - 0.7) < 1e-9);
});
