import assert from "node:assert/strict";
import { test } from "node:test";
import { metricQuery } from "@/lib/contracts/query";
import { formOf } from "@/lib/views/dashboards/widget";
import { breaches, evaluationIntervalMs, evaluationWindow, nextState } from "./domain";
import { alertFormQuery, parseAlertQuery, parseRule, sqlAlertProblem } from "./parse-rule";

const ABOVE = { operator: "above", threshold: 10 } as const;
const BELOW = { operator: "below", threshold: 10 } as const;
const OK = { state: "ok", firing: false } as const;
const ALERTING = { state: "alerting", firing: true } as const;
const at = (value: number) => ({ value });
const NO_ROWS = { value: null };

test("above and below are strict", () => {
  assert.deepEqual(
    [9, 10, 11].map((v) => breaches(v, ABOVE)),
    [false, false, true],
  );
  assert.deepEqual(
    [9, 10, 11].map((v) => breaches(v, BELOW)),
    [true, false, false],
  );
});

test("crossing fires once, coming back recovers once", () => {
  assert.deepEqual(nextState(OK, ABOVE, at(11)), {
    state: "alerting",
    firing: true,
    value: 11,
    changed: true,
    notice: "fire",
  });
  assert.deepEqual(nextState(ALERTING, ABOVE, at(9)), {
    state: "ok",
    firing: false,
    value: 9,
    changed: true,
    notice: "recovery",
  });
});

test("an unchanged state writes no history and says nothing", () => {
  for (const [current, value] of [
    [OK, 1],
    [ALERTING, 99],
  ] as const) {
    const next = nextState(current, ABOVE, at(value));
    assert.deepEqual([next.changed, next.notice], [false, null]);
  }
  const still = nextState({ state: "no_data", firing: false }, ABOVE, NO_ROWS);
  assert.deepEqual([still.changed, still.notice], [false, null]);
});

test("no value is no data, without a message; 0 is a value", () => {
  const none = nextState(OK, BELOW, NO_ROWS);
  assert.deepEqual(
    [none.state, none.value, none.changed, none.notice],
    ["no_data", null, true, null],
  );
  const zero = nextState(OK, BELOW, at(0));
  assert.deepEqual([zero.state, zero.value, zero.notice], ["alerting", 0, "fire"]);
});

test("an alert that loses its data neither fires twice nor loses its recovery", () => {
  const lost = nextState(ALERTING, ABOVE, NO_ROWS);
  assert.deepEqual([lost.state, lost.firing, lost.notice], ["no_data", true, null]);
  assert.equal(nextState(lost, ABOVE, at(11)).notice, null);
  assert.equal(nextState(lost, ABOVE, at(9)).notice, "recovery");
});

test("the window ends now; a day is read less often", () => {
  const now = new Date("2026-11-24T10:00:00Z");
  assert.equal(evaluationWindow(15, now).since.toISOString(), "2026-11-24T09:45:00.000Z");
  assert.ok(evaluationIntervalMs(5) < 60_000);
  assert.ok(evaluationIntervalMs(1440) > 60_000);
});

test("a rule from outside is checked like a widget", async () => {
  const draft = {
    name: " Slow ",
    query: metricQuery("latency", "p95", { filters: { models: ["a"] } }),
    operator: "above",
    threshold: 1000,
    windowMinutes: 5,
    destinationIds: [],
  };
  const parsed = await parseRule(draft, { content: "allowed" });
  assert.ok(parsed.ok);
  // A metric is kept as RQL with the metric as its form.
  assert.deepEqual(parsed.draft, {
    ...draft,
    name: "Slow",
    query: alertFormQuery(formOf(draft.query)),
  });
  // Pins are kept as given; absent, an update keeps the rule's.
  const pins = ["11111111-1111-4111-8111-111111111111"];
  const pinned = await parseRule({ ...draft, dashboardIds: pins }, { content: "allowed" });
  assert.deepEqual(pinned.ok && pinned.draft.dashboardIds, pins);
  const refused: [Record<string, unknown>, RegExp][] = [
    [{ name: " " }, /name/],
    [{ name: "x".repeat(81) }, /80/],
    [{ operator: "equal" }, /invalid/],
    [{ threshold: -1 }, /threshold/],
    [{ dashboardIds: ["not-an-id"] }, /pin 10 dashboards/],
    [{ dashboardIds: Array(11).fill("11111111-1111-4111-8111-111111111111") }, /pin 10/],
    [{ threshold: Number.NaN }, /threshold/],
    [{ windowMinutes: 7 }, /invalid/],
    [{ query: { metric: "latency", aggregation: "p95", filter: {} } }, /Unknown query kind/],
    [{ query: metricQuery("nope" as never, "p95") }, /Unknown measure/],
    [{ query: metricQuery("latency", "sum") }, /aggregated/],
    [{ query: metricQuery("latency", "p95", { dimensions: ["model"] }) }, /cannot be grouped/],
  ];
  for (const [change, error] of refused) {
    const result = await parseRule({ ...draft, ...change }, { content: "allowed" });
    assert.ok(!result.ok);
    assert.match(result.error, error);
  }
});

test("an alert name is one line of text: no control character and no direction mark", async () => {
  const draft = {
    name: "Slow",
    query: metricQuery("latency", "p95"),
    operator: "above",
    threshold: 2000,
    windowMinutes: 15,
    destinationIds: [],
  };
  for (const name of ["Slow *p95* (eu-west_1) ~ über 2 s", "遅い応答 🚨"])
    assert.ok((await parseRule({ ...draft, name }, { content: "allowed" })).ok, name);
  for (const name of [
    "Slow\n*Recovered*",
    "Slow\rdown",
    "Slow\tdown",
    "Slow\u0000",
    "Slow\u001b[2K",
    "Slow\u007f",
    "Slow\u0085",
    "Slow\u2028down",
    "Slow\u202Egnp.exe",
    "Slow\u2066down",
    "Slow\u200Fdown",
  ]) {
    const result = await parseRule({ ...draft, name }, { content: "allowed" });
    assert.ok(!result.ok, JSON.stringify(name));
    assert.match(result.error, /one line of plain text/);
  }
});

test("an alert takes a query of kind sql", () => {
  const query = { version: 1, kind: "sql", text: "select count(*) from traces", rqlVersion: 1 };
  assert.deepEqual(parseAlertQuery(query), {
    ok: true,
    query,
  });
});

test("RQL text is an alert when it gives one row with one number", async () => {
  const now = new Date("2026-11-25T12:00:00Z");
  assert.equal(
    await sqlAlertProblem("select count(*) from traces where has_error", {
      now,
      content: "allowed",
    }),
    null,
  );
  assert.equal(
    await sqlAlertProblem("select avg(duration_ms) / 1000 from traces", {
      now,
      content: "allowed",
    }),
    null,
  );
  for (const [text, problem] of [
    ["select count(*), max(cost_usd) from traces", /gives 2 columns/],
    ["select max(service_name) from traces", /is text/],
    ["select count(*) from traces group by environment", /can give many rows/],
    ["select cost_usd from traces", /can give many rows/],
    ["select nope from traces", /Fix: /],
  ] as const)
    assert.match(
      (await sqlAlertProblem(text, { now, content: "allowed" }))?.error ?? "",
      problem,
      text,
    );
});
