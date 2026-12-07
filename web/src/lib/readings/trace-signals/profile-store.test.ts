import assert from "node:assert/strict";
import { test } from "node:test";
import { projectProfileFor } from "@/lib/readings/trace-signals/profile-store";

/** `flows` gates the one read every page and MCP operation uses (ADR-0020). */

const TOOLS_ONLY = {
  version: 1 as const,
  lanes: { sdk: false, otel: true },
  facts: [
    { key: "otel_tool_spans" as const, status: "on" as const, share: 1 },
    { key: "otel_model_calls" as const, status: "off" as const, share: 0 },
  ],
};

test("flows off: null, as before #571, and no setup is read", async () => {
  let read = false;
  const asked: unknown[] = [];
  const profile = await projectProfileFor("p", "o", {
    flowsEnabled: async (projectId, organizationId) => {
      asked.push([projectId, organizationId]);
      return false;
    },
    setup: async () => {
      read = true;
      return TOOLS_ONLY;
    },
  });
  assert.equal(profile, null);
  assert.equal(read, false);
  assert.deepEqual(asked, [["p", "o"]]);
});

test("flows on: only the content the steps show, no kind", async () => {
  const profile = await projectProfileFor("p", null, {
    flowsEnabled: async () => true,
    setup: async () => TOOLS_ONLY,
  });
  assert.deepEqual(profile, { content: "none_by_design" });
});

test("flows on, nothing read yet: null, the pages read as before", async () => {
  const profile = await projectProfileFor("p", null, {
    flowsEnabled: async () => true,
    setup: async () => null,
  });
  assert.equal(profile, null);
});

test("a failed flag decision reads as before, never throws", async () => {
  const profile = await projectProfileFor("p", null, {
    flowsEnabled: async () => {
      throw new Error("flags down");
    },
    setup: async () => TOOLS_ONLY,
  });
  assert.equal(profile, null);
});
