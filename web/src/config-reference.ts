/**
 * `docs/settings.md`, the settings reference, from the schema in `config.ts`: every setting's env
 * variable, its config-file key, its default and the comment above it there. `pnpm settings:generate`
 * writes the file; `config-reference.test.ts` fails when it differs, so a setting added to
 * `config.ts` reaches the reference in the same change. Scripts and tests only: it reads
 * `config.ts` with the TypeScript compiler.
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import type { z } from "zod";
import { CONFIG_SCHEMA } from "@/config";
import { MODEL_FEATURES } from "@/lib/readings/models/features";

/** One setting of the reference. */
export type SettingRow = {
  env: string;
  /** Its key in the `CONFIG_PATH` file, dotted. */
  key: string;
  /** The default, as text; undefined when unset by default. */
  fallback: string | undefined;
  /** What it accepts, when the type says more than the comment. */
  values: string | undefined;
  sensitive: boolean;
  doc: string;
};

/** A group of settings: one top-level key of the schema. */
type Section = { title: string; tuning?: true };

/**
 * Each top-level key of the schema, in the order of the reference. A tuning section holds the
 * thresholds of the readings: the defaults are measured, and a self-hoster rarely changes them.
 */
const SECTIONS: Record<string, Section> = {
  app: { title: "Server" },
  internal: { title: "Service-to-service routes" },
  database: { title: "Database" },
  telemetry: { title: "Telemetry store: ClickHouse" },
  secrets: { title: "Secrets" },
  login: { title: "Console login" },
  jobs: { title: "Background jobs and data retention" },
  experimentalFeatures: { title: "Feature flags" },
  flags: { title: "Feature flags, one by one" },
  anthropic: { title: "Models: Claude" },
  openai: { title: "Models: OpenAI" },
  modelVendor: { title: "Models: the text and chat vendor" },
  vendors: { title: "Models: vendor keys" },
  decisions: { title: "Models: the decision vendor" },
  embeddings: { title: "Models: embeddings" },
  models: { title: "Models: overrides" },
  slack: { title: "Integrations: Slack" },
  github: { title: "Integrations: GitHub repositories" },
  ratelCloud: { title: "Integrations: Ratel Cloud" },
  sandboxes: { title: "Sandboxes" },
  agents: { title: "Agents" },
  evalGate: { title: "Eval gate" },
  ingest: { title: "Ingest and the ingest queue" },
  logging: { title: "Logs" },
  otel: { title: "Telemetry and span retention" },
  selfTelemetry: { title: "Self-telemetry" },
  matchQuality: { title: "Match quality (development)" },
  traceTurns: { title: "Turns", tuning: true },
  traceSignals: { title: "Trace signals", tuning: true },
  traceOutcomes: { title: "Outcome reading", tuning: true },
  traceWorkflows: { title: "Workflows", tuning: true },
  intentEngine: { title: "Intent engine", tuning: true },
  queryIntents: { title: "Query intents", tuning: true },
  toolExplorer: { title: "Tool explorer", tuning: true },
  topics: { title: "Topics", tuning: true },
};

/**
 * What a self-hosted install reads outside `config.ts`: Docker Compose fills these into the
 * containers, or a framework reads them itself (`config.ts`, its header).
 */
export const OUTSIDE_CONFIG: readonly SettingRow[] = [
  outside(
    "RATEL_VERSION",
    "the current release",
    "The release Docker Compose runs: a tag of `ratelai/ratel`. Set it to upgrade, then run `docker compose up -d --wait`.",
  ),
  outside(
    "POSTGRES_PASSWORD",
    "`ratel`",
    "The database password. Read only when the database is first created. Letters and digits only: it goes into a connection URL.",
    true,
  ),
  outside(
    "RATEL_PORT",
    "`3000`",
    "The host port of the console, bound to 127.0.0.1. Change `BASE_URL` with it.",
  ),
  outside("RATEL_DB_PORT", "`5432`", "The host port of Postgres, bound to 127.0.0.1."),
  outside(
    "CLICKHOUSE_VERSION",
    "`25.8-alpine`",
    "The tag of the `clickhouse/clickhouse-server` image that Docker Compose runs.",
  ),
  outside("RATEL_CLICKHOUSE_PORT", "`8123`", "The host port of ClickHouse, bound to 127.0.0.1."),
  outside(
    "CONFIG_PATH",
    undefined,
    'A JSON file with the keys of this reference (`{ "database": { "url": "…" } }`). Precedence: env > file > default.',
  ),
  outside(
    "NODE_ENV",
    "`production` in the image",
    "Next's own. `local-docker` sandboxes are refused in production.",
  ),
  outside(
    "GITHUB_APP_FAKE",
    undefined,
    "Local development only: `1` puts an in-memory GitHub behind linked repositories (`docs/github-repositories.md`). Ignored in production.",
  ),
  outside(
    "GITHUB_APP_FAKE_CHECKOUTS",
    undefined,
    "Local development only, with `GITHUB_APP_FAKE=1`: git checkouts of this machine as more repositories, at their last commit (paths, with a comma between).",
  ),
  outside(
    "NEXT_MANUAL_SIG_HANDLE",
    undefined,
    "`true` lets a process finish its work and flush its telemetry on SIGTERM. Docker Compose sets it on the worker.",
  ),
  outside(
    "OTEL_COLLECTOR_VERSION",
    "`0.166.0`",
    "`docker-compose.collector.yml`: the OpenTelemetry Collector image.",
  ),
  outside(
    "OTEL_GRPC_PORT",
    "`4317`",
    "`docker-compose.collector.yml`: the collector's OTLP/gRPC port.",
  ),
  outside(
    "OTEL_HTTP_PORT",
    "`4318`",
    "`docker-compose.collector.yml`: the collector's OTLP/HTTP port.",
  ),
  outside(
    "RATEL_API_KEY",
    undefined,
    "`docker-compose.collector.yml`: the project key the collector sends traces with.",
    true,
  ),
  outside(
    "RATEL_ENDPOINT",
    "`http://web:3000`",
    "`docker-compose.collector.yml`: where the collector sends traces.",
  ),
];

