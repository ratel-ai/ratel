import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import { compileRql } from "../compile";
import { createRqlGate, runRql } from "../run";
import { createProcessRqlClickHouse, type RqlTestClickHouse } from "./clickhouse-support";

/**
 * first, last, arg_max, arg_min and cardinality run on ClickHouse and give the values of a
 * model computed here. The property: last(x) over the rows sorted by time is arg_max(x, time), and
 * first(x) is arg_min(x, time), for each group of random rows with nulls and tied times.
 */

const NOW = new Date();
const PROJECT = randomUUID();
const SESSIONS = 120;
const LISTS = [[], ["a"], ["a", "b"], ["a", "b", "c"]];

interface Row {
  trace: string;
  session: string;
  /** Minutes before now: few values, so some times tie. */
  minutes: number;
  /** Nullable: first and last skip a null. One digit, so text order is the same in any collation. */
  service: string | null;
  cost: number;
  duration: number;
  tools: string[];
}

let ch: RqlTestClickHouse;
let rows: Row[];

before(async () => {
  rows = randomRows(20261205);
  await seed(rows);
  ch = await createProcessRqlClickHouse();
});
after(() => ch.drop());

test("property: last(x) is arg_max(x, started_at) and first(x) is arg_min(x, started_at)", async () => {
  const result = await run(
    `select session_id, first(service_name), arg_min(service_name, started_at),
       last(service_name), arg_max(service_name, started_at),
       first(cost_usd), arg_min(cost_usd, started_at), last(cost_usd), arg_max(cost_usd, started_at)
     from traces group by session_id order by session_id limit 1000`,
  );
  assert.equal(result.rows.length, SESSIONS);
  for (const [session, ...values] of result.rows) {
    for (let i = 0; i < values.length; i += 2) {
      assert.equal(values[i], values[i + 1], `${session}: column ${i + 2}`);
    }
  }
});

test("first and last are the earliest and latest value that is not null, ties by value", async () => {
  const result = await run(
    "select session_id, first(service_name), last(service_name), first(cost_usd), last(cost_usd) from traces group by session_id order by session_id limit 1000",
  );
  const expected = groups().map(([session, group]) => {
    // Earlier is more minutes before now.
    const services = group
      .filter((row) => row.service !== null)
      .sort(
        (a, b) => b.minutes - a.minutes || ((a.service as string) < (b.service as string) ? -1 : 1),
      );
    const costs = [...group].sort((a, b) => b.minutes - a.minutes || a.cost - b.cost);
    return [
      session,
      services.at(0)?.service ?? null,
      services.at(-1)?.service ?? null,
      costs.at(0)?.cost,
      costs.at(-1)?.cost,
    ];
  });
  assert.deepEqual(result.rows, expected);
});

test("arg_max(x, y) is the trace of the longest run of each session", async () => {
  const result = await run(
    "select session_id, arg_max(trace_id, duration_ms) as slowest from traces group by session_id order by session_id limit 1000",
  );
  const expected = groups().map(([session, group]) => {
    const top = [...group].sort(
      (a, b) => b.duration - a.duration || (a.trace < b.trace ? 1 : -1),
    )[0];
    return [session, top.trace];
  });
  assert.deepEqual(result.rows, expected);
});

test("cardinality(tools) counts the tools of each trace, 0 for none", async () => {
  const result = await run(
    "select cardinality(tools) as n, count(*) as traces from traces group by n order by n",
  );
  const counts = new Map<number, number>();
  for (const row of rows) counts.set(row.tools.length, (counts.get(row.tools.length) ?? 0) + 1);
  assert.deepEqual(
    result.rows,
    [...counts].sort(([a], [b]) => a - b),
  );
});

function groups(): [string, Row[]][] {
  const by = new Map<string, Row[]>();
  for (const row of rows) by.set(row.session, [...(by.get(row.session) ?? []), row]);
  return [...by].sort(([a], [b]) => (a < b ? -1 : 1));
}

/** Random rows from a fixed seed (mulberry32): each run checks the same cases. */
function randomRows(seed: number): Row[] {
  let state = seed;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const int = (n: number) => Math.floor(random() * n);
  const out: Row[] = [];
  for (let s = 0; s < SESSIONS; s++) {
    const session = `s${String(s).padStart(3, "0")}`;
    const count = 1 + int(8);
    for (let i = 0; i < count; i++) {
      out.push({
        trace: `${session}-t${i}`,
        session,
        minutes: 1 + int(6),
        service: random() < 0.3 ? null : `v${int(10)}`,
        cost: int(50) / 10,
        duration: 1 + int(1_000),
        tools: LISTS[int(LISTS.length)],
      });
    }
  }
  return out;
}

async function run(query: string): Promise<{ rows: unknown[][] }> {
  const compiled = await compileRql(query, { now: NOW, content: "allowed" });
  assert.ok(compiled.ok, `${query}: ${JSON.stringify(compiled)}`);
  const result = await runRql(
    compiled,
    { projectId: PROJECT },
    { executor: ch.executor, gate: createRqlGate(), observe: async () => {} },
  );
  assert.ok(result.ok, `${query}: ${JSON.stringify(result)}`);
  return result;
}

async function seed(seeded: readonly Row[]): Promise<void> {
  await seedTraceSummaries(
    seeded.map((row) => ({
      projectId: PROJECT,
      traceId: row.trace,
      startedAt: new Date(NOW.getTime() - row.minutes * 60_000),
      durationMs: row.duration,
      hasError: false,
      inputTokens: 1,
      outputTokens: 1,
      costUsd: String(row.cost),
      models: [],
      tools: row.tools,
      sessionId: row.session,
      serviceName: row.service,
      spansMaxReceivedAt: new Date(),
    })),
  );
}
