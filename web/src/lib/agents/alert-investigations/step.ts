import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { agentRoutines } from "@/lib/agents/schema";
import type { FlagSubject } from "@/lib/contracts/feature-flags";
import type { DrainStep } from "@/lib/contracts/registry";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { projects } from "@/lib/platform/projects/schema";
import {
  claimReply,
  expireInvestigations,
  incidentsWithoutInvestigation,
  openInvestigations,
  repliesDue,
  settleReply,
} from "@/lib/views/incidents/investigations";
import { deploymentOrigin } from "@/lib/views/slack/app";
import { replyInThread, type SlackWorkspaceDeps } from "@/lib/views/slack/channels";
import { slackWorkspace } from "@/lib/views/slack/workspace";
import { alertInvestigationEnabled } from "./gate";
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
  enabled(subject: FlagSubject): Promise<boolean>;
  /** This deployment's origin, for the links. */
  origin(): string;
  workspace(): SlackWorkspaceDeps;
}

export const defaultAlertInvestigationsStepDeps: AlertInvestigationsStepDeps = {
  db: () => getDb(),
  now: () => new Date(),
  enabled: (subject) => alertInvestigationEnabled(subject),
  origin: () => deploymentOrigin(),
  workspace: () => slackWorkspace(),
};

const log = getLogger("agents.alert-investigations");

export function alertInvestigationsStep(
  deps: AlertInvestigationsStepDeps = defaultAlertInvestigationsStepDeps,
): DrainStep {
  return {
    name: "alert_investigations",
    phase: "after",
    run: () => runAlertInvestigations(deps),
  };
}

/** One tick of the step: what it opened, skipped, ended and replied. */
export async function runAlertInvestigations(
  deps: AlertInvestigationsStepDeps = defaultAlertInvestigationsStepDeps,
) {
  const db = deps.db();
  const now = deps.now();
  const enabled = projectGate(db, deps);
  const opened = await openNew(db, now, enabled);
  const expired = await expireInvestigations(now, db);
  const replies = await reply(db, now, enabled, deps);
  return {
    alertInvestigationsOpened: opened.pending,
    alertInvestigationsSkipped: opened.skipped,
    alertInvestigationsExpired: expired.notStarted + expired.lost,
    alertInvestigationRepliesPosted: replies.posted,
    alertInvestigationRepliesFailed: replies.failed,
  };
}

/** The flag of each project, read once per tick. */
function projectGate(db: ReturnType<typeof getDb>, deps: AlertInvestigationsStepDeps) {
  const decided = new Map<string, Promise<boolean>>();
  return (projectId: string, organizationId?: string): Promise<boolean> => {
    let decision = decided.get(projectId);
    if (!decision) {
      decision = (async () => {
        const organization = organizationId ?? (await organizationOf(db, projectId));
        return organization ? deps.enabled({ projectId, organizationId: organization }) : false;
      })().catch(() => false);
      decided.set(projectId, decision);
    }
    return decision;
  };
}

async function openNew(
  db: ReturnType<typeof getDb>,
  now: Date,
  enabled: ReturnType<typeof projectGate>,
): Promise<{ pending: number; skipped: number }> {
  const incidents = await incidentsWithoutInvestigation(now, db);
  const on: typeof incidents = [];
  for (const incident of incidents) {
    if (await enabled(incident.projectId, incident.organizationId)) on.push(incident);
  }
  if (on.length === 0) return { pending: 0, skipped: 0 };
  const triageOn = await projectsWithTriage(db, [...new Set(on.map((i) => i.projectId))]);
  const rows = on.map(({ incidentId, projectId }) =>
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
        isNotNull(agentRoutines.systemKey),
        eq(agentRoutines.systemKey, ALERT_TRIAGE_ROUTINE),
        eq(agentRoutines.enabled, true),
      ),
    );
  return new Set(rows.map(({ projectId }) => projectId));
}

async function reply(
  db: ReturnType<typeof getDb>,
  now: Date,
  enabled: ReturnType<typeof projectGate>,
  deps: AlertInvestigationsStepDeps,
): Promise<{ posted: number; failed: number }> {
  let posted = 0;
  let failed = 0;
  for (const due of await repliesDue(now, db)) {
    if (!(await enabled(due.projectId, due.message.organizationId))) continue;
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

async function organizationOf(
  db: ReturnType<typeof getDb>,
  projectId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ organizationId: projects.organizationId })
    .from(projects)
    .where(eq(projects.id, projectId));
  return row?.organizationId ?? null;
}
