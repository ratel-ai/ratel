// How a console page is timed (pnpm perf:baseline, perf:compare): one GET of its HTML, as a
// browser's navigation asks for it, timed at three points:
//   ttfb    the response headers arrived (Next sends them with its first flush)
//   shell   the console shell's markup (`id="main-content"`, AppFrame) arrived
//   end     the stream ended: every Suspense boundary has streamed in
// Each page is asked `runs` times after one warm-up; a summary is the median and the p90.

/** In the console shell's HTML on every page (AppFrame's `<main id="main-content">`). */
export const SHELL_MARKER = 'id="main-content"';

/** The baseline pages and where each lives, from the seeded ids. */
export function baselinePages({ projectId, dashboardId }) {
  const project = `/project/${encodeURIComponent(projectId)}`;
  return [
    { name: "overview", label: "Overview", path: project },
    {
      name: "dashboard",
      label: "Dashboard",
      path: `${project}/dashboards/${encodeURIComponent(dashboardId)}`,
    },
    { name: "traces", label: "Traces", path: `${project}/traces` },
    { name: "agent-health", label: "Agent health", path: `${project}/health` },
  ];
}

/** One request, timed. `cookie` is the session, when the target needs one. */
export async function measureOnce(
  url,
  { cookie, marker = SHELL_MARKER, now = () => performance.now() } = {},
) {
  const headers = { accept: "text/html", "user-agent": "ratel-perf" };
  if (cookie) headers.cookie = cookie;
  const started = now();
  const response = await fetch(url, { headers, redirect: "manual" });
  const ttfb = now() - started;
  let shell = null;
  let bytes = 0;
  let tail = "";
  const decoder = new TextDecoder();
  if (response.body) {
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (shell !== null) continue;
      const text = tail + decoder.decode(chunk, { stream: true });
      if (text.includes(marker)) shell = now() - started;
      else tail = text.slice(-marker.length);
    }
  }
  return { status: response.status, ttfb, shell, end: now() - started, bytes };
}

/** The value at a rank of the sorted values (nearest rank); null for none. */
export function percentile(values, p) {
  const sorted = values.filter((value) => typeof value === "number").sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1];
}

/** Median and p90 of each timing over a page's runs, and what went wrong. */
export function summarize(runs) {
  const pick = (key) => runs.map((run) => run[key]);
  const stat = (key) => ({ median: percentile(pick(key), 50), p90: percentile(pick(key), 90) });
  return {
    runs: runs.length,
    statuses: [...new Set(runs.map((run) => run.status))],
    noShell: runs.filter((run) => run.shell === null).length,
    ttfb: stat("ttfb"),
    shell: stat("shell"),
    end: stat("end"),
    bytes: percentile(pick("bytes"), 50),
  };
}

/**
 * The `[perf] <name> <ms> ms [key=value …]` lines a server printed
 * (`lib/contracts/timing-spans.ts`), as `{ name: [ms, …] }`.
 */
export function parsePerfLines(text) {
  const spans = {};
  for (const match of text.matchAll(/^\[perf\] ([a-z0-9_.]+) ([0-9.]+) ms(?: \S+)*$/gm)) {
    const [, name, ms] = match;
    if (!spans[name]) spans[name] = [];
    spans[name].push(Number(ms));
  }
  return spans;
}

/** Median of each span, slowest first. */
export function spanMedians(spans) {
  return Object.entries(spans)
    .map(([name, values]) => ({ name, count: values.length, median: percentile(values, 50) }))
    .sort((a, b) => b.median - a.median);
}

const ms = (value) => (value === null || value === undefined ? "–" : `${Math.round(value)} ms`);

/** The timings of each page as a Markdown table. */
export function timingTable(pages) {
  return [
    "| Page | TTFB median | TTFB p90 | Shell median | Shell p90 | Stream end median | Stream end p90 | HTML |",
    "|---|---:|---:|---:|---:|---:|---:|---:|",
    ...pages.map(
      ({ label, summary: s }) =>
        `| ${label} | ${ms(s.ttfb.median)} | ${ms(s.ttfb.p90)} | ${ms(s.shell.median)} | ${ms(s.shell.p90)} | ${ms(s.end.median)} | ${ms(s.end.p90)} | ${(s.bytes / 1000).toFixed(0)} kB |`,
    ),
  ].join("\n");
}

