import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, test } from "node:test";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
import { productionHosts } from "../production-hosts";
import { serverTraces } from "../trace-cases";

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

  test("the traces that called the server come with its spans and their parents", async () => {
    const project = randomUUID();
    const span = (trace: string, id: string, minute: number, over: object) => {
      const startedAt = new Date(NOW.getTime() - DAY + minute * 60_000);
      return {
        projectId: project,
        traceId: trace.padEnd(32, "0"),
        spanId: id.padStart(16, "0"),
        parentSpanId: null,
        name: "tools/call",
        kind: 3,
        serviceName: "agent",
        mcpServer: "orders",
        startedAt,
        endedAt: startedAt,
        durationMs: 0,
        attributes: {},
        ...over,
      } as unknown as Parameters<typeof seedSpans>[0][number];
    };
    await seedSpans([
      span("a", "1", 1, { mcpServer: null }),
      span("a", "2", 1, { parentSpanId: "1".padStart(16, "0") }),
      span("a", "3", 1, { mcpServer: "archive" }),
      span("b", "4", 2, {}),
      span("c", "5", 3, { mcpServer: "archive" }),
      span("d", "6", 3, { projectId: OTHER }),
    ]);
    const id = (n: string) => n.padStart(16, "0");
    const traces = await serverTraces(project, "orders", 10, NOW);
    assert.deepEqual(
      traces.map(({ traceId, spanIds }) => [traceId[0], [...spanIds].sort()]),
      [
        ["b", [id("4")]],
        ["a", [id("1"), id("2")]],
      ],
    );
    assert.equal((await serverTraces(project, "orders", 1, NOW)).length, 1);
  });

  test("are the hosts of its spans and of the traces that call it", async () => {
    const hosts = await productionHosts(PROJECT, "orders", NOW);
    assert.deepEqual([...hosts].sort(), OF_SERVER);
  });

  test("are those of each trace of the project for a server with no link", async () => {
    const hosts = await productionHosts(PROJECT, null, NOW);
    assert.deepEqual([...hosts].sort(), [...OF_SERVER, "mail.example"].sort());
  });
});
