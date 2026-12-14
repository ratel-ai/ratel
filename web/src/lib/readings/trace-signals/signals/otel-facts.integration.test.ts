import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { listClosedTurnsPage } from "@/lib/ledger/closed-turns";
import { turn } from "@/lib/ledger/test-support";
import { seedTraceEvents } from "@/lib/platform/clickhouse/seed/test-support";
import { loadAnalysisContext } from "@/lib/readings/trace-signals/signals/analysis-context";
import { computeSignals, signalWindow } from "@/lib/readings/trace-signals/signals/compute";
import {
  clearClickHouseProject,
  PROJECT_ID,
  seedLedger,
  setupDb,
} from "@/lib/readings/trace-signals/signals/integration-support";
import { linkRunsPage } from "@/lib/readings/trace-signals/signals/linked-runs-query";
import { loadOtelFacts } from "@/lib/readings/trace-signals/signals/otel-facts-query";
import { times } from "@/lib/readings/trace-signals/signals/test-fixtures";

/**
 * The OTel side table against a real schema: which `trace_events` rows the
 * read takes (OTLP-derived, in the window, carrying a fact), how the payload
 * bits parse, and a whole run that turns them into OTel signals.
 */

const START = new Date("2026-09-01T09:00:00Z");
const WINDOW = { start: new Date("2026-08-31T00:00:00Z"), end: new Date("2026-09-02T00:00:00Z") };
const OTHER_PROJECT = "33333333-3333-4333-8333-333333333333";

async function insertModelCall(
  traceId: string,
  n: number,
  opts: { at?: Date; project?: string; menu?: unknown; finishReason?: string } = {},
) {
  const at = opts.at ?? START;
  await seedTraceEvents([
    {
      id: randomUUID(),
      projectId: opts.project ?? PROJECT_ID,
      type: "otlp_model_call",
      occurredAt: at,
      receivedAt: at,
      ingestSource: "otlp",
      clientEventId: `otlp:model:${traceId}:${n}`,
      traceId,
      inputTokens: 100,
      outputTokens: 10,
      payload: {
        type: "otlp_model_call",
        derived_from: "otlp",
        ...(opts.menu !== undefined ? { menu: opts.menu } : {}),
        ...(opts.finishReason !== undefined ? { finish_reason: opts.finishReason } : {}),
      },
    },
  ]);
}

/**
 * 14 traces where `a` fails and `b` runs next (its result captured empty in 4,
 * so 10 are switches), 18 where `a` alone works. The 14 take 12 model calls each.
 */
async function seedOtelProject(
  client: PGlite,
  db: Parameters<typeof seedLedger>[1],
  /** Tool calls to leave as the SDK's (`ingest_source = 'runtime'`), by tool and trace. */
  runtime: { toolId: string; traceId: string } | null = null,
): Promise<void> {
  const switches = times(14, (i) =>
    turn({ lane: "otlp", traceId: `sw-${i}`, session: `sw-${i}` })
      .error("a")
      .end("b"),
  );
  const plain = times(18, (i) =>
    turn({ lane: "otlp", traceId: `ok-${i}`, session: `ok-${i}` }).end("a"),
  );
  const empty = ["sw-0", "sw-1", "sw-2", "sw-3"];
  await seedLedger(client, db, [...switches, ...plain], (row) => ({
    ...row,
    ingestSource:
      runtime && row.toolId === runtime.toolId && row.traceId === runtime.traceId
        ? "runtime"
        : "otlp",
    errorMessage: row.type === "invoke_error" ? "timeout" : null,
    payload:
      row.toolId === "b" && empty.includes(row.traceId ?? "")
        ? { derived_from: "otlp", result_empty: true }
        : row.toolId === "b" && row.traceId === "sw-4"
          ? { derived_from: "otlp", result_empty: "true" }
          : { derived_from: "otlp" },
  }));
  for (let i = 0; i < 14; i++)
    for (let n = 0; n < 12; n++) await insertModelCall(`sw-${i}`, n, { menu: ["a", "b"] });
  for (let i = 0; i < 18; i++)
    for (let n = 0; n < 2; n++) await insertModelCall(`ok-${i}`, n, { menu: ["a", "b"] });
}

