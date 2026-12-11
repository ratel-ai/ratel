import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import { type DayBucket, emptyBucket } from "@/lib/readings/trace-signals/signals/project-metrics";
import {
  callsNoTool,
  dailyFor,
  toollessRunHealthOn,
} from "@/lib/readings/trace-signals/toolless-run-health";

const toolless = { runs: 5, completed: 4, stopped: 0, aborted: 0 };
const day = (over: Partial<DayBucket> = {}): DayBucket => ({
  ...emptyBucket("2026-09-01"),
  turns: 5,
  mix: { declared: 0, inferred: 0, otlp: 5 },
  toolless,
  ...over,
});

test("the switch is off by default, and one variable turns it on", async () => {
  const decide = (env: Record<string, string>) =>
    toollessRunHealthOn(
      { projectId: "p" },
      { config: resolveConfig({ env }), edition: "oss", port: undefined },
    );
  assert.equal(await decide({}), false);
  assert.equal(await decide({ FF_TOOLLESS_RUN_HEALTH: "true" }), true);
});

test("a failed decision of the edition is off", async () => {
  const port = { enabled: async () => Promise.reject(new Error("down")) };
  const config = resolveConfig({ env: {} });
  assert.equal(await toollessRunHealthOn({ projectId: "p" }, { config, port }), false);
});

test("off, the days are the ones from before the counts", () => {
  const { toolless: _toolless, ...before } = day();
  assert.deepEqual(dailyFor([day()], false), [before]);
  assert.deepEqual(dailyFor([day()], true), [day()]);
});

test("with SDK events beside OpenTelemetry, a run span is no second run", () => {
  const days = [day(), day({ mix: { declared: 3, inferred: 0, otlp: 0 }, toolless: undefined })];
  assert.ok(dailyFor(days, true).every((each) => each.toolless === undefined));
});

test("one tool call or one search, and the reading has tool figures", () => {
  assert.equal(callsNoTool([day()]), true);
  assert.equal(callsNoTool([day(), day({ searches: 1 })]), false);
  assert.equal(callsNoTool([day(), day({ shaped: 1 })]), false);
  assert.equal(callsNoTool(dailyFor([day()], false)), false);
  assert.equal(callsNoTool([]), false);
});
