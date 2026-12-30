/**
 * Connects the local organization to a fake Slack workspace and adds a channel destination to the
 * seeded project, for `verify.sh --investigation`. The token is a fake one that only the local fake
 * Slack server (SLACK_URL) sees. Prints the destination id. Refuses a database that is not on this
 * machine.
 *
 *   cd web && pnpm exec tsx ../.claude/skills/verify/seed-slack.mts <project-slug>
 */
import { LOCAL_ORGANIZATION_ID } from "@/lib/adapters/oss/session";
import { assertLocalDatabase } from "@/lib/console/seed/local-database";
import { stableProjectId } from "@/lib/console/seed/replace-project";
import { getDb } from "@/lib/platform/db/client";
import { createChannelDestination } from "@/lib/views/alerts/destinations";
import { SLACK_BOT_SCOPES } from "@/lib/views/slack/app";
import { saveSlackConnection } from "@/lib/views/slack/store";

async function main(): Promise<void> {
  assertLocalDatabase("seed a fake Slack workspace");
  const slug = process.argv[2] ?? "site-copilot";
  const db = getDb();
  const projectId = stableProjectId(LOCAL_ORGANIZATION_ID, slug);
  await saveSlackConnection(
    {
      organizationId: LOCAL_ORGANIZATION_ID,
      teamId: "TVERIFY01",
      teamName: "Verify",
      token: "xoxb-verify-fake",
      actor: "verify",
      scopes: [...SLACK_BOT_SCOPES],
    },
    db,
  );
  const id = await createChannelDestination(
    {
      projectId,
      name: "#verify-alerts",
      teamId: "TVERIFY01",
      channelId: "CVERIFY01",
      accessError: null,
      actor: "verify",
    },
    db,
  );
  if (id === "taken" || typeof id !== "string") throw new Error(`no destination: ${String(id)}`);
  process.stdout.write(`${id}\n`);
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    console.error(`[seed-slack] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
