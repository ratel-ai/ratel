/**
 * The feature check (ADR-0018): every feature that calls a model, through its own prompt and its
 * own answer reader (`src/lib/console/model-features`), against every vendor the environment has
 * what it needs for. One table per kind: a row per feature, a column per vendor. No database.
 *
 *   pnpm --filter @ratel/platform models:features
 *   pnpm --filter @ratel/platform models:features --vendors=vercel,openrouter --skip=costly
 *   pnpm --filter @ratel/platform models:features --vendors=ollama --model=llama3.3   (MODEL_BASE_URL set)
 *
 * Options: --vendors=a,b (text and decision vendors by name), --model=id (one model for every text
 * feature), --skip=id,… (features to leave out by id; `costly` leaves out every check marked costly,
 * today the match-quality analyst), --max-usd=n (start no further check for a vendor once it has
 * spent this much, default 1; the check running when it is reached still finishes), --out=file.md.
 * Keys come from the environment, `.env.local` and `.env` (a vendor without one is skipped).
 * When a vendor's key, login or address fails before it has answered any check, its remaining
 * checks are skipped: they would fail with the same sentence.
 * ⛔ marks a feature whose own job refuses the vendor's model (a fix draft runs only on a priced
 * Claude Sonnet): a known limit, so it does not fail the run.
 * Exit 1 when a check failed, 2 when nothing could be checked.
 */
import "./load-env";
import { writeFileSync } from "node:fs";
import { type Config, resolveConfig } from "@/config";
import { CHECKS, type Check, type CheckResult, runCheck } from "@/lib/console/model-features/checks";
import { onModelCall } from "@/lib/platform/model-call";
import { resolveDecisionEngine, usdPerInputToken } from "@/lib/readings/decisions/engine";
import { DECISION_VENDORS as DECISION_VENDOR_TABLE } from "@/lib/readings/decisions/vendors";
import { resolveModelVendor } from "@/lib/readings/models/config";
import { explainDecisionSetup, explainTextSetup } from "@/lib/readings/models/explain";
import { featureRow, isFeature } from "@/lib/readings/models/features";
import { budgetCostFor, priceOverrides } from "@/lib/readings/models/prices";
import { VENDORS } from "@/lib/readings/models/vendors";

const ENVIRONMENT = "production";
const TEXT_VENDORS = ["claude", "openai", "gcp", "bedrock", "openrouter", "vercel"];
const SERVERS = ["ollama", "llama.cpp", "litellm", "custom"];
/** Every decision vendor the table has; `custom` only with its address. */
const DECISION_NAMES = Object.keys(DECISION_VENDOR_TABLE);

