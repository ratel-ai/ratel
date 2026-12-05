/**
 * Mints a fresh API key for the seeded project (OSS edition, local organization) and prints its plaintext on stdout, so that
 * `verify.sh` can call `/api/mcp` with it. The verify run's database is a throwaway container:
 * the key dies with it. Refuses a database that is not on this machine.
 *
 *   cd web && pnpm exec tsx ../.claude/skills/verify/mint-key.mts <project-slug>
 */
import { assertLocalDatabase } from "@/lib/console/seed/local-database";
import { stableProjectId } from "@/lib/console/seed/replace-project";
import { createSeedKey } from "@/lib/console/seed/site-copilot-seed";
import { LOCAL_ORGANIZATION_ID } from "@/lib/adapters/oss/session";
import { getProjectById } from "@/lib/platform/projects/queries";
import { getDb } from "@/lib/platform/db/client";

const KEY_NAME = "verify-key";

async function main(): Promise<void> {
  assertLocalDatabase("mint a verify key");
  const slug = process.argv[2] ?? "site-copilot";
  const db = getDb();
  // The seed gives a project a stable id per organization and slug (`stableProjectId`).
  const projectId = stableProjectId(LOCAL_ORGANIZATION_ID, slug);
  if (!(await getProjectById(projectId, db))) {
    throw new Error(`no project "${slug}" in the local organization; run the seed first`);
  }
  process.stdout.write(`${await createSeedKey(projectId, db, KEY_NAME)}\n`);
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    console.error(`[mint-key] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
