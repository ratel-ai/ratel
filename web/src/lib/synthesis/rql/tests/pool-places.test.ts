import assert from "node:assert/strict";
import { test } from "node:test";
import { RQL_LIMITS, type RqlCompiled } from "../compile";
import type { RqlCheckedQuery } from "../domain/compile";
import type { RqlExecutor } from "../ports/executor";
import {
  createRqlGate,
  createRqlPlaces,
  RQL_PARALLEL_QUERIES,
  RQL_PLACES_PER_ORGANIZATION,
  RQL_POOL_PLACES,
  runRql,
} from "../run";
import { endsAtOnce, idle, stopClock } from "./test-support";

/**
 * The places of RQL: one organization holds fewer than every place, on all its projects and paths
 * together, so a query of another organization gets its answer with no wait. The clock stands
 * still unless a test moves it: no wait ends because the machine is slow.
 */

const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const A1 = "11111111-1111-4111-8111-111111111111";
const A2 = "22222222-2222-4222-8222-222222222222";
const B1 = "33333333-3333-4333-8333-333333333333";
const ORGANIZATIONS: Record<string, string> = { [A1]: ORG_A, [A2]: ORG_A, [B1]: ORG_B };
const NOW = new Date("2026-11-25T12:00:00.000Z");

stopClock();

test("a second organization gets its answer with no wait while two projects of another hold their places", async () => {
  const pool = heldExecutor();
  const deps = {
    executor: pool.executor,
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
    Array.from({ length: runs }, () => runRql(compiled(), { projectId, alert }, { ...deps, gate })),
  );
  assert.ok(
    holders.length > RQL_PARALLEL_QUERIES,
    "organization A asks for more than there are places",
  );
  await idle();
  assert.equal(
    pool.most(),
    RQL_PLACES_PER_ORGANIZATION,
    `the places of organization A, of the ${RQL_PARALLEL_QUERIES} of the process`,
  );

  const result = await endsAtOnce(
    runRql(compiled(), { projectId: B1 }, { ...deps, gate: createRqlGate() }),
  );
  assert.ok(result.ok, `organization B got ${JSON.stringify(result)}`);

  pool.letGo();
  for (const holder of holders) assert.ok((await holder).ok, "each waiting query ran in its turn");
});

/** An executor whose runs of organization A do not answer before `letGo`; it counts the runs at once. */
function heldExecutor() {
  let inUse = 0;
  let most = 0;
  let open: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    open = resolve;
  });
  const executor: RqlExecutor = {
    async execute({ projectId }) {
      inUse++;
      most = Math.max(most, inUse);
      try {
        if (ORGANIZATIONS[projectId] === ORG_A) await held;
        return [];
      } finally {
        inUse--;
      }
    },
  };
  return { executor, most: () => most, letGo: () => open() };
}

/** A compiled query of one text column: only the runner's own bounds apply. */
function compiled(): RqlCompiled {
  return {
    ok: true,
    query: {} as RqlCheckedQuery,
    columns: [{ name: "x", type: "text" }],
    table: "traces",
    window: { from: NOW.toISOString(), to: NOW.toISOString() },
    limit: 10,
    ownLimit: false,
    oneRow: false,
  };
}
