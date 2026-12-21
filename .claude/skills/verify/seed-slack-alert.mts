/**
 * Seeds a Slack alert for `verify.sh --slack-chart`: a Slack connection of the local organization
 * (a fake token, every requested scope, `files:write` too), a channel destination, and a rule of
 * the metric form on the seeded project that fires on its first tick. Prints the rule id. Slack is
 * the local fake of `fake-slack.mjs` (`SLACK_URL`). Refuses a database that is not on this machine.
 *
 *   cd web && pnpm exec tsx ../.claude/skills/verify/seed-slack-alert.mts <project-slug>
 */
import { LOCAL_ORGANIZATION_ID } from "@/lib/adapters/oss/session";
import { metricQuery } from "@/lib/contracts/query";
import { assertLocalDatabase } from "@/lib/console/seed/local-database";
import { stableProjectId } from "@/lib/console/seed/replace-project";
import { getDb } from "@/lib/platform/db/client";
import { createChannelDestination } from "@/lib/views/alerts/destinations";
import { alertFormQuery } from "@/lib/views/alerts/parse-rule";
import { createAlertRule } from "@/lib/views/alerts/store";
import { formOf } from "@/lib/views/dashboards/widget";
import { SLACK_REQUESTED_SCOPES } from "@/lib/views/slack/app";
import { saveSlackConnection } from "@/lib/views/slack/store";

const TEAM = "T0VERIFY01";
const CHANNEL = "C0VERIFY01";

async function main(): Promise<void> {
  assertLocalDatabase("seed a Slack alert");
  const slug = process.argv[2] ?? "site-copilot";
  const db = getDb();
  const projectId = stableProjectId(LOCAL_ORGANIZATION_ID, slug);
  const saved = await saveSlackConnection(
    {
      organizationId: LOCAL_ORGANIZATION_ID,
      teamId: TEAM,
      teamName: "Verify",
      token: "xoxb-verify-fake",
      actor: "verify",
      scopes: SLACK_REQUESTED_SCOPES,
    },
    db,
  );
  if (saved === "taken") throw new Error("the local organization has another Slack connection");
  const destinationId = await createChannelDestination(
    { projectId, name: "#alerts", teamId: TEAM, channelId: CHANNEL, accessError: null, actor: "verify" },
    db,
  );
  if (typeof destinationId !== "string" || !/^[0-9a-f-]{36}$/.test(destinationId))
    throw new Error(`no destination: ${String(destinationId)}`);
  // The seed's traces became known just now: a day's p95 latency is over 1 s, so it fires at once.
  const ruleId = await createAlertRule(
    projectId,
    {
      name: "Slow answers",
      query: alertFormQuery(formOf(metricQuery("latency", "p95"))),
      operator: "above",
      threshold: 1_000,
      windowMinutes: 1_440,
      destinationIds: [destinationId],
    },
    "verify",
    db,
  );
  if (!ruleId) throw new Error("no rule");
  process.stdout.write(`${ruleId}\n`);
}

main()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    console.error(`[seed-slack-alert] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
