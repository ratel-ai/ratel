import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import type { DrainStep } from "@/lib/contracts/registry";
import { type DrainCronDeps, dataRetentionEnabled, runDrainTick } from "./drain";
import type { BackgroundObservabilityDeps } from "./observability";

/** The settings `env` resolves to (`web/src/config.ts`). */
const config = (env: Record<string, string> = {}) => resolveConfig({ env });

function observability() {
  const events: Array<{
    event: string;
    context: Record<string, unknown>;
    properties: Record<string, unknown>;
  }> = [];
  const captures: Array<{
    error: unknown;
    distinctId: string;
    properties: Record<string, unknown>;
  }> = [];
  const logs: unknown[][] = [];
  let now = 1_000;
  const deps: BackgroundObservabilityDeps = {
    trackServerEvent: async (event, context, properties) => {
      events.push({ event, context, properties: properties ?? {} });
    },
    reportServerException: (error, distinctId, properties) => {
      captures.push({ error, distinctId, properties });
    },
    now: () => (now += 10),
    logError: (...args) => logs.push(args),
  };
  return { deps, events, captures, logs };
}

function step(
  name: string,
  phase: DrainStep["phase"],
  run: DrainStep["run"],
  retentionOnly?: boolean,
): DrainStep {
  return { name, phase, run, ...(retentionOnly ? { retentionOnly } : {}) };
}

function tick(order: string[], overrides: Partial<DrainCronDeps> = {}): DrainCronDeps {
  return {
    steps: [
      step("after_one", "after", async () => {
        order.push("after_one");
        return 2;
      }),
      step("before_one", "before", async () => {
        order.push("before_one");
        return { enqueued: 1 };
      }),
      step(
        "prune",
        "after",
        async () => {
          order.push("prune");
          return 7;
        },
        true,
      ),
    ],
    drainProjectJobs: async () => {
      order.push("drain");
      return { done: 3, failed: 1 };
    },
    retentionEnabled: true,
    ...overrides,
  };
}

test("before steps run, then the drain, then after steps; results land in the summary", async () => {
  const order: string[] = [];
  const observed = observability();
  const summary = await runDrainTick(tick(order, { observability: observed.deps }));

  assert.deepEqual(order, ["before_one", "drain", "after_one", "prune"]);
  assert.equal(summary.ok, true);
  assert.deepEqual(summary.steps, { before_one: { enqueued: 1 }, after_one: 2, prune: 7 });
  assert.equal(summary.done, 3);
  assert.equal(summary.failed, 1);
  assert.equal(summary.retention, true);
  assert.equal(summary.errors, undefined);
});

test("retention-only steps are skipped, and reported as skipped, when retention is off", async () => {
  const order: string[] = [];
  const summary = await runDrainTick(
    tick(order, { retentionEnabled: false, observability: observability().deps }),
  );
  assert.deepEqual(order, ["before_one", "drain", "after_one"]);
  assert.equal(summary.steps.prune, "skipped");
  assert.equal(summary.retention, false);
});

test("one failing step is recorded under its name and the tick stays ok", async () => {
  const order: string[] = [];
  const thrown = new Error("sweep exploded");
  const observed = observability();
  const deps = tick(order, { observability: observed.deps });
  deps.steps.unshift(
    step("broken", "before", async () => {
      throw thrown;
    }),
  );
  const summary = await runDrainTick(deps);

  assert.equal(summary.ok, true);
  assert.deepEqual(order, ["before_one", "drain", "after_one", "prune"]);
  assert.equal(summary.steps.broken, null);
  assert.deepEqual(summary.errors, { broken: "sweep exploded" });
});

/** A tick of one step, with its own failure streaks, warnings and no wait before a retry. */
function oneStep(run: DrainStep["run"], fields: Partial<DrainStep> = {}) {
  const observed = observability();
  const warnings: Array<{ message: string; fields: Record<string, unknown> }> = [];
  const waits: number[] = [];
  const deps: DrainCronDeps = {
    steps: [{ ...step("flaky", "after", run), ...fields }],
    drainProjectJobs: async () => ({ done: 0, failed: 0 }),
    retentionEnabled: true,
    observability: observed.deps,
    stepFailures: new Map(),
    logWarn: (message, f) => warnings.push({ message, fields: f }),
    sleep: async (ms) => {
      waits.push(ms);
    },
  };
  return { deps, observed, warnings, waits };
}

