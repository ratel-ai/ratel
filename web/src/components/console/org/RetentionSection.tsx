import { Callout } from "@ratel/design-system/states";
import type { RetentionDecision } from "@/lib/jobs/retention";

/** What this install deletes, in one sentence per state (D11). */
export function retentionText(
  decision: RetentionDecision,
  days: { spans: number; logs: number },
): { title: string; body: string; warn: boolean } {
  const what =
    days.spans === days.logs
      ? `spans and logs older than ${days.spans} days`
      : `spans older than ${days.spans} days and logs older than ${days.logs} days`;
  // The other steps retention runs (lib/jobs/drain.ts, `retentionOnly`), on their own clocks;
  // retention-text.test.ts holds these numbers to the constants that set them.
  const also =
    "It also deletes runtime events after 30 days, rejected runtime events after 7 days, and intent-graph history and idle intent clusters after 30 days.";
  if (decision.enabled)
    return {
      title: "On",
      body: `The install deletes ${what}. ${also} ${decision.why === "setting" ? "DATA_RETENTION_ENABLED=1 turns it on." : "New installs delete by default: set DATA_RETENTION_ENABLED=0 to keep everything."} OTEL_SPAN_RETENTION_DAYS and OTEL_LOG_RETENTION_DAYS set the days.`,
      warn: false,
    };
  if (decision.why === "upgraded-install")
    return {
      title: "Off: this install had data before retention became the default",
      body: `Nothing is deleted, so the disk keeps growing. Set DATA_RETENTION_ENABLED=1 to delete ${what}, or DATA_RETENTION_ENABLED=0 to keep everything and hide this note. ${also}`,
      warn: true,
    };
  if (decision.why === "setting")
    return {
      title: "Off",
      body: "DATA_RETENTION_ENABLED=0: nothing is deleted.",
      warn: false,
    };
  return {
    title: "Off",
    body: `Nothing is deleted. Set DATA_RETENTION_ENABLED=1 to delete ${what}.`,
    warn: true,
  };
}

/** Organization settings > General: data retention on this install. */
export function RetentionSection({
  decision,
  days,
}: {
  decision: RetentionDecision;
  days: { spans: number; logs: number };
}) {
  const text = retentionText(decision, days);
  return (
    <Callout tone={text.warn ? "warning" : "info"} title={`Data retention: ${text.title}`}>
      {text.body}
    </Callout>
  );
}
