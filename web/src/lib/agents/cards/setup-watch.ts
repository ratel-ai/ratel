import { createDrizzleSlackCardStore } from "@/lib/agents/slack/store";
import { loadAlertBaseline } from "@/lib/console/onboarding/flow/alert-baseline";
import { loadScorerFacts } from "@/lib/console/onboarding/flow/scorer-facts";
import { type WatchSignal, watchSignals } from "@/lib/console/onboarding/plan/watch";
import { getDb } from "@/lib/platform/db/client";
import { providersForProject } from "@/lib/platform/provider-routing";
import { decisionEngineConfigured } from "@/lib/readings/decisions/engine";
import { listDestinations } from "@/lib/views/alerts/destinations";
import { getSlackConnection } from "@/lib/views/slack/store";

/** What the watch card reads of the project: its signals, and where its alerts go. */

const NO_NUMBERS = { errorRate: null, dailyCost: null, p95Ms: null };

/** The signals to suggest. A read that fails leaves its part at the usual line. */
export async function readWatchSignals(projectId: string): Promise<WatchSignal[]> {
  const [baseline, scorer, judge] = await Promise.all([
    loadAlertBaseline(projectId).catch(() => NO_NUMBERS),
    loadScorerFacts(projectId).catch(() => ({ content: false, p95Ms: null })),
    providersForProject(projectId)
      .then(({ decisions }) => decisionEngineConfigured(undefined, decisions))
      .catch(() => false),
  ]);
  return watchSignals({ baseline, scorer, judge });
}

/** Where the alerts of a project go: its destinations, else the Slack channel of the agent's cards. */
export type AlertTarget =
  | { kind: "destinations"; ids: string[]; label: string }
  | { kind: "channel"; channelId: string; label: string };

/** Null when alerts show in the console only. */
export async function alertTarget(project: {
  id: string;
  organizationId: string;
}): Promise<AlertTarget | null> {
  const destinations = await listDestinations(project.id);
  if (destinations.length > 0) {
    return {
      kind: "destinations",
      ids: destinations.map(({ id }) => id),
      label: destinations.map(({ name }) => name).join(", "),
    };
  }
  const connection = await getSlackConnection(project.organizationId);
  if (!connection || connection.lost) return null;
  const channel = await createDrizzleSlackCardStore(getDb()).channel(project.id);
  return channel
    ? { kind: "channel", channelId: channel.channelId, label: `#${channel.channelName}` }
    : null;
}