function outside(
  env: string,
  fallback: string | undefined,
  doc: string,
  sensitive = false,
): SettingRow {
  return { env, key: "", fallback, values: undefined, sensitive, doc };
}

/** Every setting of `config.ts`, in schema order. */
export function settingRows(source = readConfigSource()): SettingRow[] {
  const docs = jsDocsByPath(source);
  const rows: SettingRow[] = [];
  walk(CONFIG_SCHEMA as unknown as z.ZodType, [], (path, field, meta) => {
    rows.push({
      env: meta.env,
      key: path.join("."),
      fallback:
        meta.default === null || meta.default === undefined ? undefined : formatValue(meta.default),
      values: valuesOf(field),
      sensitive: meta.sensitive === true,
      doc: docOf(path, docs),
    });
  });
  return rows;
}

/** The reference, as `docs/settings.md` holds it. */
export function renderSettingsReference(source = readConfigSource()): string {
  const rows = settingRows(source);
  const docs = jsDocsByPath(source);
  const out: string[] = [
    "<!-- Generated from web/src/config.ts by `pnpm --filter @ratel/platform settings:generate`. Do not edit: CI fails when it differs. -->",
    "",
    "# Settings reference",
    "",
    "Every setting of the Ratel platform (`web/`), from its schema in `web/src/config.ts`. Set each one as an",
    "environment variable (the root `.env` for Docker Compose, `web/.env.local` for development), or in a",
    "JSON file named by `CONFIG_PATH`, by its config key. Precedence: env > file > default. A blank value",
    "reads as unset. An invalid value stops the app at start and names the setting.",
    "",
    "The root [`.env.example`](../.env.example) has the settings most installs change, in sections.",
    "**Secret** marks a value that is never logged: keep it out of git.",
    "",
  ];
  const order = Object.keys(SECTIONS);
  const byTop = new Map<string, SettingRow[]>();
  for (const row of rows) {
    const top = row.key.split(".")[0] ?? row.key;
    byTop.set(top, [...(byTop.get(top) ?? []), row]);
  }
  const unknown = [...byTop.keys()].filter((top) => !(top in SECTIONS));
  if (unknown.length > 0)
    throw new Error(`config-reference: give ${unknown.join(", ")} a section in SECTIONS`);

  out.push("## Contents", "");
  for (const top of order.filter((t) => !SECTIONS[t]?.tuning && byTop.has(t)))
    out.push(`- [${SECTIONS[top]?.title}](#${anchor(SECTIONS[top]?.title ?? top)})`);
  out.push("- [Outside config.ts](#outside-configts)", "- [Tuning](#tuning)", "");

  const section = (top: string, level: string) => {
    const title = SECTIONS[top]?.title ?? top;
    out.push(`${level} ${title}`, "");
    const sectionRows = byTop.get(top) ?? [];
    const intro = docs.get(top);
    if (intro && sectionRows[0]?.key !== top) out.push(intro, "");
    out.push(...table(sectionRows), "");
  };
  for (const top of order.filter((t) => !SECTIONS[t]?.tuning && byTop.has(t))) section(top, "##");

  out.push(
    "## Outside config.ts",
    "",
    "Docker Compose, Next and the collector read these themselves.",
    "",
    ...table(OUTSIDE_CONFIG),
    "",
    "## Tuning",
    "",
    "The thresholds of the readings. Their defaults are measured on real traces: change one only to",
    "follow a finding, and compare before and after.",
    "",
  );
  for (const top of order.filter((t) => SECTIONS[t]?.tuning && byTop.has(t))) section(top, "###");
  return `${out.join("\n").trimEnd()}\n`;
}

