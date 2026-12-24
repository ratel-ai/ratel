import assert from "node:assert/strict";
import { test } from "node:test";
import { endpointOf } from "./endpoint";

const importers = (edges: Record<string, string[]>) => new Map(Object.entries(edges));

test("the path of a server is the one of the Next.js route that uses it", () => {
  const edges = importers({
    "web/src/lib/mcp/server.ts": ["web/src/lib/mcp/handler.ts", "web/src/lib/agent.ts"],
    "web/src/lib/mcp/handler.ts": ["web/src/app/(api)/api/mcp/route.ts"],
    "web/src/lib/agent.ts": ["web/src/lib/jobs.ts"],
    "web/src/lib/jobs.ts": ["web/src/app/api/cron/route.ts"],
  });
  assert.deepEqual(endpointOf("web/src/lib/mcp/server.ts", edges), {
    path: "/api/mcp",
    file: "web/src/app/(api)/api/mcp/route.ts",
    certain: true,
  });
  assert.equal(endpointOf("pages/api/mcp/index.ts", importers({}))?.path, "/api/mcp");
});

test("a path that the code does not settle is a guess, or none", () => {
  const several = importers({ "s.ts": ["app/a/route.ts", "app/tools/mcp/route.ts"] });
  const guess = endpointOf("s.ts", several);
  assert.deepEqual([guess?.path, guess?.certain], ["/tools/mcp", false]);
  const transport = endpointOf("app/api/[transport]/route.ts", importers({}));
  assert.deepEqual([transport?.path, transport?.certain], ["/api/mcp", false]);
  assert.equal(endpointOf("app/[tenant]/route.ts", importers({})), null);
  assert.equal(
    endpointOf("src/server.ts", importers({ "src/server.ts": ["src/server.ts"] })),
    null,
  );
});