test("a step that fails once logs a warning with its name and reports nothing", async () => {
  const thrown = new Error("sweep exploded");
  const { deps, observed, warnings } = oneStep(async () => {
    throw thrown;
  });
  await runDrainTick(deps);

  assert.deepEqual(observed.captures, []);
  assert.deepEqual(warnings, [
    {
      message: "drain step failed",
      fields: { step: "flaky", consecutive_failures: 1, err: thrown },
    },
  ]);
});

test("a step that fails in two ticks in a row is reported, and each failure after it", async () => {
  const thrown = new Error("sweep exploded");
  const { deps, observed } = oneStep(async () => {
    throw thrown;
  });
  await runDrainTick(deps);
  await runDrainTick(deps);
  await runDrainTick(deps);

  assert.deepEqual(observed.captures, [
    {
      error: thrown,
      distinctId: "system:cron",
      properties: { step: "flaky", consecutive_failures: 2 },
    },
    {
      error: thrown,
      distinctId: "system:cron",
      properties: { step: "flaky", consecutive_failures: 3 },
    },
  ]);
});

test("a step that works again starts its count again", async () => {
  let runs = 0;
  const { deps, observed } = oneStep(async () => {
    runs++;
    if (runs === 2) return 1;
    throw new Error("sweep exploded");
  });
  await runDrainTick(deps); // fails
  await runDrainTick(deps); // works
  await runDrainTick(deps); // fails: the first of a new streak
  assert.deepEqual(observed.captures, []);
});

test("a step marked safe to retry runs once more after a short-lived failure", async () => {
  let runs = 0;
  const { deps, observed, warnings, waits } = oneStep(
    async () => {
      runs++;
      if (runs === 1) throw new Error("Timeout error.");
      return 5;
    },
    { retryOnTransient: true },
  );
  const summary = await runDrainTick(deps);

  assert.equal(runs, 2);
  assert.equal(summary.steps.flaky, 5);
  assert.equal(summary.errors, undefined);
  assert.equal(waits.length, 1);
  assert.ok((waits[0] ?? 0) > 0);
  assert.deepEqual(observed.captures, []);
  assert.equal(warnings[0]?.message, "drain step retried");
  assert.equal(warnings[0]?.fields.step, "flaky");
});

test("a retry that fails too is one failure of the tick", async () => {
  let runs = 0;
  const { deps, observed } = oneStep(
    async () => {
      runs++;
      throw new Error("Timeout error.");
    },
    { retryOnTransient: true },
  );
  await runDrainTick(deps);
  assert.equal(runs, 2);
  assert.deepEqual(observed.captures, []);
  await runDrainTick(deps);
  assert.equal(runs, 4);
  assert.equal(observed.captures.length, 1);
});

test("no retry for a step not marked safe, nor for a failure that is not short-lived", async () => {
  let unmarked = 0;
  await runDrainTick(
    oneStep(async () => {
      unmarked++;
      throw new Error("Timeout error.");
    }).deps,
  );
  assert.equal(unmarked, 1);

  let slow = 0;
  const statementTimeout = Object.assign(
    new Error("canceling statement due to statement timeout"),
    { code: "57014" },
  );
  await runDrainTick(
    oneStep(
      async () => {
        slow++;
        throw new Error("Failed query: select 1\nparams: ", { cause: statementTimeout });
      },
      { retryOnTransient: true },
    ).deps,
  );
  assert.equal(slow, 1);
});

