import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import {
  baselinePages,
  compareTable,
  measureOnce,
  parsePerfLines,
  percentile,
  SHELL_MARKER,
  spanMedians,
  summarize,
  timingTable,
} from "./measure.mjs";

test("the four pages live under the seeded project", () => {
  assert.deepEqual(
    baselinePages({ projectId: "p1", dashboardId: "d1" }).map(({ path }) => path),
    ["/project/p1", "/project/p1/dashboards/d1", "/project/p1/traces", "/project/p1/health"],
  );
});

test("a request is timed at its headers, the shell's markup and the stream's end", async () => {
  let cookie;
  const server = createServer((request, response) => {
    cookie = request.headers.cookie;
    response.writeHead(200, { "content-type": "text/html" });
    response.write("<html><body>");
    // The marker split over two chunks still counts.
    setTimeout(() => response.write('<main id="main-'), 20);
    setTimeout(() => response.write('content">'), 40);
    setTimeout(() => response.end("<p>streamed</p></body></html>"), 80);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const run = await measureOnce(`http://127.0.0.1:${port}/`, { cookie: "s=1" });
    assert.equal(run.status, 200);
    assert.equal(cookie, "s=1");
    assert.ok(run.ttfb <= run.shell && run.shell < run.end, JSON.stringify(run));
    assert.ok(run.shell >= 30, "the shell came with the second chunk");
    assert.ok(run.end >= 70);
    assert.equal(
      run.bytes,
      Buffer.byteLength('<html><body><main id="main-content"><p>streamed</p></body></html>'),
    );
  } finally {
    server.close();
  }
  assert.equal(SHELL_MARKER, 'id="main-content"');
});

test("median and p90 by nearest rank", () => {
  const values = [10, 1, 9, 2, 8, 3, 7, 4, 6, 5];
  assert.equal(percentile(values, 50), 5);
  assert.equal(percentile(values, 90), 9);
  assert.equal(percentile([], 50), null);
  const summary = summarize([
    { status: 200, ttfb: 10, shell: 20, end: 30, bytes: 100 },
    { status: 200, ttfb: 12, shell: null, end: 40, bytes: 100 },
  ]);
  assert.deepEqual(summary.ttfb, { median: 10, p90: 12 });
  assert.deepEqual(summary.shell, { median: 20, p90: 20 });
  assert.equal(summary.noShell, 1);
  assert.deepEqual(summary.statuses, [200]);
});

test("the server's [perf] lines become span medians, slowest first", () => {
  const spans = parsePerfLines(
    "▲ Next.js\n[perf] console.scope 12.0 ms\n[perf] flag.enabled 0.5 ms flag.key=agentsPages flag.subject=organization:o-1\n[perf] overview.load 80.5 ms\n[perf] console.scope 14.0 ms\nnoise [perf] x 1 ms\n[perf] console.scope 13.0 ms\n",
  );
  assert.deepEqual(spans, {
    "console.scope": [12, 14, 13],
    "flag.enabled": [0.5],
    "overview.load": [80.5],
  });
  assert.deepEqual(spanMedians(spans), [
    { name: "overview.load", count: 1, median: 80.5 },
    { name: "console.scope", count: 3, median: 13 },
    { name: "flag.enabled", count: 1, median: 0.5 },
  ]);
});

test("tables for the baseline and for a PR body", () => {
  const summary = (ttfb) => ({
    ttfb: { median: ttfb, p90: ttfb + 10 },
    shell: { median: ttfb + 5, p90: ttfb + 15 },
    end: { median: ttfb + 100, p90: ttfb + 150 },
    bytes: 45_000,
  });
  const base = { pages: [{ name: "overview", label: "Overview", summary: summary(200) }] };
  const head = { pages: [{ name: "overview", label: "Overview", summary: summary(150) }] };
  assert.match(
    timingTable(base.pages),
    /\| Overview \| 200 ms \| 210 ms \| 205 ms \| 215 ms \| 300 ms \| 350 ms \| 45 kB \|/,
  );
  const table = compareTable(base, head, {
    baseLabel: "main",
    headLabel: "branch",
    firstLoad: { base: { overview: 677_300 }, head: { overview: 600_000 } },
  });
  assert.match(table, /^\| Page \| Measure \| main \| branch \| Change \|/);
  assert.match(table, /\| Overview \| TTFB \(median\) \| 200 ms \| 150 ms \| -50 ms \(-25%\) \|/);
  assert.match(
    table,
    /\| Overview \| First-load JS \(gzip\) \| 677\.3 kB \| 600\.0 kB \| -77\.3 kB \(-11%\) \|/,
  );
});

test("a PR body's table has each span's median and the lookups per page load", () => {
  const summary = { ttfb: { median: 10 }, shell: { median: 20 }, end: { median: 90 } };
  const page = (spans, requests) => ({
    name: "overview",
    label: "Overview",
    summary,
    spans,
    requests,
  });
  // Two loads each: the base looked a flag up 7 times a load, the head once.
  const base = {
    pages: [
      page(
        {
          "overview.load": [40, 60],
          "flag.enabled": Array(14).fill(1),
          "console.scope": [12, 14],
          "ee.session": [5, 7],
        },
        2,
      ),
    ],
  };
  const head = {
    pages: [
      page({ "overview.load": [30, 50], "flag.enabled": [1, 1], "console.scope": [6, 8] }, 2),
    ],
  };
  const rows = compareTable(base, head).split("\n").slice(5);
  assert.deepEqual(rows, [
    "| Overview | `console.scope` (median) | 12 ms | 6 ms | -6 ms (-50%) |",
    "| Overview | `ee.session` (median) | 5 ms | – | – |",
    "| Overview | `flag.enabled` (median) | 1 ms | 1 ms | +0 ms (+0%) |",
    "| Overview | `overview.load` (median) | 40 ms | 30 ms | -10 ms (-25%) |",
    "| Overview | `ee.session` per load | 1 | 0 | -1 (-100%) |",
    "| Overview | `flag.enabled` per load | 7 | 1 | -6 (-86%) |",
  ]);
  // Without the number of loads (a deployment), no counts.
  const noLoads = compareTable(
    { pages: [page({ "flag.enabled": [1] })] },
    { pages: [page({ "flag.enabled": [1, 1, 1] })] },
  );
  assert.match(noLoads, /`flag\.enabled` per load \| – \| – \| – \|/);
  // A ref from before the timing spans printed none: no count, not zero.
  const before = compareTable(
    { pages: [page({}, 2)] },
    { pages: [page({ "flag.enabled": [1, 1] }, 2)] },
  );
  assert.match(before, /`flag\.enabled` per load \| – \| 1 \| – \|/);
});
