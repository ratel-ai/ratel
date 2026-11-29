import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createPgRqlExecutor, type RqlPool } from "../adapters/pg-executor";
import { RQL_LIMITS, type RqlCompiled } from "../compile";
import type { RqlType } from "../domain/catalog";
import { createRqlGate, createRqlPlaces, RQL_POOL_PLACES, runRql } from "../run";
import { pglitePool } from "./test-support";

/**
 * The memory of one result: the rows the runner holds, as JSON, never pass `resultHoldFactor`
 * times `maxResultBytes`, for rows of any width. The database cuts each long cell before it sends
 * it, and the runner reads the rows in batches sized by the widest row its columns can give.
 */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-11-25T12:00:00.000Z");
const WIDE = 10_000;

let pool: RqlPool & { end(): Promise<void> };
before(async () => {
  pool = await pglitePool();
});
after(() => pool.end());

test("the rows held for one result of wide rows stay under resultHoldFactor times maxResultBytes", async () => {
  const types: RqlType[] = [
    ...Array.from({ length: 20 }, (): RqlType => "text"),
    "attributes",
    "text_list",
  ];
  const cells = types.map((type, i) =>
    type === "text"
      ? `repeat('x', ${WIDE}) as c${i + 1}`
      : type === "attributes"
        ? `jsonb_build_object('k', repeat('y', ${WIDE})) as c${i + 1}`
        : `array[repeat('z', ${WIDE})] as c${i + 1}`,
  );
  const counted = counting(pool);
  const result = await run(
    counted.pool,
    `select ${cells.join(", ")} from generate_series(1, 300) limit $1::bigint`,
    types,
  );
  assert.ok(result.ok, JSON.stringify(result));
  const most = RQL_LIMITS.resultHoldFactor * RQL_LIMITS.maxResultBytes;
  assert.ok(
    counted.held() <= most,
    `the runner held ${counted.held()} bytes of rows in ${counted.fetches()} fetches, and the bound is ${most}`,
  );
  assert.equal(result.truncated, true);
  assert.ok(result.rows.length > 0);
  for (const cell of result.rows[0]) {
    assert.equal(typeof cell, "string");
    assert.equal((cell as string).length, RQL_LIMITS.maxCellChars);
  }
});

test("a cell under the cap reads as before: a text, a list and an object, with no cut", async () => {
  const counted = counting(pool);
  const result = await run(
    counted.pool,
    `select 'a' as c1, jsonb_build_object('k', 1) as c2, array['m', null] as c3, 7::bigint as c4
     from generate_series(1, 250) limit $1::bigint`,
    ["text", "attributes", "text_list", "integer"],
  );
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.rows.length, 250);
  assert.deepEqual(result.rows[0], ["a", { k: 1 }, ["m", null], 7]);
  assert.equal(result.truncated, false);
});

function run(on: RqlPool, sql: string, types: RqlType[]) {
  const compiled: RqlCompiled = {
    ok: true,
    sql,
    params: [RQL_LIMITS.maxLimit],
    limitParam: 0,
    columns: types.map((type, i) => ({ name: `c${i + 1}`, type })),
    table: "traces",
    window: { from: NOW.toISOString(), to: NOW.toISOString() },
    limit: RQL_LIMITS.maxLimit,
    ownLimit: true,
    oneRow: false,
  };
  return runRql(
    compiled,
    { projectId: PROJECT },
    {
      executor: createPgRqlExecutor(on),
      gate: createRqlGate(),
      places: createRqlPlaces(RQL_POOL_PLACES),
      organizationOf: async () => PROJECT,
      observe: async () => {},
    },
  );
}

/** The pool, with a count of the bytes of every row a FETCH gave: what the executor holds. */
function counting(inner: RqlPool) {
  let held = 0;
  let fetches = 0;
  const counted: RqlPool = {
    async connect() {
      const client = await inner.connect();
      return {
        async query(query) {
          const result = await client.query(query);
          if (query.text.startsWith("fetch")) {
            fetches++;
            held += Buffer.byteLength(JSON.stringify(result.rows));
          }
          return result;
        },
        release: (destroy) => client.release(destroy),
      };
    },
  };
  return { pool: counted, held: () => held, fetches: () => fetches };
}
