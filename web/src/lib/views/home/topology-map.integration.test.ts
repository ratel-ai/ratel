import assert from "node:assert/strict";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { insertOtelSpans } from "@/lib/ingest/otlp/queries";
import type { NewOtelSpan } from "@/lib/ingest/otlp/schema";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { readTopologyMap } from "./overview-reads";

/**
 * The Overview map's read (`readTopologyMap`): the systems of the isometric map (here an LLM
 * provider), and the agents' map still drawn when that extra read fails.
 */

const ORGANIZATION = { id: "22222222-2222-4222-8222-222222222222", name: "Acme", slug: "acme" };
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const T0 = Date.parse("2026-11-10T00:00:00.000Z");

test("the map reads the LLM providers", async () => {
  const { client, db } = await seeded();
  try {
    assert.deepEqual(await kinds(db), ["agent", "llm"]);
  } finally {
    await client.close();
  }
});

test("when the isometric map's extra read fails, the agents' map still draws", async () => {
  const { client, db } = await seeded();
  try {
    await client.exec("alter table event_metrics rename to event_metrics_gone");
    assert.deepEqual(await kinds(db), ["agent"]);
  } finally {
    await client.close();
  }
});

async function kinds(db: ReturnType<typeof getDb>): Promise<string[]> {
  const graph = await readTopologyMap({
    projectId: PROJECT_ID,
    organization: ORGANIZATION,
    current: { since: new Date(T0), until: new Date(T0 + 86_400_000) },
    before: { since: new Date(T0 - 86_400_000), until: new Date(T0) },
    now: new Date(T0 + 86_400_000),
    db,
  } as Parameters<typeof readTopologyMap>[0]);
  return graph.nodes.map((node) => node.kind).sort();
}

async function seeded(): Promise<{ client: PGlite; db: ReturnType<typeof getDb> }> {
  const client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORGANIZATION.id}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug)
      values ('${PROJECT_ID}', '${ORGANIZATION.id}', 'Agent', 'agent');
  `);
  const db = drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
  await insertOtelSpans(
    PROJECT_ID,
    [
      span(1, { name: "invoke_agent main", operationName: "invoke_agent" }),
      span(2, {
        name: "chat",
        spanClass: "llm_call",
        providerName: "anthropic",
        parentSpanId: "1".padStart(16, "0"),
      }),
    ],
    db as unknown as NonNullable<Parameters<typeof insertOtelSpans>[2]>,
  );
  return { client, db };
}

function span(index: number, overrides: Partial<NewOtelSpan>): NewOtelSpan {
  return {
    id: `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
    projectId: PROJECT_ID,
    receivedAt: new Date(T0 + 1_000),
    traceId: "1".padStart(32, "0"),
    spanId: String(index).padStart(16, "0"),
    parentSpanId: null,
    name: "span",
    kind: 1,
    spanClass: "other",
    startedAt: new Date(T0 + 1_000 + index),
    endedAt: new Date(T0 + 1_050 + index),
    durationMs: 50,
    statusCode: 1,
    agentKey: "main",
    agentSource: "sdk",
    experimentAttrs: {},
    attributes: {},
    attrsTruncated: false,
    ...overrides,
  } as NewOtelSpan;
}
