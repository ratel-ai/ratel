import assert from "node:assert/strict";
import { test } from "node:test";
import { TOOL_CATALOG_SNIPPET } from "@/lib/console/catalog/sync-snippet";
import { apiUrl } from "@/lib/platform/app-config";

test("the catalog snippet attaches the runtime to this deployment, then registers a tool", () => {
  const lines = TOOL_CATALOG_SNIPPET.split("\n");
  const attach = lines.findIndex((line) => line.startsWith("attach(runtime,"));
  const register = lines.findIndex((line) => line.startsWith("await runtime.tools.register("));
  assert.ok(lines.includes('import { attach } from "@ratel-ai/sdk/platform";'));
  assert.equal(
    lines[attach],
    `attach(runtime, { baseUrl: "${apiUrl()}", usePlatformDefinitions: true }); // Reads RATEL_API_KEY.`,
  );
  assert.ok(attach > 0 && attach < register, "attached before the first registration");
});

test("the address is the API root the SDK expects, with the /api/v1 prefix", () => {
  assert.match(TOOL_CATALOG_SNIPPET, /baseUrl: "https?:\/\/[^"]+\/api\/v1"/);
});