test("the heartbeat event always fires, flat numbers included, and a drain failure marks it not ok", async () => {
  const observed = observability();
  const ok = await runDrainTick(tick([], { observability: observed.deps }));
  assert.deepEqual(observed.events, [
    {
      event: "cron_drain_completed",
      context: { distinctId: "system:cron" },
      properties: {
        ok: true,
        done: 3,
        failed: 1,
        retention: true,
        duration_ms: ok.duration_ms,
        enqueued: 1,
        after_one: 2,
        prune: 7,
      },
    },
  ]);

  const second = observability();
  const failed = await runDrainTick(
    tick([], {
      observability: second.deps,
      drainProjectJobs: async () => {
        throw new Error("database gone");
      },
    }),
  );
  assert.equal(failed.ok, false);
  assert.equal(failed.error, "database gone");
  assert.equal(second.events[0]?.properties.ok, false);
  assert.equal(second.events[0]?.properties.error, "database gone");
});

test("the heartbeat carries upstream's per-area error lists; a step upstream did not isolate is under otherErrors", async () => {
  const observed = observability();
  const failing = (name: string, message: string) =>
    step(name, "after", async () => {
      throw new Error(message);
    });
  const summary = await runDrainTick(
    tick([], {
      observability: observed.deps,
      steps: [
        failing("trace_summary_refresh", "refresh failed"),
        failing("trace_summary_prune", "prune failed"),
        failing("match_quality_sweep", "sweep failed"),
        failing("sealed_import_expiry", "expiry failed"),
        failing("otel_spans_prune", "spans failed"),
      ],
    }),
  );
  assert.equal(summary.ok, true);
  const heartbeat = observed.events[0]?.properties ?? {};
  assert.deepEqual(heartbeat.traceSummaryErrors, [
    "trace_summary_refresh: refresh failed",
    "trace_summary_prune: prune failed",
  ]);
  assert.deepEqual(heartbeat.matchQualityErrors, ["match_quality_sweep: sweep failed"]);
  assert.deepEqual(heartbeat.traceSignalErrors, ["sealed_import_expiry: expiry failed"]);
  assert.deepEqual(heartbeat.otherErrors, ["otel_spans_prune: spans failed"]);
  assert.equal("errors" in heartbeat, false, "no comma list: upstream's arrays only");
  assert.equal("qualityErrors" in heartbeat, false, "an area with no failure is left out");
});

test("DATA_RETENTION_ENABLED decides when set, in every edition", async () => {
  const install = async () => "on";
  for (const edition of ["Ratel OSS", "Ratel"]) {
    const at = (env: Record<string, string>) =>
      dataRetentionEnabled({ config: config(env), edition, readInstallDefault: install });
    assert.equal(await at({ DATA_RETENTION_ENABLED: "0" }), false);
    assert.equal(await at({ DATA_RETENTION_ENABLED: "1" }), true);
    assert.equal(await at({ DATA_RETENTION_ENABLED: " 1 " }), true);
  }
});

test("a tick asks a retention function once, and a failed answer deletes nothing", async () => {
  const order: string[] = [];
  let asked = 0;
  const summary = await runDrainTick(
    tick(order, {
      retentionEnabled: async () => {
        asked += 1;
        throw new Error("database down");
      },
      observability: observability().deps,
    }),
  );
  assert.equal(asked, 1);
  assert.equal(summary.retention, false);
  assert.equal(summary.steps.prune, "skipped");
});

test("the heartbeat's error lists carry a failed query without its parameters", async () => {
  const observed = observability();
  const summary = await runDrainTick(
    tick([], {
      observability: observed.deps,
      stepFailures: new Map(),
      logWarn: () => {},
      steps: [
        step("trace_summary_refresh", "after", async () => {
          throw new Error("Failed query: select 1 where id = $1\nparams: project-a");
        }),
      ],
    }),
  );
  assert.deepEqual(observed.events[0]?.properties.traceSummaryErrors, [
    "trace_summary_refresh: Failed query: select 1 where id = $1",
  ]);
  // The summary keeps the full text.
  assert.equal(
    summary.errors?.trace_summary_refresh,
    "Failed query: select 1 where id = $1\nparams: project-a",
  );
});
