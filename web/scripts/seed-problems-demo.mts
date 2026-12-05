/**
 * Load the session issues demo into the local database as project "Harbor
 * Desk (session issues demo)" (slug problems-demo): two weeks of a made-up
 * support-desk agent in which every issue Agent health's Session issues page
 * detects is planted on purpose, next to clean sessions and look-alikes that
 * must stay quiet. What is planted is described in `lib/console/seed/problems-demo.ts`.
 *
 *   pnpm --filter @ratel/platform seed:problems [organization-id]
 *
 * Writes rows straight to the database, so it needs no running server, and
 * nothing has to be computed afterwards: the issues are read from the events.
 *
 * Idempotent: the project is deleted (with everything it owns) and created
 * again under the same id first, ending now. Refuses a database that is not
 * on this machine. Prints counts, never text.
 */
import { assertLocalDatabase } from "@/lib/console/seed/local-database";
import {
  buildProblemsDemo,
  PROBLEMS_DEMO_DAYS,
  PROBLEMS_DEMO_NAME,
  PROBLEMS_DEMO_SLUG,
  problemsDemoRows,
} from "@/lib/console/seed/problems-demo";
import { insertProblemsDemo } from "@/lib/console/seed/problems-demo-store";
import { replaceProject, resolveSeedOrganization } from "@/lib/console/seed/replace-project";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { analyzeProblems } from "@/lib/readings/trace-problems/analyze";
import { PROBLEM_KINDS } from "@/lib/readings/trace-problems/types";
import { problemsHref } from "@/lib/views/health/session-issues/paths";

const logger = getLogger("scripts/seed-problems-demo");
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

async function seed() {
  assertLocalDatabase("seed the session issues demo");
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg.startsWith("--"));
  if (unknown.length > 0) {
    throw new Error(`unknown flag ${unknown[0]}; see the header of scripts/seed-problems-demo.mts`);
  }

  // The last session ends an hour before now, so every window reads the whole demo.
  const demo = buildProblemsDemo({ anchorMs: Date.now() - HOUR_MS });
  const db = getDb();
  const org = await resolveSeedOrganization(args[0]);
  const project = await replaceProject(db, {
    organizationId: org.id,
    slug: PROBLEMS_DEMO_SLUG,
    name: PROBLEMS_DEMO_NAME,
    isDemo: true,
  });
  const client = await db.$client.connect();
  let rows = 0;
  try {
    await client.query("begin");
    rows = await insertProblemsDemo(client, project.id, demo.events);
    await client.query("commit");
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
  const analysis = analyzeProblems(problemsDemoRows(demo.events), {
    windowMs: PROBLEMS_DEMO_DAYS * DAY_MS,
  });
  return { org, project, rows, demo, analysis };
}

seed()
  .then(({ org, project, rows, demo, analysis }) => {
    const lines = [
      "",
      `loaded '${PROBLEMS_DEMO_NAME}' into organization '${org.slug}' (${project.replaced ? "replaced the previous copy" : "new"})`,
      `   project ${project.id}`,
      `   ${rows} events in ${demo.sessions.length} sessions, ${demo.sessions.filter((session) => session.priced).length} of them with model calls`,
      `   ${analysis.totals.errors} errors in ${analysis.errors.length} groups, ${analysis.totals.sessionsWithProblems} sessions with an issue; issues by kind:`,
      ...PROBLEM_KINDS.map(
        (kind) =>
          `   ${kind.padEnd(22)}${analysis.problems.filter((problem) => problem.kind === kind).length}`,
      ),
      `   open ${problemsHref(project.id, { days: 30 })} with healthSessionIssues on (FF_HEALTH_SESSION_ISSUES=1)`,
      "",
    ];
    process.stdout.write(`${lines.join("\n")}\n`);
    process.exit(0);
  })
  .catch((err: unknown) => {
    logger.error({ err }, "session issues demo seed failed");
    process.exit(1);
  });
