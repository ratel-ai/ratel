import assert from "node:assert/strict";
import { test } from "node:test";
import type { SandboxVersionSummary } from "@/lib/views/sandboxes";
import { type ExperimentDeps, missingSecrets } from "../experiments";

/**
 * An eval run whose version needs secrets that are not set refuses at the start, naming them, so
 * a person sets them once instead of every trial failing.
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
