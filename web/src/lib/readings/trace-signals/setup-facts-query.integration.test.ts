import assert from "node:assert/strict";
import { test } from "node:test";
import { TurnFixture } from "@/lib/ledger/test-support";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { buildSetupFacts } from "@/lib/readings/trace-signals/setup-facts";
import { loadSetupCounts } from "@/lib/readings/trace-signals/setup-facts-query";
import {
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";

/** The setup counts against a real schema: SDK searches and turns, OTel tool rows and model calls. */

const WINDOW = { start: new Date("2026-08-01T00:00:00Z"), end: new Date("2026-10-01T00:00:00Z") };

test("setup counts read SDK and OpenTelemetry rows in the window", async () => {
  const { client, db } = await setupDb();
  const sdk = new TurnFixture({ session: "s-sdk", turnId: "t-1" })
    .search(["find_task"], { query: "find the task" })
    .invoke("find_task");
  const otel = new TurnFixture({ session: "s-otel", lane: "otlp", traceId: "e".repeat(32) }).invoke(
    "find_task",
  );
  await seedLedger(client, db, [sdk, otel], (row) =>
    row.sessionId === "s-otel"
      ? { ...row, ingestSource: "otlp", payload: { has_session: true } }
      : row,
  );
  const at = otel.rows()[0].occurredAt!;
  await seedTraceEvents([
    {
      id: "88888888-8888-4888-8888-888888888888",
      projectId: PROJECT_ID,
      type: "otlp_model_call",
      sessionId: "s-otel",
      occurredAt: at,
      receivedAt: at,
      clientEventId: "m-1",
      traceId: "e".repeat(32),
      ingestSource: "otlp",
      payload: { menu: ["find_task"] },
    },
  ]);

  const counts = await loadSetupCounts(PROJECT_ID, WINDOW, db);
  assert.equal(counts.otel.modelCalls, 1);
  assert.equal(counts.otel.modelCallsWithMenu, 1);
  assert.equal(counts.otel.modelCallsWithPrompt, 0);
  assert.ok(counts.otel.toolRows >= 1);
  assert.equal(counts.otel.toolRowsWithSession, counts.otel.toolRows);
  assert.equal(counts.sdk.searches, 1);
  assert.equal(counts.sdk.searchesWithQuery, 1);
  assert.ok(counts.sdk.events >= 2);

  const setup = buildSetupFacts(counts);
  assert.deepEqual(setup.lanes, { sdk: true, otel: true });
  assert.equal(setup.facts.find((f) => f.key === "otel_content")?.status, "off");
});

test("setup counts name the rows a Braintrust import wrote, by their source id (RC-256)", async () => {
  const { client, db } = await setupDb();
  const live = new TurnFixture({ session: "s-live", lane: "otlp", traceId: "a".repeat(32) }).invoke(
    "find_task",
  );
  await seedLedger(client, db, [live], (row) => ({
    ...row,
    ingestSource: "otlp",
    sourceId: "braintrust-import",
  }));
  const at = live.rows()[0].occurredAt!;
  const insert = (id: string, clientEventId: string, sourceId: string) =>
    seedTraceEvents([
      {
        id,
        projectId: PROJECT_ID,
        type: "otlp_model_call",
        sessionId: "s-live",
        occurredAt: at,
        receivedAt: at,
        clientEventId,
        traceId: "a".repeat(32),
        ingestSource: "otlp",
        sourceId,
        payload: {},
      },
    ]);
  await insert("77777777-7777-4777-8777-777777777771", "m-bt", "braintrust-import");
  const imported = await loadSetupCounts(PROJECT_ID, WINDOW, db);
  assert.equal(
    imported.otel.braintrustImportRows,
    imported.otel.toolRows + imported.otel.modelCalls,
  );
  assert.equal(
    buildSetupFacts(imported).facts.some((f) => f.key === "otel_tool_definitions"),
    false,
  );

  await insert("77777777-7777-4777-8777-777777777772", "m-lf", "langfuse-import");
  const mixed = await loadSetupCounts(PROJECT_ID, WINDOW, db);
  assert.equal(mixed.otel.braintrustImportRows, mixed.otel.toolRows + mixed.otel.modelCalls - 1);
  assert.equal(
    buildSetupFacts(mixed).facts.find((f) => f.key === "otel_tool_definitions")?.status,
    "off",
  );
});
