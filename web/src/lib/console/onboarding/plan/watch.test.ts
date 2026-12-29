import assert from "node:assert/strict";
import { test } from "node:test";
import { startWatching, type WatchDeps, type WatchFacts, watchSignals } from "./watch";

const NEW: WatchFacts = {
  baseline: { errorRate: null, dailyCost: null, p95Ms: null },
  scorer: { content: false, p95Ms: null },
  judge: false,
};

/** A number and its unit do not part on two lines: the space between them is not a plain one. */
const plain = (text: string) => text.replaceAll("\u00a0", " ");

test("a new project gets two alerts and one scorer that needs no model", () => {
  assert.deepEqual(
    watchSignals(NEW).map(({ kind, name, detail }) => [kind, name, plain(detail)]),
    [
      ["alert", "Runs fail", "Above 5% over 1 hour"],
      ["alert", "Runs get slow", "Above 30 s over 1 hour"],
      ["scorer", "Runs without errors", "Fails a run that ends in an error."],
    ],
  );
});

test("the lines come from the project's runs once it has enough, and a judge once it can read them", () => {
  const signals = watchSignals({
    baseline: { errorRate: 0.045, dailyCost: 3, p95Ms: 4_300 },
    scorer: { content: true, p95Ms: 4_300 },
    judge: true,
  });
  assert.deepEqual(
    signals.map(({ id, detail }) => [id, plain(detail)]),
    [
      ["errors", "Above 9% over 1 hour"],
      ["latency", "Above 9 s over 1 hour"],
      ["answers", "A model checks the agent did what was asked."],
    ],
  );
  const noModel = watchSignals({ ...NEW, scorer: { content: true, p95Ms: null } });
  assert.equal(noModel.at(-1)?.id, "no-errors");
});

function project(given: Partial<WatchDeps> = {}) {
  const alerts: { name: string; destinationIds: readonly string[] }[] = [];
  const scorers: string[] = [];
  const deps: WatchDeps = {
    existing: async () => ({
      alert: new Set(alerts.map(({ name }) => name)),
      scorer: new Set(scorers),
    }),
    destinations: async () => ({ ids: ["d1"] }),
    createAlert: async ({ name, destinationIds }) => {
      alerts.push({ name, destinationIds });
      return { ok: true };
    },
    createScorer: async ({ name }) => {
      scorers.push(name);
      return { ok: true };
    },
    ...given,
  };
  return {
    alerts,
    scorers,
    start: (...ids: string[]) =>
      startWatching(
        watchSignals(NEW).filter(({ id }) => ids.includes(id)),
        deps,
      ),
    given: (signals: unknown) => startWatching(signals, deps),
  };
}

test("only the chosen signals are made, with the project's destinations", async () => {
  const p = project();
  assert.deepEqual(await p.start("errors", "no-errors"), {
    ok: true,
    made: ["errors", "no-errors"],
    failed: [],
  });
  assert.deepEqual(p.alerts, [{ name: "Runs fail", destinationIds: ["d1"] }]);
  assert.deepEqual(p.scorers, ["Runs without errors"]);
  assert.equal((await p.start("nope")).ok, false);
});

test("one that fails is named, and the others are made", async () => {
  let asked = 0;
  const p = project({
    createAlert: async () => {
      asked += 1;
      if (asked === 1) throw new Error("no database");
      return { ok: false, error: "This project has 50 alerts." };
    },
  });
  assert.deepEqual(await p.start("errors", "latency", "no-errors"), {
    ok: true,
    made: ["no-errors"],
    failed: [
      { id: "errors", name: "Runs fail", error: "Try again." },
      { id: "latency", name: "Runs get slow", error: "This project has 50 alerts." },
    ],
  });
});

test("a Slack channel that refuses leaves the alerts in the console", async () => {
  const p = project({ destinations: async () => ({ ids: [], problem: "Not in the channel." }) });
  const result = await p.start("errors");
  assert.ok(result.ok && result.problem === "Not in the channel." && result.made.length === 1);
  assert.deepEqual(p.alerts[0]?.destinationIds, []);
});

test("a signal that the project has already is not made again", async () => {
  const p = project();
  await p.start("errors", "no-errors");
  const again = await p.start("errors", "latency", "no-errors");
  assert.ok(again.ok);
  assert.deepEqual(again.made, ["errors", "latency", "no-errors"]);
  assert.deepEqual(
    p.alerts.map(({ name }) => name),
    ["Runs fail", "Runs get slow"],
  );
  assert.deepEqual(p.scorers, ["Runs without errors"]);
});

test("what the card showed is made, also when the project would now suggest another signal", async () => {
  const p = project();
  const shown = watchSignals(NEW);
  const now = watchSignals({ ...NEW, scorer: { content: true, p95Ms: null }, judge: true });
  assert.notDeepEqual(shown, now);
  const result = await p.given(shown);
  assert.ok(result.ok);
  assert.deepEqual(result.made, ["errors", "latency", "no-errors"]);
});

test("signals that are not of this shape are refused, and none is made", async () => {
  const p = project();
  const [first] = watchSignals(NEW);
  for (const signals of ["errors", ["errors"], [first, null], Array(11).fill(first)]) {
    assert.equal((await p.given(signals)).ok, false);
  }
  assert.deepEqual(p.alerts, []);
});
