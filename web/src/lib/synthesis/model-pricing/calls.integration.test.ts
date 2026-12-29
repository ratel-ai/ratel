import assert from "node:assert/strict";
import { test } from "node:test";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
import { eventCalls, spanCalls } from "./calls";
import { repriceUnpriced } from "./reprice";
import { around, call, clickHouse, event, PROJECT, setup, summaryOf } from "./test-support";

/** How a re-price reads the calls: each one once, and each part of `spans` a fixed number of times. */

test("each call is read once, whatever the size of a batch and the year of its clock", async () => {
  const { client, db } = await setup();
  try {
    const days = ["1969-05-01", "2026-11-01", "2026-11-02", "2026-11-03", "2200-01-01"];
    const calls = Array.from({ length: 40 }, (_, n) =>
      call(`t${(n * 7) % 13}`, new Date(`${days[n % 9] ?? days[2]}T10:00:00Z`)),
    );
    await seedSpans(calls);
    for (const { traceId, spanId, startedAt } of calls)
      await client.query(
        `insert into events (project_id, occurred_at, model, input_tokens, trace_id, span_id) values ($1, $2, 'gpt-4o', 1, $3, $4)`,
        [PROJECT, startedAt, traceId === "t0" ? null : traceId, spanId],
      );
    const every = calls.map((row) => row.spanId).sort();
    // 30 is all the calls of a range of three days: it is full, and asks for a second batch.
    for (const size of [1, 3, 8, 30, 1_000]) {
      const spans: string[] = [];
      for await (const batch of spanCalls(clickHouse(), PROJECT, ch`cost_usd IS NULL`, size))
        spans.push(...batch.map((row) => row.spanId));
      assert.deepEqual(spans.sort(), every, `spans, ${size} at once`);
      const found: (string | null | undefined)[] = [];
      for await (const batch of eventCalls(clickHouse(), db, PROJECT, undefined, size))
        found.push(...batch.map((row) => row.spanId));
      assert.deepEqual(found.sort(), every, `events, ${size} at once`);
    }
    assert.equal((await repriceUnpriced(db)).spans, calls.length);
    const [stored] = await chRows<{ input: number }>(
      clickHouse(),
      ch`SELECT sum(input_tokens) AS input FROM traces FINAL WHERE project_id = ${PROJECT}`,
    );
    assert.equal(stored?.input, calls.length * 1_000_000);
  } finally {
    await client.close();
  }
});

test("a run reads whole projects a fixed number of times; every other read of the spans has its days", async () => {
  const { client, db } = await setup();
  try {
    const PAGES = 3;
    const calls = Array.from({ length: PAGES * 1_000 }, (_, n) =>
      call(n < 3 ? "trace" : `t${n}`, new Date(Date.UTC(2026, 10, 1 + (n % 2))), {
        spanId: `r${n}`,
        inputTokens: 1_000,
      }),
    );
    await seedSpans(calls);
    for (const { spanId, startedAt } of calls.slice(0, 3))
      await event(client, PROJECT, "gpt-4o", 1_000, 0, spanId, null, startedAt);
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const [start] = await chRows<{ at: string }>(clickHouse(), ch`SELECT toString(now64(6)) AS at`);
    assert.deepEqual(await repriceUnpriced(db, { projectId: PROJECT }), {
      spans: calls.length,
      events: 3,
    });
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const reads = await chRows<{ query: string }>(
      clickHouse(),
      ch`SELECT query FROM system.query_log
        WHERE type = 'QueryFinish' AND query_kind = 'Select' AND current_database = currentDatabase()
          AND has(tables, concat(currentDatabase(), '.spans')) AND event_time_microseconds >= ${start!.at}`,
    );
    assert.ok(reads.length > PAGES);
    for (const { query } of reads) assert.match(query, /project_id = /);
    // The days that hold a call, and the traces over more than one day.
    const whole = reads.filter(({ query }) => !query.includes("started_at >= "));
    assert.equal(whole.length, 2);
  } finally {
    await client.close();
  }
});

