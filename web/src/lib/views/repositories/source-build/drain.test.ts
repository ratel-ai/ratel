import assert from "node:assert/strict";
import { test } from "node:test";
import type { SandboxBuild } from "../builder/build-ports";
import { advanceSourceBuild, SOURCE_BUILD_BACKSTOP_MS } from "./drain";

const NOW = new Date("2026-12-02T10:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

function harness() {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      builds: {
        mark: async (id: string) => void calls.push(`mark ${id}`),
        move: async (
          id: string,
          _from: unknown,
          to: string,
          patch?: { reason?: string | null },
        ) => {
          calls.push(`move ${id} ${to} ${patch?.reason}`);
          return true;
        },
        runningFor: async () => false,
      },
      queue: async (_projectId: string, id: string) => void calls.push(`queue ${id}`),
      now: () => NOW,
    },
  };
}

const build = (over: Partial<SandboxBuild>) =>
  ({
    id: "b1",
    projectId: "p1",
    codeAgentId: "a1",
    kind: "source",
    createdAt: ago(0),
    ...over,
  }) as SandboxBuild;

test("a queued source build with no job for 5 minutes is queued again", async () => {
  const { calls, deps } = harness();
  await advanceSourceBuild(build({ state: "queued", phaseAt: ago(60_000) }), deps);
  assert.deepEqual(calls, []);
  await advanceSourceBuild(build({ state: "queued", phaseAt: ago(6 * 60_000) }), deps);
  assert.deepEqual(calls, ["mark b1", "queue b1"]);
});

test("a building source build past its limit and the slack fails with timeout", async () => {
  const { calls, deps } = harness();
  assert.equal(
    await advanceSourceBuild(build({ state: "building", startedAt: ago(60_000) }), deps),
    null,
  );
  const late = build({ state: "building", startedAt: ago(SOURCE_BUILD_BACKSTOP_MS + 1) });
  assert.equal(await advanceSourceBuild(late, deps), "failed");
  assert.deepEqual(calls, ["move b1 failed timeout"]);
});