test("the OTel facts read takes OTLP rows with a fact, in the window, of this project only", async () => {
  const { client, db } = await setupDb();
  await clearClickHouseProject(OTHER_PROJECT);
  await seedOtelProject(client, db, { toolId: "a", traceId: "ok-0" });
  await insertModelCall("sw-0", 99, { at: new Date("2026-07-01T00:00:00Z") });
  await insertModelCall("sw-0", 98, { project: OTHER_PROJECT });
  await insertModelCall("odd-menu", 0, { menu: "not a list" });
  await insertModelCall("cut", 0, { finishReason: "aborted" });

  const facts = await loadOtelFacts(PROJECT_ID, WINDOW);
  assert.ok(facts);
  const steps = [...facts.stepFacts.values()];
  assert.equal(
    steps.filter((s) => s.errorType === "timeout").length,
    14,
    "every failed call, by its error type",
  );
  assert.equal(steps.filter((s) => s.resultEmpty === true).length, 4);
  assert.equal(steps.length, 18, "plain ok calls and a non-boolean result bit add nothing");
  assert.equal(
    facts.traces.get("sw-0")?.modelCalls,
    12,
    "outside the window and other projects are left out",
  );
  assert.equal(facts.traces.get("sw-0")?.inputTokens, 1_200);
  assert.deepEqual([...(facts.traces.get("sw-0")?.menus ?? [])].sort(), ["a", "b"]);
  assert.equal(facts.traces.get("odd-menu")?.menuCalls, 0, "a menu that is not a list is no menu");
  assert.equal(facts.traces.get("cut")?.aborted, true, "the finish reason is read from the row");
  assert.equal(facts.traces.get("sw-0")?.aborted, false, "rows without one cut nothing off");
  assert.equal(facts.traces.size, 34);

  const capped = await loadOtelFacts(PROJECT_ID, WINDOW, undefined, 5);
  assert.equal(
    capped!.stepFacts.size + [...capped!.traces.values()].reduce((n, t) => n + t.modelCalls, 0),
    5,
  );
  await client.close();
});

test("a run over the stored ledger maps turns to traces and finds the OTel signals", async () => {
  const { client, db } = await setupDb();
  await seedOtelProject(client, db);
  const page = await listClosedTurnsPage(
    PROJECT_ID,
    { from: WINDOW.start, to: WINDOW.end, after: null },
    db,
  );
  assert.ok(
    page.turns.every((t) => t.turnKey?.startsWith("otlp:")),
    "turns carry their trace key",
  );

  const window = signalWindow(WINDOW.end, 7);
  const { result } = await computeSignals(PROJECT_ID, window, {
    listPage: (p, range, _db, limit) => listClosedTurnsPage(p, range, db, limit),
    loadContext: (p, w, _db, options) => loadAnalysisContext(p, w, db, options),
    linkPage: (p, turns) => linkRunsPage(p, turns, db),
  });
  const byKind = new Map(result.signals.map((s) => [s.kind, s]));
  assert.equal(byKind.get("tool_switch")?.subjectKey, "a>b");
  assert.equal(
    byKind.get("tool_switch")?.metrics.k,
    10,
    "a switch to an empty result is no switch",
  );
  assert.equal(byKind.get("tool_switch")?.metrics.n, 32);
  assert.equal(byKind.get("long_turn")?.metrics.k, 14);
  assert.equal(byKind.get("long_turn")?.metrics.threshold, 8);
  assert.ok(result.measured.has("empty_result"));
  assert.ok(result.measured.has("unused_tool"));
  await client.close();
});
