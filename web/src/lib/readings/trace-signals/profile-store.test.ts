import assert from "node:assert/strict";
import { test } from "node:test";
import { projectProfileFor } from "@/lib/readings/trace-signals/profile-store";

/** The one read every page and MCP operation uses (ADR-0020). */

const TOOLS_ONLY = {
  version: 1 as const,
  lanes: { sdk: false, otel: true },
  facts: [
    { key: "otel_tool_spans" as const, status: "on" as const, share: 1 },
    { key: "otel_model_calls" as const, status: "off" as const, share: 0 },
  ],
};

test("only the content the steps show, no kind", async () => {
  const profile = await projectProfileFor("p", { setup: async () => TOOLS_ONLY });
  assert.deepEqual(profile, { content: "none_by_design" });
});

test("nothing read yet: null, the pages read as before", async () => {
  const profile = await projectProfileFor("p", { setup: async () => null });
  assert.equal(profile, null);
});

test("a failed setup read is null, never throws", async () => {
  const profile = await projectProfileFor("p", {
    setup: async () => {
      throw new Error("db down");
    },
  });
  assert.equal(profile, null);
});