/**
 * The lookups compareTable counts per page load: each should run at most once a request, and a
 * change that adds one shows here before it shows in a timing.
 */
export const COUNTED_SPANS = [
  "console.session",
  "ee.session",
  "flag.enabled",
  "flag.organizations",
];

/** The shell's spans first, then the edition's, the flags', and the page's own loaders. */
const SPAN_GROUPS = ["console.", "ee.", "flag."];
const spanRank = (name) => {
  const group = SPAN_GROUPS.findIndex((prefix) => name.startsWith(prefix));
  return group === -1 ? SPAN_GROUPS.length : group;
};

/**
 * Base against head for a PR body: per page the median TTFB, shell and stream end, then the
 * median of each timing span either side printed (`spans`, `{ name: [ms, …] }`) and how many
 * times each counted lookup ran per page load (`requests`: the loads those spans came from).
 */
export function compareTable(base, head, { baseLabel, headLabel, firstLoad } = {}) {
  const rows = [];
  for (const page of base.pages) {
    const other = head.pages.find(({ name }) => name === page.name);
    if (!other) continue;
    for (const [key, label] of [
      ["ttfb", "TTFB"],
      ["shell", "Shell"],
      ["end", "Stream end"],
    ]) {
      const a = page.summary[key].median;
      const b = other.summary[key].median;
      rows.push(
        `| ${page.label} | ${label} (median) | ${ms(a)} | ${ms(b)} | ${delta(a, b, "ms")} |`,
      );
    }
    const spansA = page.spans ?? {};
    const spansB = other.spans ?? {};
    const names = [...new Set([...Object.keys(spansA), ...Object.keys(spansB)])].sort(
      (x, y) => spanRank(x) - spanRank(y) || x.localeCompare(y),
    );
    for (const name of names) {
      const a = percentile(spansA[name] ?? [], 50);
      const b = percentile(spansB[name] ?? [], 50);
      rows.push(
        `| ${page.label} | \`${name}\` (median) | ${ms(a)} | ${ms(b)} | ${delta(a, b, "ms")} |`,
      );
    }
    for (const name of COUNTED_SPANS.filter((counted) => names.includes(counted))) {
      const a = perLoad(spansA, name, page.requests);
      const b = perLoad(spansB, name, other.requests);
      rows.push(
        `| ${page.label} | \`${name}\` per load | ${count(a)} | ${count(b)} | ${delta(a, b, "")} |`,
      );
    }
    const jsA = firstLoad?.base?.[page.name];
    const jsB = firstLoad?.head?.[page.name];
    if (jsA !== undefined && jsB !== undefined)
      rows.push(
        `| ${page.label} | First-load JS (gzip) | ${kbText(jsA)} | ${kbText(jsB)} | ${delta(jsA / 1000, jsB / 1000, "kB")} |`,
      );
  }
  return [
    `| Page | Measure | ${baseLabel ?? "base"} | ${headLabel ?? "head"} | Change |`,
    "|---|---|---:|---:|---:|",
    ...rows,
  ].join("\n");
}

/**
 * How many times a span ran per page load; null without the number of loads, or when the server
 * printed no span at all for the page (a ref from before the timing spans).
 */
function perLoad(spans, name, requests) {
  if (!requests || Object.keys(spans).length === 0) return null;
  return (spans[name]?.length ?? 0) / requests;
}

function count(value) {
  if (value === null) return "–";
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function kbText(bytes) {
  return `${(bytes / 1000).toFixed(1)} kB`;
}

function delta(a, b, unit) {
  if (a === null || b === null || a === undefined || b === undefined) return "–";
  const diff = b - a;
  const pct = a === 0 ? "" : ` (${diff >= 0 ? "+" : ""}${Math.round((diff / a) * 100)}%)`;
  const amount =
    unit === "kB" ? diff.toFixed(1) : unit === "" ? count(diff) : String(Math.round(diff));
  return `${diff >= 0 ? "+" : ""}${amount}${unit ? ` ${unit}` : ""}${pct}`;
}
