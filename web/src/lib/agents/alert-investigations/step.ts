import { and, eq, inArray } from "drizzle-orm";
import { agentRoutines } from "@/lib/agents/schema";
import type { FlagSubject } from "@/lib/contracts/feature-flags";
import type { DrainStep } from "@/lib/contracts/registry";
import { getDb } from "@/lib/platform/db/client";
import { featureOffForAll } from "@/lib/platform/experimental-features";
import { getLogger } from "@/lib/platform/logger";
import {
  claimReply,
  expireInvestigations,
  incidentsWithoutInvestigation,
  openInvestigations,
  recentProjects,
  repliesDue,
  settleReply,
} from "@/lib/views/incidents/investigations";
import { deploymentOrigin } from "@/lib/views/slack/app";
import { replyInThread, type SlackWorkspaceDeps } from "@/lib/views/slack/channels";
import { slackWorkspace } from "@/lib/views/slack/workspace";
import { ALERT_INVESTIGATION_FLAG, alertInvestigationEnabled } from "./gate";
import { investigationReply } from "./reply";
import { ALERT_TRIAGE_ROUTINE } from "./run";

/**
 * The `alert_investigations` drain step (`alertInvestigation`, ADR-0033), for the projects with
 * the flag on: each new incident gets its investigation, `pending` until the event triage's run of
 * its fire starts (`run.ts`), or `skipped` at once when the project's event triage routine is off;
 * what waited too long ends; and each finding is replied once in the Slack thread of the alert
 * message, at every channel destination the app posted it to. A webhook's message has no thread:
 * nothing more goes there. Like every agents step, it is idle while the deployment has no model.
 */

/** Owned (ADR-0004): every read is injectable. */
export interface AlertInvestigationsStepDeps {
  db(): ReturnType<typeof getDb>;
  now(): Date;
  /** True when no organization can have the flag on: the step reads nothing. */
  offForAll(): boolean;
  enabled(subject: FlagSubject): Promise<boolean>;
  /** This deployment's origin, for the links. */
  origin(): string;
  workspace(): SlackWorkspaceDeps;
}

export const defaultAlertInvestigationsStepDeps: AlertInvestigationsStepDeps = {
  db: () => getDb(),
  now: () => new Date(),
  offForAll: () => featureOffForAll(ALERT_INVESTIGATION_FLAG),
  enabled: (subject) => alertInvestigationEnabled(subject),
  origin: () => deploymentOrigin(),
  workspace: () => slackWorkspace(),
};

const log = getLogger("agents.alert-investigations");

const NOTHING = {
  alertInvestigationsOpened: 0,
  alertInvestigationsSkipped: 0,
  alertInvestigationsExpired: 0,
  alertInvestigationRepliesPosted: 0,
  alertInvestigationRepliesFailed: 0,
};

export function alertInvestigationsStep(
  deps: AlertInvestigationsStepDeps = defaultAlertInvestigationsStepDeps,
): DrainStep {
  return {
    name: "alert_investigations",
    phase: "after",
    run: () => runAlertInvestigations(deps),
  };
}

/**
 * One tick of the step: what it opened, skipped, ended and replied. The projects with work come
 * first, and the flag is decided for each, so the reads take the flag-on projects' rows only.
 */
export async function runAlertInvestigations(
  deps: AlertInvestigationsStepDeps = defaultAlertInvestigationsStepDeps,
): Promise<typeof NOTHING> {
  if (deps.offForAll()) return NOTHING;
  const db = deps.db();
  const now = deps.now();
  const on = await projectsOn(await recentProjects(now, db), deps);
  const opened = await openNew(db, now, on);
  const expired = await expireInvestigations(now, db);
  const replies = await reply(db, now, on, deps);
  return {
    alertInvestigationsOpened: opened.pending,
    alertInvestigationsSkipped: opened.skipped,
    alertInvestigationsExpired: expired.notStarted + expired.lost,
    alertInvestigationRepliesPosted: replies.posted,
    alertInvestigationRepliesFailed: replies.failed,
  };
}

/** The projects with the flag on; a failed decision is off. */
async function projectsOn(
  candidates: readonly { projectId: string; organizationId: string }[],
  deps: AlertInvestigationsStepDeps,
): Promise<string[]> {
  const decided = await Promise.all(
    candidates.map(async ({ projectId, organizationId }) =>
      (await deps.enabled({ projectId, organizationId }).catch(() => false)) ? [projectId] : [],
    ),
  );
  return decided.flat();
}

async function openNew(
  db: ReturnType<typeof getDb>,
  now: Date,
  projectIds: readonly string[],
): Promise<{ pending: number; skipped: number }> {
  const incidents = await incidentsWithoutInvestigation(now, projectIds, db);
  if (incidents.length === 0) return { pending: 0, skipped: 0 };
  const triageOn = await projectsWithTriage(db, [...new Set(incidents.map((i) => i.projectId))]);
  const rows = incidents.map(({ incidentId, projectId }) =>
    triageOn.has(projectId)
      ? { incidentId, projectId }
      : { incidentId, projectId, skipReason: "agent_off" as const },
  );
  await openInvestigations(rows, now, db);
  const skipped = rows.filter((row) => "skipReason" in row).length;
  return { pending: rows.length - skipped, skipped };
}

/** The projects whose event triage routine is installed and on. */
async function projectsWithTriage(
  db: ReturnType<typeof getDb>,
  projectIds: readonly string[],
): Promise<Set<string>> {
  const rows = await db
    .select({ projectId: agentRoutines.projectId })
    .from(agentRoutines)
    .where(
      and(
        inArray(agentRoutines.projectId, [...projectIds]),
        eq(agentRoutines.systemKey, ALERT_TRIAGE_ROUTINE),
        eq(agentRoutines.enabled, true),
      ),
    );
  return new Set(rows.map(({ projectId }) => projectId));
}

async function reply(
  db: ReturnType<typeof getDb>,
  now: Date,
  projectIds: readonly string[],
  deps: AlertInvestigationsStepDeps,
): Promise<{ posted: number; failed: number }> {
  let posted = 0;
  let failed = 0;
  for (const due of await repliesDue(now, projectIds, db)) {
    const { destinationId, organizationId, teamId, channelId, ts } = due.message;
    if (!(await claimReply(due.incidentId, destinationId, now, db))) continue;
    const message = investigationReply(due, deps.origin());
    let result: Awaited<ReturnType<typeof replyInThread>>;
    try {
      result = await replyInThread(
        { organizationId, teamId, channelId, threadTs: ts },
        message,
        deps.workspace(),
      );
    } catch {
      result = { ok: false, code: "unreachable" };
    }
    await settleReply(due.incidentId, destinationId, result, db);
    if (result.ok) posted += 1;
    else {
      failed += 1;
      // Slack's code only: the reply holds the agent's words.
      log.warn(
        { incidentId: due.incidentId, destinationId, code: result.code },
        "alert investigation reply failed",
      );
    }
  }
  return { posted, failed };
}
