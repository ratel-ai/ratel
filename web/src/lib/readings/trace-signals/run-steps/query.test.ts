import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClickHouseClient } from "@clickhouse/client";
import { chDateTime } from "@/lib/platform/clickhouse/read-sql";
import { readNewestStepSpans } from "@/lib/readings/trace-signals/run-steps/query";

/**
 * How the newest spans are read (ADR-0020): one light query finds where they start, then one read
 * takes them from there. The result itself is in `run-steps.integration.test.ts`.
 */

const WINDOW = { start: new Date("2026-06-04T00:00:00Z"), end: new Date("2026-09-02T00:00:00Z") };
const CUTOFF = "2026-08-20 10:00:00.123456";

type Request = {
  query: string;
  query_params: Record<string, unknown>;
  clickhouse_settings: Record<string, unknown>;
};

/** A client that answers the first query with `cutoff`, the second with no rows, and keeps both. */
function fakeClient(cutoff: string | null): { client: ClickHouseClient; requests: Request[] } {
  const requests: Request[] = [];
  const client = {
    query: async (request: Request) => {
      requests.push(request);
      const rows = requests.length === 1 && cutoff ? [{ started: cutoff }] : [];
      return { json: async () => rows };
    },
  } as unknown as ClickHouseClient;
  return { client, requests };
}

const sends = (request: Request | undefined, value: string) =>
  Object.values(request?.query_params ?? {}).includes(value);

test("the full read starts where the newest spans start, to the microsecond", async () => {
  const { client, requests } = fakeClient(CUTOFF);
  await readNewestStepSpans(client, "p", WINDOW, 3);
  const [find, read] = requests;
  assert.equal(requests.length, 2);
  assert.doesNotMatch(find?.query ?? "", /attributes/, "the wide column is not read to find it");
  assert.ok(sends(find, chDateTime(WINDOW.start)));
  assert.match(read?.query ?? "", /attributes/);
  assert.ok(sends(read, CUTOFF));
  assert.ok(!sends(read, chDateTime(WINDOW.start)));
  assert.ok(sends(read, chDateTime(WINDOW.end)));
});

test("a window with no more spans than the limit is read from its start", async () => {
  const { client, requests } = fakeClient(null);
  const page = await readNewestStepSpans(client, "p", WINDOW, 3);
  assert.ok(sends(requests[1], chDateTime(WINDOW.start)));
  assert.equal(page.truncated, false);
});

test("a window with a start for its newest spans is cut, whatever the second read finds", async () => {
  const { client } = fakeClient(CUTOFF);
  assert.equal((await readNewestStepSpans(client, "p", WINDOW, 3)).truncated, true);
});

test("both queries have a memory limit and few threads", async () => {
  const { client, requests } = fakeClient(CUTOFF);
  await readNewestStepSpans(client, "p", WINDOW, 3);
  assert.equal(requests.length, 2);
  for (const { clickhouse_settings: settings } of requests) {
    assert.equal(settings.max_memory_usage, String(2 * 1024 ** 3));
    assert.equal(settings.max_threads, 2);
  }
});

test("an invalid window is an error, not an empty page", async () => {
  const { client } = fakeClient(null);
  const window = { start: WINDOW.start, end: new Date("not a date") };
  await assert.rejects(readNewestStepSpans(client, "p", window, 3), RangeError);
});
