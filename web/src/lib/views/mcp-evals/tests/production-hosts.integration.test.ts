import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, test } from "node:test";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
import { productionHosts } from "../production-hosts";

/** Which hosts the traces of a server show, on a real ClickHouse. */

const PROJECT = randomUUID();
const OTHER = randomUUID();
const NOW = new Date("2026-12-20T12:00:00Z");
const DAY = 24 * 60 * 60_000;

describe("the production hosts of an MCP server", {
  skip: process.env.TEST_CLICKHOUSE_URL ? false : "set TEST_CLICKHOUSE_URL",
}, () => {
  before(async () => {
    let n = 0;
    const span = (
      traceId: string,
      attributes: Record<string, string>,
      over: Partial<{
        projectId: string;
        serviceName: string;
        mcpServer: string;
        days: number;
      }> = {},
    ) => {
      const { projectId = PROJECT, serviceName = "agent", mcpServer = null, days = 1 } = over;
      const startedAt = new Date(NOW.getTime() - days * DAY);
      n += 1;
      return {
        projectId,
        traceId: traceId.padEnd(32, "0"),
        spanId: String(n).padStart(16, "0"),
        parentSpanId: null,
        name: "GET",
        kind: 3,
        serviceName,
        mcpServer,
        startedAt,
        endedAt: new Date(startedAt.getTime() + 5),
        durationMs: 5,
        attributes,
      } as unknown as Parameters<typeof seedSpans>[0][number];
    };
    await seedSpans([
      // The trace that calls the server: the call, and what the server calls.
      span("a1", {}, { mcpServer: "orders" }),
      span("a1", { "url.full": "https://API.shop.example:8443/v1/orders?email=ana@x.example" }),
      span("a1", { "server.address": "db.shop.example", "net.peer.ip": "10.2.3.4" }),
      span("a1", { "db.connection_string": "postgres://app:pw@pg.shop.example:5432/orders" }),
      // The server sends its own spans.
      span("b1", { "http.host": "cache.shop.example:6379" }, { serviceName: "orders" }),
      // Another server of the project, an old trace, and another project.
      span("c1", { "server.address": "mail.example" }, { serviceName: "mail" }),
      span("d1", { "server.address": "old.example" }, { serviceName: "orders", days: 100 }),
      span(
        "e1",
        { "server.address": "other.example" },
        { serviceName: "orders", projectId: OTHER },
      ),
    ]);
  });

  const OF_SERVER = [
    "10.2.3.4",
    "api.shop.example",
    "cache.shop.example",
    "db.shop.example",
    "pg.shop.example",
  ];

  test("are the hosts of its spans and of the traces that call it", async () => {
    const hosts = await productionHosts(PROJECT, "orders", NOW);
    assert.deepEqual([...hosts].sort(), OF_SERVER);
  });

  test("are those of each trace of the project for a server with no link", async () => {
    const hosts = await productionHosts(PROJECT, null, NOW);
    assert.deepEqual([...hosts].sort(), [...OF_SERVER, "mail.example"].sort());
  });
});
