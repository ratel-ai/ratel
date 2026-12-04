import assert from "node:assert/strict";
import { test } from "node:test";
import { projectProfileFor } from "@/lib/readings/trace-signals/profile-store";

/** `projectProfiles` gates the one read every page and MCP operation uses (ADR-0017). */

const DETECTED = { watch: "tool_server", content: "none_by_design" } as const;

test("with projectProfiles off the project reads as a chat (null) and nothing is loaded", async () => {
  const loaded: string[] = [];
  const asked: unknown[] = [];
  const profile = await projectProfileFor("p", "o", {
    enabled: async (projectId, organizationId) => {
      asked.push([projectId, organizationId]);
      return false;
    },
    detected: async () => {
      loaded.push("detected");
      return DETECTED;
    },
    override: async () => {
      loaded.push("override");
      return null;
    },
  });
  assert.equal(profile, null);
  assert.deepEqual(loaded, []);
  assert.deepEqual(asked, [["p", "o"]]);
});

test("with projectProfiles on the detected profile is read", async () => {
  const profile = await projectProfileFor("p", null, {
    enabled: async () => true,
    detected: async () => DETECTED,
    override: async () => null,
  });
  assert.equal(profile?.watch, "tool_server");
  assert.equal(profile?.content, "none_by_design");
});

test("a failed flag decision reads as a chat, never throws", async () => {
  const profile = await projectProfileFor("p", null, {
    enabled: async () => {
      throw new Error("flags down");
    },
    detected: async () => DETECTED,
    override: async () => null,
  });
  assert.equal(profile, null);
});
