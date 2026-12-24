import assert from "node:assert/strict";
import { test } from "node:test";
import { latestByRepository, toDetectionStatus } from "./status";

const AT = new Date("2026-12-10T10:00:00Z");
const SHA = "76e27c1999aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

test("a queued or running detection is busy", () => {
  assert.deepEqual(toDetectionStatus({ status: "queued", result: null, finishedAt: null }), {
    state: "queued",
  });
  assert.deepEqual(toDetectionStatus({ status: "running", result: null, finishedAt: null }), {
    state: "running",
  });
});

test("a done detection says the commit it read and how many agents it found", () => {
  assert.deepEqual(
    toDetectionStatus({
      status: "done",
      result: { sha: SHA, found: ["", "worker"], staticOnly: [], missing: 0, skipped: 0 },
      finishedAt: AT,
    }),
    { state: "done", sha: SHA, found: 2, at: AT.toISOString() },
  );
});

test("a done detection names what it could not read: a failed model call or key search", () => {
  const done = (result: Record<string, unknown>) =>
    toDetectionStatus({
      status: "done",
      result: {
        sha: SHA,
        found: ["web#a", "web#b"],
        staticOnly: [],
        missing: 0,
        skipped: 0,
        ...result,
      },
      finishedAt: AT,
    });
  assert.deepEqual(
    done({
      factsErrors: [
        { agent: "web#a", error: "the model call failed: overloaded" },
        { agent: "web#b", error: "the model call failed: overloaded" },
      ],
      keySearchError: null,
    }),
    {
      state: "done",
      sha: SHA,
      found: 2,
      at: AT.toISOString(),
      problem: "2 agents have no model, prompts or tools: the model call failed: overloaded",
    },
  );
  assert.equal(
    (
      done({
        factsErrors: [],
        keySearchError: "the code was not searched for agent keys: HTTP 502",
      }) as {
        problem?: string;
      }
    ).problem,
    "the code was not searched for agent keys: HTTP 502",
  );
});

test("a skipped detection keeps its reason, and an error is a failure", () => {
  assert.deepEqual(
    toDetectionStatus({
      status: "done",
      result: { skipped: "repository not installed" },
      finishedAt: AT,
    }),
    { state: "skipped", reason: "repository not installed", at: AT.toISOString() },
  );
  assert.deepEqual(toDetectionStatus({ status: "error", result: null, finishedAt: AT }), {
    state: "failed",
    at: AT.toISOString(),
  });
});

test("an unreadable row has no status", () => {
  assert.equal(toDetectionStatus({ status: "done", result: { odd: 1 }, finishedAt: AT }), null);
  assert.equal(toDetectionStatus({ status: "paused", result: null, finishedAt: null }), null);
});

test("each repository keeps its newest detection", () => {
  const rows = [
    { status: "running", result: null, finishedAt: null, payload: { repositoryId: 7 } },
    { status: "done", result: { skipped: "x" }, finishedAt: AT, payload: { repositoryId: 7 } },
    { status: "error", result: null, finishedAt: AT, payload: { repositoryId: 9 } },
    { status: "queued", result: null, finishedAt: null, payload: { other: true } },
  ];
  assert.deepEqual(latestByRepository(rows), {
    7: { state: "running" },
    9: { state: "failed", at: AT.toISOString() },
  });
});

test("a detection that looked for MCP servers says how many it found, and what stopped it", () => {
  const row = (mcpServers?: unknown) => ({
    status: "done",
    finishedAt: new Date("2026-11-30T09:00:00Z"),
    result: { sha: "a".repeat(40), found: [], ...(mcpServers ? { mcpServers } : {}) },
  });
  const servers = (mcpServers?: unknown) => {
    const status = toDetectionStatus(row(mcpServers));
    return status?.state === "done" ? status.mcpServers : "not done";
  };
  assert.equal(servers(), undefined);
  assert.deepEqual(servers({ found: ["a.ts"], missing: 0, error: null }), { found: 1 });
  assert.deepEqual(servers({ found: [], missing: 0, error: "too large" }), {
    found: 0,
    problem: "too large",
  });
});
