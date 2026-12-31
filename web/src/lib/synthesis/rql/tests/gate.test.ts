import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { QUERY_VERSION, type SqlQuery } from "@/lib/contracts/query";
import { QueryError } from "@/lib/synthesis/metrics/query";
import { inProcessAstParser } from "../adapters/pgsql-ast-parser";
import { RQL_LIMITS, RQL_VERSION } from "../compile";
import { createRqlGate, createRqlPlaces } from "../domain/gate";
import type { RqlExecution } from "../ports/executor";
import { sqlQueryRunner } from "../query";
import { RQL_POOL_PLACES } from "../run";
import { idle } from "./test-support";

/**
 * The RQL gate: places of a project, a queue in order, a wait that ends, and the alert path. The
 * time of a wait is mocked: it moves only when a test moves it (`endsAfter`), so no test reads the
 * time of the machine.
 */

const P = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-11-25T12:00:00.000Z");
const SCOPE = {
  content: "allowed" as const,
  since: new Date(NOW.getTime() - 3_600_000),
  until: NOW,
};
const NO_DB = {} as never;
const query: SqlQuery = {
  version: QUERY_VERSION,
  kind: "sql",
  text: "select count(*) from traces",
  rqlVersion: RQL_VERSION,
};

mock.timers.enable({ apis: ["setTimeout"] });

/** `wait` holds until `ms` of the mocked time passed, not less, and then gives no place. */
async function endsAfter(ms: number, wait: Promise<unknown>): Promise<void> {
  const ends: unknown[] = [];
  void wait.then((place) => ends.push(place));
  mock.timers.tick(ms - 1);
  await idle();
  assert.deepEqual(ends, [], `the wait holds for ${ms} ms`);
  mock.timers.tick(1);
  await idle();
  assert.deepEqual(ends, [undefined], `the wait ends after ${ms} ms, with no place`);
}

/** What a run of a test shares with no other test: its places of the pool, and no read of a database. */
const alone = () => ({
  places: createRqlPlaces(RQL_POOL_PLACES),
  organizationOf: async () => undefined,
  observe: async () => {},
});

test("a wait for a place gives up after its time, and frees nothing", async () => {
  const gate = createRqlGate(1);
  const leave = gate.enter(P);
  assert.ok(leave);
  await endsAfter(40, gate.wait(P, 40));
  leave();
  assert.ok(gate.enter(P), "the place is free again");
});

test("waiting queries get their places in the order they asked", async () => {
  const gate = createRqlGate(1);
  const first = gate.enter(P);
  assert.ok(first);
  const order: number[] = [];
  const waits = [1, 2, 3].map((n) =>
    gate.wait(P, 1000).then((leave) => {
      order.push(n);
      return leave;
    }),
  );
  first();
  for (const wait of waits) (await wait)?.();
  assert.deepEqual(order, [1, 2, 3]);
});

test("enter refuses while queries wait, so a newcomer never jumps the queue", async () => {
  const gate = createRqlGate(1);
  const first = gate.enter(P);
  assert.ok(first);
  const waiting = gate.wait(P, 1000);
  first();
  assert.equal(gate.enter(P), undefined, "the waiting query takes the freed place");
  (await waiting)?.();
});

test("an alert read runs with the alert timeout, and a busy alert path names its own limit", async () => {
  const runs: RqlExecution[] = [];
  const runner = sqlQueryRunner({
    run: {
      ...alone(),
      executor: { execute: async (run) => (runs.push(run), [[1]]) },
      gate: createRqlGate(),
    },
    alertGate: createRqlGate(1),
    parser: inProcessAstParser,
  });
  await runner(P, query, { ...SCOPE, purpose: "alert" }, NO_DB);
  assert.equal(runs[0]?.timeoutMs, RQL_LIMITS.alertTimeoutMs);
  await runner(P, query, SCOPE, NO_DB);
  assert.equal(runs[1]?.timeoutMs, RQL_LIMITS.timeoutMs);

  const full = { enter: () => undefined, wait: async () => undefined };
  const busy = sqlQueryRunner({
    run: { gate: createRqlGate(), observe: async () => {} },
    alertGate: full,
  });
  await assert.rejects(
    busy(P, query, { ...SCOPE, purpose: "alert" }, NO_DB),
    (error: unknown) =>
      error instanceof QueryError &&
      error.detail?.code === "rql_busy" &&
      /1 query at the same time/.test(error.message),
  );
});

/** An executor that holds each run until `release`, and counts the runs that reached it. */
function heldExecutor() {
  const runs: RqlExecution[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    runs,
    release: () => release(),
    executor: {
      execute: async (run: RqlExecution) => (runs.push(run), await held, [[1]]),
    },
  };
}

test("a console widget path runs 4 queries of a project at the same time, and a fifth waits for a place", async () => {
  assert.equal(RQL_LIMITS.parallelConsoleQueriesPerProject, 4);
  const { runs, release, executor } = heldExecutor();
  // The gates of this process: what a dashboard, Explore and get_dashboard take.
  const runner = sqlQueryRunner({ run: { ...alone(), executor }, parser: inProcessAstParser });
  const reads = Array.from({ length: RQL_LIMITS.parallelConsoleQueriesPerProject + 1 }, () =>
    runner(P, query, SCOPE, NO_DB),
  );
  await idle();
  assert.equal(runs.length, RQL_LIMITS.parallelConsoleQueriesPerProject, "the fifth waits");
  release();
  await Promise.all(reads);
  assert.equal(runs.length, RQL_LIMITS.parallelConsoleQueriesPerProject + 1, "then it runs");
});

