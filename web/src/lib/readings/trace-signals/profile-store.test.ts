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

const TOOLS_ONLY = {
  version: 1 as const,
  lanes: { sdk: false, otel: true },
  facts: [
    { key: "otel_tool_spans" as const, status: "on" as const, share: 1 },
    { key: "otel_model_calls" as const, status: "off" as const, share: 0 },
  ],
};

test("flows on, projectProfiles off: only the content the steps show, no kind", async () => {
  const profile = await projectProfileFor("p", "o", {
    enabled: async () => false,
    flowsEnabled: async () => true,
    setup: async () => TOOLS_ONLY,
    detected: async () => DETECTED,
    override: async () => null,
  });
  assert.deepEqual(profile, {
    watch: null,
    content: "none_by_design",
    detected: null,
    overridden: false,
  });
});

test("both flags off: null, as before #571, and no setup is read", async () => {
  let read = false;
  const profile = await projectProfileFor("p", "o", {
    enabled: async () => false,
    flowsEnabled: async () => false,
    setup: async () => {
      read = true;
      return TOOLS_ONLY;
    },
  });
  assert.equal(profile, null);
  assert.equal(read, false);
});

test("projectProfiles on wins over flows: the kind as detected", async () => {
  const profile = await projectProfileFor("p", null, {
    enabled: async () => true,
    flowsEnabled: async () => true,
    setup: async () => TOOLS_ONLY,
    detected: async () => DETECTED,
    override: async () => null,
  });
  assert.equal(profile?.watch, "tool_server");
});
