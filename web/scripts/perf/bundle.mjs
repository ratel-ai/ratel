// First-load JavaScript per route, from the records of `next analyze export --route <route>`
// (Turbopack's analyzer, JSON Lines). A route's first load is every chunk of its non-async chunk
// groups (the bootstrap and the groups its layouts and page render): what the browser fetches
// before the page is interactive. Async groups (a `import()`) load later and are left out.
// Sizes are the analyzer's: `size` as written, `compressed_size` gzipped.

/** The four pages every PR measures (docs/perf). */
export const BASELINE_ROUTES = Object.freeze([
  { name: "overview", route: "/project/[projectId]" },
  { name: "dashboard", route: "/project/[projectId]/dashboards/[dashboardId]" },
  { name: "traces", route: "/project/[projectId]/traces" },
  { name: "agent-health", route: "/project/[projectId]/health" },
]);

const CLIENT_PREFIX = "[client-fs]";

/**
 * First-load JS and CSS of one route, and the modules that weigh most in its JS.
 * `records` are the parsed lines of one route's export.
 */
export function firstLoad(records, { top = 15 } = {}) {
  const groups = records.filter((record) => record.type === "group");
  const parts = records.filter((record) => record.type === "part");
  const initial = new Set(
    groups
      .filter((group) => group.kind !== "async")
      .flatMap((group) => group.outputs)
      .filter((file) => file.startsWith(CLIENT_PREFIX)),
  );
  const totals = { js: { files: 0, size: 0, gzip: 0 }, css: { files: 0, size: 0, gzip: 0 } };
  const files = new Map();
  const modules = new Map();
  for (const part of parts) {
    if (!initial.has(part.filename)) continue;
    const kind = fileKind(part.filename);
    if (!kind) continue;
    const total = totals[kind];
    total.size += part.size;
    total.gzip += part.compressed_size;
    if (!files.has(part.filename)) {
      files.set(part.filename, kind);
      total.files += 1;
    }
    if (kind !== "js") continue;
    const key = moduleKey(part.source_path);
    const entry = modules.get(key) ?? { module: key, size: 0, gzip: 0 };
    entry.size += part.size;
    entry.gzip += part.compressed_size;
    modules.set(key, entry);
  }
  const heaviest = [...modules.values()].sort((a, b) => b.gzip - a.gzip).slice(0, top);
  return { js: totals.js, css: totals.css, heaviest };
}

/** `js`, `css`, or null for anything else a chunk group lists (a map, a manifest). */
function fileKind(filename) {
  if (filename.endsWith(".js")) return "js";
  if (filename.endsWith(".css")) return "css";
  return null;
}

/**
 * What a module is counted under: the npm package for a dependency (`d3-zoom`,
 * `@codemirror/view`), the file for the app's own code (`web/src/components/…/RqlEditor.tsx`).
 */
export function moduleKey(sourcePath) {
  const path = String(sourcePath ?? "").replace(/^\[project\]\//, "");
  const marker = "node_modules/";
  const at = path.lastIndexOf(marker);
  if (at === -1) return path.replace(/ \[.*$/, "");
  const rest = path.slice(at + marker.length).split("/");
  return rest[0]?.startsWith("@") ? `${rest[0]}/${rest[1]}` : (rest[0] ?? path);
}

/** Bytes as `123.4 kB`. */
export function kb(bytes) {
  return `${(bytes / 1000).toFixed(1)} kB`;
}

/** The report as a Markdown table, one row per route. */
export function analyzeTable(report) {
  const rows = report.routes.map(
    ({ name, route, js, css }) =>
      `| ${name} | \`${route}\` | ${kb(js.gzip)} | ${kb(js.size)} | ${js.files} | ${kb(css.gzip)} |`,
  );
  return [
    "| Page | Route | First-load JS (gzip) | JS (raw) | JS files | CSS (gzip) |",
    "|---|---|---:|---:|---:|---:|",
    ...rows,
  ].join("\n");
}

/** Parses JSON Lines, skipping blank lines. */
export function parseJsonLines(text) {
  return text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}