function option(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}
const list = (value: string | undefined) =>
  (value ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

const askedVendors = list(option("vendors"));
const skipped = new Set(list(option("skip")));
const maxUsd = Number(option("max-usd") ?? 1);
const outFile = option("out");
const model = option("model");

const base: Record<string, string | undefined> = { ...process.env, ...(model ? { MODEL: model } : {}) };

interface Column {
  name: string;
  label: string;
  kind: "text" | "decision";
  config: Config;
  /** Why it is not checked; absent when it is. */
  skip?: string;
  results: Map<string, CheckResult | { skipped: string }>;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  usd: number;
}

function column(name: string, kind: Column["kind"]): Column {
  const env =
    kind === "text"
      ? { ...base, MODEL_PROVIDER: name, DECISION_PROVIDER: "off" }
      : { ...base, DECISION_PROVIDER: name, MODEL_PROVIDER: "off" };
  const config = resolveConfig({ env });
  const empty = { results: new Map(), calls: 0, inputTokens: 0, outputTokens: 0, usd: 0 };
  if (kind === "text") {
    const vendor = resolveModelVendor(config, ENVIRONMENT);
    const label = VENDORS[vendor?.name ?? "custom"]?.label ?? name;
    return vendor
      ? { name, label, kind, config, ...empty }
      : { name, label: name, kind, config, skip: explainTextSetup(config, ENVIRONMENT).reason, ...empty };
  }
  const engine = resolveDecisionEngine(config);
  const setup = explainDecisionSetup(config);
  return engine
    ? { name, label: setup.vendor ?? name, kind, config, ...empty }
    : { name, label: name, kind, config, skip: setup.reason, ...empty };
}

const wanted = (names: string[]) =>
  askedVendors.length > 0 ? names.filter((name) => askedVendors.includes(name)) : names;
const servers = SERVERS.filter(
  (name) => askedVendors.includes(name) || (base.MODEL_PROVIDER === name && base.MODEL_BASE_URL),
);
const columns: Column[] = [
  ...[...wanted(TEXT_VENDORS), ...servers].map((name) => column(name, "text")),
  ...wanted(DECISION_NAMES)
    .filter((name) => name !== "custom" || base.DECISION_BASE_URL)
    .map((name) => column(name, "decision")),
];

if (columns.some((col) => col.config.evalGate.mockModel)) {
  console.error("EVAL_GATE_MOCK_MODEL is set: the check needs the real models. Unset it.");
  process.exit(2);
}
const runnable = columns.filter((col) => !col.skip);
if (runnable.length === 0) {
  console.error(
    "Nothing to check: no vendor has what it needs. Set its key (see web/.env.example) in .env.local.",
  );
  for (const col of columns) console.error(`  ${col.name}: ${col.skip}`);
  process.exit(2);
}

/** What each call cost, counted against the column being checked. */
let current: Column | null = null;
onModelCall((record) => {
  const col = current;
  if (!col || record.outcome === "skipped_no_key") return;
  const usage = {
    inputTokens: record.inputTokens ?? 0,
    outputTokens: record.outputTokens ?? 0,
    ...(record.cachedTokens ? { cachedTokens: record.cachedTokens } : {}),
  };
  col.calls += record.calls ?? 1;
  col.inputTokens += usage.inputTokens;
  col.outputTokens += usage.outputTokens;
  const decision = isFeature(record.feature) && featureRow(record.feature).kind === "decision";
  const engine = decision ? resolveDecisionEngine(col.config) : null;
  // A server the deployment runs costs nothing unless MODEL_PRICES says so; the budgets charge an
  // unpriced model at the fallback rate, which would make a local run look costly here.
  const local = !engine && !VENDORS[resolveModelVendor(col.config, ENVIRONMENT)?.name ?? "custom"]?.hosted;
  const priced = Object.hasOwn(priceOverrides(col.config), record.model);
  col.usd += engine
    ? usage.inputTokens * usdPerInputToken(engine.name, col.config)
    : local && !priced
      ? 0
      : budgetCostFor(record.model, usage, col.config);
});

const checksFor = (kind: Column["kind"]): Check[] =>
  CHECKS.filter(
    (check) =>
      check.kind === kind && !skipped.has(check.id) && !(check.costly && skipped.has("costly")),
  );

for (const col of runnable) {
  current = col;
  console.error(`checking ${col.label}…`);
  let down: CheckResult | null = null;
  // Once the vendor has answered, a later key, login or connection failure is taken as brief
  // (a dropped connection, a slow call), so the rows after it still run.
  let answered = false;
  for (const check of checksFor(col.kind)) {
    if (down) {
      col.results.set(check.id, { skipped: `same error as ${down.label}` });
      continue;
    }
    if (col.usd >= maxUsd) {
      col.results.set(check.id, { skipped: `--max-usd=${maxUsd} reached` });
      continue;
    }
    const result = await runCheck(check, { config: col.config, environment: ENVIRONMENT });
    col.results.set(check.id, result);
    if (result.ok) answered = true;
    else if (result.vendorDown && !answered) down = result;
  }
}
current = null;

/* - The report --------------------------------------------------------------- */

const cell = (text: string) => text.replaceAll("|", "/").replaceAll("\n", " ");

function table(kind: Column["kind"]): string[] {
  const cols = columns.filter((col) => col.kind === kind);
  if (cols.length === 0) return [];
  const checks = checksFor(kind);
  const lines = [
    `| ${kind === "text" ? "Feature" : "Decision"} | ${cols.map((col) => col.label).join(" | ")} |`,
    `|---|${cols.map(() => "---").join("|")}|`,
  ];
  for (const check of checks) {
    const cells = cols.map((col) => {
      if (col.skip) return "—";
      const result = col.results.get(check.id);
      if (!result) return "—";
      if ("skipped" in result) return `— ${cell(result.skipped)}`;
      return `${result.ok ? "✅" : result.refused ? "⛔" : "❌"} ${cell(result.answer)}`;
    });
    lines.push(`| ${check.label} | ${cells.join(" | ")} |`);
  }
  const cost = cols.map((col) =>
    col.skip ? "" : `${col.calls} calls, ${col.inputTokens + col.outputTokens} tokens, $${col.usd.toFixed(3)}`,
  );
  lines.push(`| Cost of this run | ${cost.join(" | ")} |`);
  const notChecked = cols.filter((col) => col.skip);
  if (notChecked.length > 0) {
    lines.push("", "Not checked:");
    for (const col of notChecked) lines.push(`- ${col.name}: ${col.skip}`);
  }
  return lines;
}

const report = [
  "## Text and chat models",
  "",
  ...table("text"),
  "",
  "## Decision models",
  "",
  ...table("decision"),
  "",
].join("\n");
console.log(report);
if (outFile) writeFileSync(outFile, report);

const failed = runnable.flatMap((col) =>
  [...col.results.values()]
    .filter((result) => "ok" in result && !result.ok && !result.refused)
    .map((result) => `${col.name}: ${(result as CheckResult).label}`),
);
if (failed.length > 0) {
  console.error(`\n${failed.length} check(s) failed: ${failed.join("; ")}`);
  process.exit(1);
}
console.error("\nevery check passed");
process.exit(0);
