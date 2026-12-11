/**
 * Seed the library desk (`lib/console/seed/decision-sessions.ts`) into the local database: sessions
 * whose agent filters what it found before it answers, to see the Decision step in the replay.
 * Writes through the traces route handler in-process, and drains, so each session opens at once.
 *
 *   DATABASE_URL=postgres://... pnpm --filter @ratel/platform seed:decisions
 *
 * Replaces its own projects on a rerun. Refuses a database that is not on this machine.
 */
import {
  DECISION_SESSIONS,
  OWN_NAME_SESSIONS,
  renderDecisionSessions,
  type SeedSession,
} from "@/lib/console/seed/decision-sessions";
import { assertLocalDatabase } from "@/lib/console/seed/local-database";
import { replaceProject, resolveSeedOrganization } from "@/lib/console/seed/replace-project";
import { settleProjectQueue } from "@/lib/console/seed/settle-queue";
import { createSeedKey, sendSeedTraces } from "@/lib/console/seed/site-copilot-seed";
import { runDrainTick } from "@/lib/jobs/drain";
import { enqueueBuildTraceTurnsJob } from "@/lib/ledger/turns/queries";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { sessionReplayHref } from "@/lib/views/session-replay/view";

const logger = getLogger("scripts/seed-decisions");
const TICKS = 3;

const PROJECTS: readonly { slug: string; name: string; sessions: readonly SeedSession[] }[] = [
  { slug: "library-desk", name: "Library desk", sessions: DECISION_SESSIONS },
  // These two send the desk's own names on the root. No mapping is set: the replay has no Decision
  // step until change_attribute_mapping names the keys (docs/self-hosting/sending-data.md).
  { slug: "branch-desk", name: "Branch desk (own names)", sessions: OWN_NAME_SESSIONS },
  { slug: "branch-desk-2", name: "Branch desk 2 (own names)", sessions: OWN_NAME_SESSIONS },
];

async function main() {
  assertLocalDatabase("seed the library desk");
  // The turns close at once, so that the first drain reads whole sessions.
  process.env.TRACE_TURNS_IDLE_CLOSE_MS ??= "1000";
  const org = await resolveSeedOrganization();
  const db = getDb();
  const anchorMs = Date.now();
  const seeded: { slug: string; id: string; sessions: readonly SeedSession[] }[] = [];
  for (const { slug, name, sessions } of PROJECTS) {
    const { id } = await replaceProject(db, {
      organizationId: org.id,
      slug,
      name,
      isDemo: false,
    });
    const apiKey = await createSeedKey(id, db, `${slug}-key`);
    for (const body of renderDecisionSessions(sessions, anchorMs))
      await sendSeedTraces(apiKey, body, db);
    await enqueueBuildTraceTurnsJob(id, db, { reading: "manual" });
    seeded.push({ slug, id, sessions });
  }
  for (let i = 0; i < TICKS; i++) {
    const tick = await runDrainTick();
    if (!tick.ok) throw new Error(`drain tick ${i + 1} failed: ${tick.error ?? "unknown"}`);
    for (const { id } of seeded) await settleProjectQueue(id);
  }
  for (const { slug, id, sessions } of seeded) {
    process.stdout.write(`${slug}: project ${id}\n`);
    for (const session of sessions)
      process.stdout.write(`  ${sessionReplayHref(id, session.id)}\n`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    logger.error({ err }, "library desk seed failed");
    process.exit(1);
  });