test("run_rql of an agent stops at 2 queries of a project, apart from the console's places", async () => {
  assert.equal(RQL_LIMITS.parallelQueriesPerProject, 2);
  const { runs, release, executor } = heldExecutor();
  const runner = sqlQueryRunner({ run: { ...alone(), executor }, parser: inProcessAstParser });
  const agent = { ...SCOPE, purpose: "agent" as const };
  const reads = Array.from({ length: RQL_LIMITS.parallelQueriesPerProject + 1 }, () =>
    runner(P, query, agent, NO_DB),
  );
  await idle();
  assert.equal(runs.length, RQL_LIMITS.parallelQueriesPerProject, "the third waits");
  // A console read of the same project takes a place of its own path.
  const widget = runner(P, query, SCOPE, NO_DB);
  await idle();
  assert.equal(runs.length, RQL_LIMITS.parallelQueriesPerProject + 1);
  release();
  await Promise.all([...reads, widget]);
});

test("a busy run_rql names the 2 queries of its own path", async () => {
  const full = { enter: () => undefined, wait: async () => undefined };
  const runner = sqlQueryRunner({
    run: { observe: async () => {} },
    agentGate: full,
  });
  await assert.rejects(
    runner(P, query, { ...SCOPE, purpose: "agent" }, NO_DB),
    (error: unknown) =>
      error instanceof QueryError &&
      error.detail?.code === "rql_busy" &&
      /2 queries at the same time/.test(error.message),
  );
});

// The places of the pool: for all organizations together, taken in turns.

const ORG_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORG_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const a = (projectId = "a1") => ({ organizationId: ORG_A, projectId });
const b = (projectId = "b1") => ({ organizationId: ORG_B, projectId });

test("one organization holds its cap of places at most, and another still gets one", async () => {
  const places = createRqlPlaces({ total: 4, perOrganization: 3, alertsPerOrganization: 1 });
  const held = [];
  for (const project of ["a1", "a2", "a1"]) held.push(await places.wait(a(project), 20));
  assert.ok(held.every(Boolean));
  // The cap is of the whole organization.
  await endsAfter(20, places.wait(a("a2"), 20));
  assert.ok(await places.wait(b(), 20), "organization B has a place");
});

test("an alert query has a place of its own in its organization, and never more than its cap", async () => {
  const places = createRqlPlaces({ total: 4, perOrganization: 2, alertsPerOrganization: 1 });
  assert.ok(await places.wait(a(), 20));
  assert.ok(await places.wait(a(), 20));
  assert.ok(await places.wait({ ...a(), alert: true }, 20), "the runs took no alert place");
  await endsAfter(20, places.wait({ ...a(), alert: true }, 20));
});

test("a wait for a place of the pool gives up after its time, and takes nothing", async () => {
  const places = createRqlPlaces({ total: 1, perOrganization: 1, alertsPerOrganization: 1 });
  const leave = await places.wait(a(), 20);
  assert.ok(leave);
  await endsAfter(40, places.wait(b(), 40));
  leave();
  assert.ok(await places.wait(b(), 20), "the place is free again");
});

test("the waiting organizations take the free places in turns, however many callers of one wait", async () => {
  const places = createRqlPlaces({ total: 1, perOrganization: 1, alertsPerOrganization: 1 });
  let leave = await places.wait(a(), 20);
  assert.ok(leave);
  const order: string[] = [];
  const ask = (owner: { organizationId: string; projectId: string }, name: string) =>
    places.wait(owner, 1000).then((free) => {
      order.push(name);
      return free;
    });
  // The callers of A wait before the callers of B ask.
  const waits = [ask(a(), "a-1"), ask(a(), "a-2"), ask(b(), "b-1"), ask(b(), "b-2")];
  const turns = [waits[2], waits[0], waits[3], waits[1]];
  for (const turn of turns) {
    leave();
    leave = await turn;
    assert.ok(leave);
  }
  leave();
  // Each free place goes to the organization served longest ago, not to the first caller.
  assert.deepEqual(order, ["b-1", "a-1", "b-2", "a-2"]);
});

test("in one organization, the project that holds fewer places is served first", async () => {
  const places = createRqlPlaces({ total: 2, perOrganization: 2, alertsPerOrganization: 1 });
  const first = await places.wait(a("a1"), 20);
  const second = await places.wait(a("a1"), 20);
  assert.ok(first && second);
  const order: string[] = [];
  const waits = ["a1", "a2"].map((project) =>
    places.wait(a(project), 1000).then((leave) => {
      order.push(project);
      return leave;
    }),
  );
  first();
  await idle();
  assert.deepEqual(order, ["a2"], "a1 still holds a place, a2 holds none");
  second();
  for (const wait of waits) (await wait)?.();
});