function table(rows: readonly SettingRow[]): string[] {
  const lines = ["| Variable | Config key | Default | Description |", "| --- | --- | --- | --- |"];
  for (const row of rows) {
    const description = [
      row.sensitive ? "**Secret.**" : "",
      row.doc,
      row.values ? `Values: ${row.values}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
    lines.push(
      `| \`${row.env}\` | ${row.key ? `\`${row.key}\`` : ""} | ${row.fallback ?? "unset"} | ${cell(description)} |`,
    );
  }
  return lines;
}

function cell(text: string): string {
  return text
    .replace(/\|/g, "\\|")
    .replace(/\s*\n\s*/g, " ")
    .trim();
}

function anchor(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9 -]/g, "")
    .replace(/ /g, "-");
}

type FieldMeta = { env: string; default?: unknown; sensitive?: boolean };

function walk(
  node: z.ZodType,
  path: string[],
  visit: (path: string[], field: z.ZodType, meta: FieldMeta) => void,
): void {
  const meta = node.meta() as FieldMeta | undefined;
  if (meta?.env) {
    visit(path, node, meta);
    return;
  }
  const def = node._zod.def as { type: string; shape?: Record<string, z.ZodType> };
  if (def.type !== "object" || !def.shape) return;
  for (const [key, child] of Object.entries(def.shape)) walk(child, [...path, key], visit);
}

function formatValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "string") return value === "" ? "empty" : `\`${value}\``;
  return `\`${JSON.stringify(value)}\``;
}

/** The accepted values of an enum or a switch, found by what the field parses. */
function valuesOf(field: z.ZodType): string | undefined {
  const options = enumOptions(field);
  if (options) return options.map((option) => `\`${option}\``).join(", ");
  const reads = (input: string) => {
    const result = field.safeParse(input);
    return result.success ? result.data : undefined;
  };
  if (typeof reads("0") !== "boolean" && typeof reads("1") !== "boolean") return undefined;
  if (reads("true") === true) return "`true`, `1`, `false` or `0`";
  if (reads("1") === true) return "`1` for on; anything else is off";
  return "`true` for on; anything else is off";
}

function enumOptions(node: z.ZodType | undefined, depth = 0): string[] | undefined {
  if (!node || depth > 8) return undefined;
  const def = node._zod.def as {
    type: string;
    entries?: Record<string, string>;
    in?: z.ZodType;
    out?: z.ZodType;
    innerType?: z.ZodType;
  };
  if (def.type === "enum" && def.entries) return Object.values(def.entries);
  if (def.type === "pipe") return enumOptions(def.out, depth + 1) ?? enumOptions(def.in, depth + 1);
  if (def.innerType) return enumOptions(def.innerType, depth + 1);
  return undefined;
}

function docOf(path: readonly string[], docs: ReadonlyMap<string, string>): string {
  const key = path.join(".");
  const own = docs.get(key);
  if (own) return own;
  const [top, second, third] = path;
  if (top === "flags" && second) return docs.get(`FLAG_ENV.${second}`) ?? "";
  if (top === "modelVendor" && second === "features" && third) {
    const row = MODEL_FEATURES.find((feature) => feature.id === third);
    return row ? `The model of \`${third}\`: ${row.does}` : "";
  }
  if (top === "traceSignals" && second === "floors" && third)
    return `A floor of the \`${third}\` detector.`;
  return "";
}

export function readConfigSource(): string {
  return readFileSync(new URL("./config.ts", import.meta.url), "utf8");
}

/**
 * The JSDoc of each property of `CONFIG_SCHEMA` and of `FLAG_ENV`, by its dotted path
 * (`database.ssl`, `FLAG_ENV.agents`), as one line.
 */
export function jsDocsByPath(source: string): Map<string, string> {
  const file = ts.createSourceFile("config.ts", source, ts.ScriptTarget.Latest, true);
  const docs = new Map<string, string>();
  const visitObject = (object: ts.ObjectLiteralExpression, prefix: string[]) => {
    for (const property of object.properties) {
      if (!ts.isPropertyAssignment(property)) continue;
      const name = property.name.getText(file).replace(/^["']|["']$/g, "");
      const path = [...prefix, name];
      const doc = jsDocText(property, file);
      if (doc) docs.set(path.join("."), doc);
      const initializer = unwrap(property.initializer);
      if (ts.isObjectLiteralExpression(initializer)) visitObject(initializer, path);
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const init = unwrap(node.initializer);
      if (node.name.text === "FLAG_ENV" && ts.isObjectLiteralExpression(init))
        visitObject(init, ["FLAG_ENV"]);
      if (node.name.text === "CONFIG_SCHEMA" && ts.isCallExpression(init)) {
        const argument = init.arguments[0];
        if (argument && ts.isObjectLiteralExpression(argument)) visitObject(argument, []);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return docs;
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current)
  )
    current = current.expression;
  return current;
}

function jsDocText(node: ts.Node, file: ts.SourceFile): string {
  const ranges = ts.getLeadingCommentRanges(file.text, node.getFullStart()) ?? [];
  const last = ranges.at(-1);
  if (!last) return "";
  const text = file.text.slice(last.pos, last.end);
  if (!text.startsWith("/**")) return "";
  return text
    .replace(/^\/\*\*|\*\/$/g, "")
    .split("\n")
    .map((line) => line.replace(/^\s*\*\s?/, "").trim())
    .filter(Boolean)
    .join(" ")
    .trim();
}
