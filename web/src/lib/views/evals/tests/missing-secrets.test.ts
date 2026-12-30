import assert from "node:assert/strict";
import { test } from "node:test";
import type { SandboxVersionSummary } from "@/lib/views/sandboxes";
import { type ExperimentDeps, missingSecrets, notReady } from "../experiments";

/**
 * An eval run whose version needs secrets that are not set refuses at the start, naming them, so
 * a person sets them once instead of every trial failing. With no ready version, a newest version
 * that failed with unset secrets names them too: a push alone does not help.
 */
const version = {
  id: "v1",
  projectId: "p1",
  sandboxId: "s1",
  name: "support-agent",
  git: null,
  status: "ready",
  createdAt: new Date(0),
  tools: [],
  params: [],
} as unknown as SandboxVersionSummary;

function sandboxes(missing?: string[]): Pick<ExperimentDeps, "sandboxes"> {
  const port = {
    places: async () => 4,
    enabled: async () => true,
    listVersions: async () => [],
    getVersion: async () => null,
    startRun: async () => ({ ok: false as const, reason: "not_found" as const, message: "" }),
    getRun: async () => null,
  };
  return {
    sandboxes: missing === undefined ? port : { ...port, missingSecrets: async () => missing },
  };
}

test("a version with unset secrets refuses the run with their names and its sandbox", async () => {
  const refused = await missingSecrets("p1", version, sandboxes(["OPENAI_API_KEY", "STRIPE_KEY"]));
  assert.deepEqual(refused, {
    ok: false,
    reason: "missing_secrets",
    message:
      "The sandbox support-agent needs these secrets: OPENAI_API_KEY, STRIPE_KEY. Set them first.",
    sandbox: "support-agent",
    secrets: ["OPENAI_API_KEY", "STRIPE_KEY"],
  });
});

test("every secret set, or a port that does not check, lets the run start", async () => {
  assert.equal(await missingSecrets("p1", version, sandboxes([])), null);
  assert.equal(await missingSecrets("p1", version, sandboxes()), null);
});

const failed = { ...version, id: "v2", status: "failed" } as SandboxVersionSummary;

test("no ready version: a newest version that failed with unset secrets names them, not a push", async () => {
  const refused = await notReady("p1", "support-agent", [failed, version], sandboxes(["FAL_KEY"]));
  assert.deepEqual(refused, {
    ok: false,
    reason: "not_ready",
    message:
      "No version of the sandbox support-agent is ready: its newest version failed, and these secrets are not set: FAL_KEY. Set them in the Secrets section of the sandbox, then push again.",
    sandbox: "support-agent",
    secrets: ["FAL_KEY"],
  });
  // With no sandbox named, the newest version of the project decides.
  const any = await notReady("p1", null, [failed], sandboxes(["FAL_KEY", "OPENAI_API_KEY"]));
  assert.deepEqual(any.ok ? null : [any.sandbox, any.secrets], [
    "support-agent",
    ["FAL_KEY", "OPENAI_API_KEY"],
  ]);
});

test("no ready version and no secret to set still says to push one", async () => {
  const push = (sandbox: string | null) =>
    sandbox === null
      ? "No sandbox version is ready. Push one first."
      : `No version of the sandbox ${sandbox} is ready. Push one first.`;
  // No version at all.
  assert.deepEqual(await notReady("p1", "support-agent", [], sandboxes(["FAL_KEY"])), {
    ok: false,
    reason: "not_ready",
    message: push("support-agent"),
  });
  assert.deepEqual(await notReady("p1", null, [], sandboxes(["FAL_KEY"])), {
    ok: false,
    reason: "not_ready",
    message: push(null),
  });
  // A failed version whose secrets are all set, or a port that does not check.
  for (const port of [sandboxes([]), sandboxes()]) {
    const refused = await notReady("p1", "support-agent", [failed], port);
    assert.deepEqual(refused.ok ? null : refused.message, push("support-agent"));
  }
  // A newest version that is still preparing: a push is not the step, the agent waits for it.
  const preparing = { ...failed, status: "preparing" } as SandboxVersionSummary;
  const waiting = await notReady("p1", "support-agent", [preparing], sandboxes(["FAL_KEY"]));
  assert.deepEqual(waiting.ok ? null : [waiting.message, waiting.versionStatus], [
    "The newest version of the sandbox support-agent is preparing. Wait until it is ready, then start the run again.",
    "preparing",
  ]);
  // The failed version of another sandbox does not count.
  const other = { ...failed, name: "billing" } as SandboxVersionSummary;
  const elsewhere = await notReady("p1", "support-agent", [other], sandboxes(["FAL_KEY"]));
  assert.deepEqual(elsewhere.ok ? null : elsewhere.message, push("support-agent"));
});
