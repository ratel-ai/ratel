/**
 * Seed the RTL-410 profile projects into the local database: an agent host shaped like
 * Beluga MCP and a support chat with content capture off (`lib/console/seed/profile-shapes-*`).
 *
 *   pnpm --filter @ratel/platform seed:profiles [organization-id] [--drain <n>]
 *
 * Refuses a database that is not on this machine. Prints counts, never text.
 */
import { assertLocalDatabase } from "@/lib/console/seed/local-database";
import { seedProfileShapes } from "@/lib/console/seed/profile-shapes-seed";
import { resolveSeedOrganization } from "@/lib/console/seed/replace-project";
import { settleProjectQueue } from "@/lib/console/seed/settle-queue";
import { runDrainTick } from "@/lib/jobs/drain";
import { getLogger } from "@/lib/platform/logger";

const logger = getLogger("scripts/seed-profiles");

async function main() {
  assertLocalDatabase("seed the profile projects");
  const argv = process.argv.slice(2);
  const drainAt = argv.indexOf("--drain");
  const ticks = drainAt >= 0 ? Number(argv[drainAt + 1] ?? "0") : 4;
  const orgId = argv.find((arg, i) => !arg.startsWith("--") && argv[i - 1] !== "--drain");
  const org = await resolveSeedOrganization(orgId);
  const seeded = await seedProfileShapes({ organizationId: org.id });
  for (let i = 0; i < ticks; i++) {
    const tick = await runDrainTick();
    if (!tick.ok) throw new Error(`drain tick ${i + 1} failed: ${tick.error ?? "unknown"}`);
    for (const shape of seeded) await settleProjectQueue(shape.projectId);
  }
  for (const shape of seeded) {
    process.stdout.write(
      `seeded ${shape.slug}: project ${shape.projectId}, ${shape.rendered.runs} runs, ${shape.rendered.spans} spans, accepted ${JSON.stringify(shape.accepted)}\n`,
    );
  }
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    logger.error({ err }, "profile seed failed");
    process.exit(1);
  });