test("the traces of a page share its reads: one long trace is one page, and traces over many days one read", async () => {
  const { client, db } = await setup();
  try {
    const day = (n: number) => new Date(Date.UTC(2026, 9, n));
    await seedSpans([
      ...Array.from({ length: 1_500 }, () => call("long", day(1), { inputTokens: 1_000 })),
      ...Array.from({ length: 20 }, (_, n) => [
        call(`w${n}`, day(1)),
        call(`w${n}`, day(2 + n), { model: null }),
      ]).flat(),
    ]);
    let pages = 0;
    const counted = around(db, "after", async () => {
      pages += 1;
    });
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const [start] = await chRows<{ at: string }>(clickHouse(), ch`SELECT toString(now64(6)) AS at`);
    assert.equal((await repriceUnpriced(counted)).spans, 1_520);
    assert.equal(pages, 2);
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const [stage] = await chRows<{ reads: number }>(
      clickHouse(),
      ch`SELECT count() AS reads FROM system.query_log
        WHERE type = 'QueryFinish' AND query_kind = 'Select' AND current_database = currentDatabase()
          AND has(tables, concat(currentDatabase(), '.spans')) AND query LIKE '%EXCEPT%'
          AND event_time_microseconds >= ${start!.at}`,
    );
    assert.equal(stage?.reads, 2);
    assert.equal((await summaryOf("w7")).input, 2_000_000);
  } finally {
    await client.close();
  }
});

test("a page holds little content at once, also when large traces follow small ones", async () => {
  const { client, db } = await setup();
  try {
    const at = new Date("2026-11-05T10:00:00Z");
    const small = Array.from({ length: 100 }, (_, n) => call(`a${n}`, at));
    const LARGE = 1024 * 1024;
    const large = Array.from({ length: 40 }, (_, n) =>
      call(`b${n}`, at, { attributes: { note: "x".repeat(LARGE) } }),
    );
    await seedSpans(small);
    for (let n = 0; n < large.length; n += 10) await seedSpans(large.slice(n, n + 10));
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const [start] = await chRows<{ at: string }>(clickHouse(), ch`SELECT toString(now64(6)) AS at`);
    assert.equal((await repriceUnpriced(db)).spans, 140);
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const [read] = await chRows<{ bytes: number }>(
      clickHouse(),
      ch`SELECT max(result_bytes) AS bytes FROM system.query_log
        WHERE type = 'QueryFinish' AND query_kind = 'Select' AND current_database = currentDatabase()
          AND has(tables, concat(currentDatabase(), '.spans')) AND query LIKE '%EXCEPT%'
          AND event_time_microseconds >= ${start!.at}`,
    );
    // 32 MB of content, and what ClickHouse adds to it. All of it is 40 MB.
    assert.ok(read!.bytes > LARGE && read!.bytes < 36 * LARGE, `${read!.bytes} bytes at once`);
  } finally {
    await client.close();
  }
});

test("the batches of one large day read it about once, not from each batch to its end", async () => {
  const { client } = await setup();
  try {
    const CALLS = 200_000;
    // In four parts, as ingest leaves them.
    for (let part = 0; part < 4; part += 1)
      await clickHouse().command({
        query: `INSERT INTO spans (project_id, trace_id, span_id, id, name, kind, span_class, started_at,
            ended_at, duration_ms, status_code, model, input_tokens, attributes, attributes_json,
            attrs_truncated, properties, received_at, version)
          SELECT '${PROJECT}', lower(hex(sipHash128(number))), 's', toString(number), 'chat', 1, 'llm_call',
            toDateTime64('2026-11-05 10:00:00', 6, 'UTC') AS at, at, 1, 0, 'gpt-4o', 1, map(), '{}',
            false, map(), at, 1
          FROM numbers(${(part * CALLS) / 4}, ${CALLS / 4})`,
      });
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const [start] = await chRows<{ at: string }>(clickHouse(), ch`SELECT toString(now64(6)) AS at`);
    let calls = 0;
    for await (const batch of spanCalls(clickHouse(), PROJECT, ch`cost_usd IS NULL`))
      calls += batch.length;
    assert.equal(calls, CALLS);
    await clickHouse().command({ query: "SYSTEM FLUSH LOGS" });
    const [batches] = await chRows<{ rows: number }>(
      clickHouse(),
      ch`SELECT sum(read_rows) AS rows FROM system.query_log
        WHERE type = 'QueryFinish' AND query_kind = 'Select' AND current_database = currentDatabase()
          AND has(tables, concat(currentDatabase(), '.spans')) AND query LIKE '%LIMIT%'
          AND event_time_microseconds >= ${start!.at}`,
    );
    // Each batch of 20,000 also reads a few index granules of 8,192 rows in each part.
    assert.ok(batches!.rows < 6 * CALLS, `${batches!.rows} rows read of ${CALLS}`);
  } finally {
    await client.close();
  }
});
