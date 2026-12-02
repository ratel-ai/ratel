/**
 * pnpm perf:seed: the data the performance baseline reads. A local database of its own
 * (`ratel_perf` beside the one in DATABASE_URL, or PERF_DATABASE_URL), migrated, with the sample
 * project the onboarding provisioner seeds (Site Copilot, `SAMPLE_PROJECT_TURNS` turns, drained so
 * Agent health has a reading) in the open-source operator's organization, and one dashboard of
 * eight widgets from the Cost template. Writes the ids to .perf/seed.json for perf:baseline.
 *
 *   pnpm perf:seed                          seed the database (replaces the sample project)
 *   pnpm perf:seed --cloud                  the same in the Cloud edition's DEV_AUTH_BYPASS user's
 *                                           organization; its ids go under `cloud` in seed.json
 *   pnpm perf:seed --project <id>           only add the dashboard to a project that exists
 *   pnpm perf:seed --drain <n>              drain ticks after seeding (default 4)
 *
 * The Cloud user exists once the Cloud edition has served that database a page (pnpm dev with
 * DATABASE_URL set to it, or perf:baseline): its session creates the user and organization.
 *
 * Refuses a database that is not on this machine. Prints ids and counts, never text.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import "../load-env";
import { perfDatabaseUrl } from "./database.mjs";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DASHBOARD_TEMPLATE = "cost";
/** The Cloud edition's DEV_AUTH_BYPASS principal (ratel-platform's `DEV_PRINCIPAL`). */
const DEV_PRINCIPAL_ID = "user_local_dev_bypass";

const { values } = parseArgs({
  options: {
    project: { type: "string" },
    cloud: { type: "boolean", default: false },
    drain: { type: "string", default: "4" },
    out: { type: "string", default: join(WEB, ".perf/seed.json") },
  },
});

// Before any module reads the config: the scripts and the server it serves read this database.
const url = perfDatabaseUrl(process.env);
process.env.DATABASE_URL = url;
// A script runs the open-source composition (tsconfig's `#ee-composition` is `ee-absent`).
process.env.RATEL_COMPOSITION = "";
process.env.TRACE_TURNS_IDLE_CLOSE_MS ??= "1000";
process.env.LOG_LEVEL ??= "warn";

const [
  { assertLocalDatabase },
  { ensureDatabase },
  { runMigrations },
  { getConfig },
  { resolveSeedOrganization },
  { SAMPLE_PROJECT_TURNS },
  { seedSiteCopilot },
  { runDrainTick },
  { settleProjectQueue },
  { templateDashboard },
  { createDashboard, listDashboards },
  { default: pg },
] = await Promise.all([
  import("@/lib/console/seed/local-database"),
  import("./database.mjs"),
  import("@/lib/platform/db/migrate"),
  import("@/config"),
  import("@/lib/console/seed/replace-project"),
  import("@/lib/console/onboarding/provision-sample"),
  import("@/lib/console/seed/site-copilot-seed"),
  import("@/lib/jobs/drain"),
  import("@/lib/console/seed/settle-queue"),
  import("@/lib/views/dashboards/templates"),
  import("@/lib/views/dashboards/store"),
  import("pg"),
]);

assertLocalDatabase("seed the performance database", url);
const created = await ensureDatabase(url);
await runMigrations({ url, sslMode: getConfig().database.ssl });

let organizationId: string | null = null;
let projectId = values.project ?? null;
const ticks: Array<{ done: number; failed: number }> = [];
if (!projectId) {
  organizationId = values.cloud
    ? await cloudDevOrganization(url)
    : (await resolveSeedOrganization()).id;
  const seeded = await seedSiteCopilot({ organizationId, turns: SAMPLE_PROJECT_TURNS });
  projectId = seeded.projectId;
  for (let i = 0; i < Number(values.drain); i++) {
    const tick = await runDrainTick();
    ticks.push({ done: tick.done, failed: tick.failed });
    if (!tick.ok) throw new Error(`drain tick ${i + 1} failed`);
    await settleProjectQueue(projectId);
  }
}

const template = templateDashboard(DASHBOARD_TEMPLATE, { indexed: [] });
if (!template.ok) throw new Error(template.error);
const existing = (await listDashboards(projectId)).find(({ name }) => name === template.name);
const dashboard =
  existing ??
  (await createDashboard({
    projectId,
    name: template.name,
    widgets: template.widgets,
    updatedBy: "perf-seed",
    updatedByName: "perf:seed",
  }));
if (!dashboard) throw new Error("the project has as many dashboards as it may");

const entry = {
  database: databaseName(url),
  createdDatabase: created,
  organizationId,
  projectId,
  dashboardId: dashboard.id,
  widgets: template.widgets.length,
  turns: organizationId ? SAMPLE_PROJECT_TURNS : null,
  drained: ticks,
  seededAt: new Date().toISOString(),
};
// One file for both editions: the open-source ids at the top, Cloud's under `cloud`.
const previous = existsSync(values.out) ? JSON.parse(readFileSync(values.out, "utf8")) : {};
const seed = values.cloud
  ? { ...previous, cloud: entry }
  : { ...entry, ...(previous.cloud ? { cloud: previous.cloud } : {}) };
mkdirSync(dirname(values.out), { recursive: true });
writeFileSync(values.out, `${JSON.stringify(seed, null, 2)}\n`);
process.stdout.write(
  [
    `perf:seed into ${entry.database}${created ? " (created)" : ""}${values.cloud ? ", Cloud edition" : ""}`,
    `   project   ${projectId}${organizationId ? ` (sample project, ${SAMPLE_PROJECT_TURNS} turns)` : ""}`,
    `   dashboard ${dashboard.id} (${template.name}, ${template.widgets.length} widgets${existing ? ", kept" : ""})`,
    ticks.length ? `   drained   ${ticks.map((t) => `${t.done} done/${t.failed} failed`).join(", ")}` : "",
    `   written to ${values.out}`,
  ]
    .filter(Boolean)
    .join("\n") + "\n",
);
process.exit(0);

/** The organization of the Cloud edition's DEV_AUTH_BYPASS user, from ratel-platform's tables. */
async function cloudDevOrganization(databaseUrl: string): Promise<string> {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ organization_id: string }>(
      `select coalesce(u.current_organization_id, m.organization_id) as organization_id
         from users u left join memberships m on m.user_id = u.id
        where u.clerk_id = $1 order by m.created_at limit 1`,
      [DEV_PRINCIPAL_ID],
    );
    const organizationId = rows[0]?.organization_id;
    if (!organizationId) throw new Error("no organization");
    return organizationId;
  } catch {
    throw new Error(
      "no Cloud dev user in this database: serve it one page with the Cloud edition first (ee/src checked out, RATEL_COMPOSITION=cloud, DEV_AUTH_BYPASS=1), its migrations applied",
    );
  } finally {
    await client.end();
  }
}

function databaseName(value: string): string {
  const parsed = new URL(value);
  return `${parsed.hostname}:${parsed.port || "5432"}${parsed.pathname}`;
}
