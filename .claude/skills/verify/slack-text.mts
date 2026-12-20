/**
 * Prints the Slack text of a rule's fire and recovery messages, as the delivery builds them: it
 * sets the rule's sent messages pending again, runs the real delivery (`deliverAlerts`) with a
 * notifier that keeps the text instead of posting it, and prints each text. So the text has the
 * incident link the delivery reads from `alert_events`. No Slack is called. Refuses a database
 * that is not on this machine.
 *
 *   cd web && pnpm exec tsx ../.claude/skills/verify/slack-text.mts <rule-id> <base-url>
 */
import { sql } from "drizzle-orm";
import { assertLocalDatabase } from "@/lib/console/seed/local-database";
import { getDb } from "@/lib/platform/db/client";
import { deliverAlerts } from "@/lib/views/alerts/deliver";
import type { AlertNotifier } from "@/lib/views/alerts/notifier";
import { slackNoticeMessage } from "@/lib/views/alerts/slack-message";

async function main(): Promise<void> {
  assertLocalDatabase("print the Slack text of a verify rule");
  const [ruleId, baseUrl] = process.argv.slice(2);
  if (!ruleId || !baseUrl) throw new Error("usage: slack-text.mts <rule-id> <base-url>");
  const db = getDb();
  await db.execute(sql`
    update alert_events set delivery = 'pending', attempts = 0, claimed_at = null
    where rule_id = ${ruleId} and notice is not null`);
  const texts: string[] = [];
  const keeper: AlertNotifier = {
    async send(notice) {
      if (notice.ruleId === ruleId) texts.push(slackNoticeMessage(notice, baseUrl).text);
      return { sentTo: [...notice.sentTo], error: null };
    },
  };
  await deliverAlerts(keeper, {}, db);
  process.stdout.write(`${texts.join("\n\n")}\n`);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
