import assert from "node:assert/strict";
import { test } from "node:test";
import { RQL_POOL_MAX } from "@/lib/platform/db/rql-pool";
import { createPgRqlExecutor, type RqlPool } from "../adapters/pg-executor";
import { RQL_LIMITS, type RqlCompiled } from "../compile";
import {
  createRqlGate,
  createRqlPlaces,
  RQL_PLACES_PER_ORGANIZATION,
  RQL_POOL_PLACES,
  runRql,
} from "../run";

/**
 * The places of the RQL pool: one organization holds fewer than every connection, on all its
 * projects and paths together, so a query of another organization gets its answer within
 * `poolWaitMs`. The statement timeout of a run counts from its connection, not from its wait.
 */

const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const A1 = "11111111-1111-4111-8111-111111111111";
const A2 = "22222222-2222-4222-8222-222222222222";
const B1 = "33333333-3333-4333-8333-333333333333";
const ORGANIZATIONS: Record<string, string> = { [A1]: ORG_A, [A2]: ORG_A, [B1]: ORG_B };
const NOW = new Date("2026-11-25T12:00:00.000Z");

test("a second organization gets its answer within poolWaitMs while two projects of another hold their places", async () => {
  const pool = heldPool(RQL_POOL_MAX, 200);
  const deps = {
    executor: createPgRqlExecutor(pool),
    observe: async () => {},
    organizationOf: async (projectId: string) => ORGANIZATIONS[projectId],
    places: createRqlPlaces(RQL_POOL_PLACES),
  };
  // Every place the two projects of organization A can ask for, on each path: all of them hold.
  const paths = [A1, A2].flatMap((projectId) => [
    {
      projectId,
      gate: createRqlGate(RQL_LIMITS.parallelConsoleQueriesPerProject),
      runs: RQL_LIMITS.parallelConsoleQueriesPerProject,
    },
    {
      projectId,
      gate: createRqlGate(RQL_LIMITS.parallelQueriesPerProject),
      runs: RQL_LIMITS.parallelQueriesPerProject,
    },
    {
      projectId,
      alert: true,
      gate: createRqlGate(RQL_LIMITS.parallelAlertQueriesPerProject),
      runs: RQL_LIMITS.parallelAlertQueriesPerProject,
    },
  ]);
  const holders = paths.flatMap(({ projectId, gate, runs, alert }) =>
    Array.from({ length: runs }, () =>
      runRql(compiled("select 'hold' limit $1"), { projectId, alert }, { ...deps, gate }),
    ),
  );
  assert.ok(holders.length > RQL_POOL_MAX, "organization A asks for more than the pool has");
  await new Promise((resolve) => setTimeout(resolve, 30));

  const started = Date.now();
  const result = await runRql(
    compiled("select 'quick' limit $1"),
    { projectId: B1 },
    { ...deps, gate: createRqlGate() },
  );
  const waited = Date.now() - started;
  assert.ok(result.ok, `organization B got ${JSON.stringify(result)}`);
  assert.ok(waited < RQL_LIMITS.poolWaitMs, `organization B waited ${waited} ms`);
  assert.ok(
    pool.most() <= RQL_PLACES_PER_ORGANIZATION + 1 && RQL_PLACES_PER_ORGANIZATION < RQL_POOL_MAX,
    `organization A held ${pool.most() - 1} of ${RQL_POOL_MAX} connections`,
  );

  pool.letGo();
  for (const holder of holders) assert.ok((await holder).ok, "each waiting query ran in its turn");
});

test("the statement timeout of a run starts when it has its connection", async () => {
  const timeouts: number[] = [];
  const pool: RqlPool = {
    async connect() {
      // The wait for a connection: longer than the timeout of the query.
      await new Promise((resolve) => setTimeout(resolve, 150));
      return {
        query: async ({ text }: { text: string }) => {
          const timeout = /statement_timeout = (\d+)/.exec(text);
          if (timeout) timeouts.push(Number(timeout[1]));
          return { rows: [] };
        },
        release: () => {},
      };
    },
  };
  const rows = await createPgRqlExecutor(pool).execute({
    projectId: A1,
    sql: "select 1",
    params: [],
    timeoutMs: 100,
    maxBytes: RQL_LIMITS.maxResultBytes,
    maxRowBytes: 1000,
    maxHeldBytes: 2 * RQL_LIMITS.maxResultBytes,
  });
  assert.deepEqual(rows, []);
  assert.equal(timeouts[0], 100, "the whole timeout is left after the wait");
});

/**
 * A pool of `max` connections. A connect waits for a free one up to `connectMs`, as `pg-pool`
 * does. A query whose text has `'hold'` does not answer before `letGo`.
 */
function heldPool(max: number, connectMs: number) {
  let inUse = 0;
  let most = 0;
  let open: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  const waiting: (() => void)[] = [];
  const client = {
    query: async ({ text }: { text: string }) => {
      if (text.startsWith("declare") && text.includes("'hold'")) await held;
      return { rows: [] };
    },
    release: () => {
      inUse--;
      waiting.shift()?.();
    },
  };
  const take = () => {
    inUse++;
    most = Math.max(most, inUse);
    return client;
  };
  return {
    most: () => most,
    letGo: () => open(),
    async connect() {
      if (inUse < max) return take();
      return new Promise<typeof client>((resolve, reject) => {
        const next = () => {
          clearTimeout(timer);
          resolve(take());
        };
        const timer = setTimeout(() => {
          waiting.splice(waiting.indexOf(next), 1);
          reject(new Error("timeout exceeded when trying to connect"));
        }, connectMs);
        waiting.push(next);
      });
    },
  } satisfies RqlPool & { most(): number; letGo(): void };
}

/** A compiled query of one text column: only the runner's own bounds apply. */
function compiled(sql: string): RqlCompiled {
  return {
    ok: true,
    sql,
    params: [10],
    limitParam: 0,
    columns: [{ name: "x", type: "text" }],
    table: "traces",
    window: { from: NOW.toISOString(), to: NOW.toISOString() },
    limit: 10,
    ownLimit: false,
    oneRow: false,
  };
}
