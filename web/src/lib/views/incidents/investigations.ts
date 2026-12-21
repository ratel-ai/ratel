import { and, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { notOnHold } from "@/lib/platform/org-hold/sql";
import { projects } from "@/lib/platform/projects/schema";
import { alertSlackMessages } from "@/lib/views/alerts/schema";
import type { AlertSlackMessage } from "@/lib/views/alerts/slack-messages";
import {
  type AlertIncidentInvestigationRow,
  alertIncidentInvestigations,
  alertIncidents,
  alertInvestigationReplies,
} from "@/lib/views/incidents/schema";
import type {
  IncidentInvestigation,
  InvestigationCard,
  InvestigationSkipReason,
} from "@/lib/views/incidents/types";

/**
 * What the project agent found about each incident (`alertInvestigation`, ADR-0033): the rows of
 * `alert_incident_investigations` and the Slack replies of `alert_investigation_replies`. The
 * agents write them (`lib/agents/alert-investigations`); the incident's reads show them.
 */

type Db = ReturnType<typeof getDb>;

/** How far back a new incident is taken: one that opened before is not investigated. */
export const INVESTIGATION_LOOKBACK_MS = 24 * 3_600_000;
/** A pending investigation whose run did not start in this time is skipped (`not_started`). */
export const START_TIMEOUT_MS = 2 * 3_600_000;
/** A running investigation whose run did not end in this time failed with its run. */
export const RUN_TIMEOUT_MS = 2 * 3_600_000;
/** How long after its end a finding is still replied in Slack. */
export const REPLY_WINDOW_MS = 24 * 3_600_000;
/** The first try and 2 more. */
export const REPLY_MAX_ATTEMPTS = 3;
/** A reply's claim older than this was lost with its drain. */
const REPLY_CLAIM_MS = 5 * 60_000;

export const LOST_RUN_TEXT = "The agent's run did not end: no finding.";

/** How a run ended, as its investigation keeps it. */
export type InvestigationEnd =
  | { status: "done"; summary: string; cards: InvestigationCard[] }
  | {
      status: "skipped";
      skipReason: InvestigationSkipReason;
      summary: string;
      cards: InvestigationCard[];
    }
  | { status: "failed"; error: string; cards: InvestigationCard[] };

/** An investigation's Slack reply that is due: where, and what to say. */
export interface DueReply {
  incidentId: string;
  projectId: string;
  ruleName: string;
  openedAt: Date;
  message: Omit<AlertSlackMessage, "eventId">;
  investigation: IncidentInvestigation;
}

export async function getInvestigation(
  incidentId: string,
  db: Pick<Db, "select"> = getDb(),
): Promise<IncidentInvestigation | null> {
  const [row] = await db
    .select()
    .from(alertIncidentInvestigations)
    .where(eq(alertIncidentInvestigations.incidentId, incidentId));
  return row ? toInvestigation(row) : null;
}

/** The incidents of the project that these `alert_events` fires opened. */
export async function incidentsFiredBy(
  projectId: string,
  alertEventIds: readonly string[],
  db: Pick<Db, "select"> = getDb(),
): Promise<string[]> {
  if (alertEventIds.length === 0) return [];
  const rows = await db
    .select({ id: alertIncidents.id })
    .from(alertIncidents)
    .where(
      and(
        eq(alertIncidents.projectId, projectId),
        inArray(alertIncidents.fireEventId, [...alertEventIds]),
      ),
    )
    .orderBy(alertIncidents.openedAt);
  return rows.map(({ id }) => id);
}

/**
 * The run of the fires starts: each incident is `running`, with the run. Only an investigation
 * that waits (`pending`, `running`) or was skipped before any run came (`agent_off`,
 * `not_started`) starts: one that ended (`done`, `failed`, the triage's skip) keeps how it ended,
 * also when the same job runs again.
 */
export async function startInvestigations(
  input: {
    projectId: string;
    incidentIds: readonly string[];
    routineRunId: string;
    threadId: string;
  },
  now: Date,
  db: Pick<Db, "insert"> = getDb(),
): Promise<void> {
  if (input.incidentIds.length === 0) return;
  const running = {
    status: "running" as const,
    skipReason: null,
    summary: null,
    error: null,
    routineRunId: input.routineRunId,
    threadId: input.threadId,
    cards: [],
    startedAt: now,
    finishedAt: null,
  };
  await db
    .insert(alertIncidentInvestigations)
    .values(
      input.incidentIds.map((incidentId) => ({
        incidentId,
        projectId: input.projectId,
        createdAt: now,
        ...running,
      })),
    )
    .onConflictDoUpdate({
      target: alertIncidentInvestigations.incidentId,
      set: running,
      where: or(
        inArray(alertIncidentInvestigations.status, ["pending", "running"]),
        and(
          eq(alertIncidentInvestigations.status, "skipped"),
          inArray(alertIncidentInvestigations.skipReason, ["agent_off", "not_started"]),
        ),
      ),
    });
}

/** The run of a thread ended: its running investigations keep how. Returns their incidents. */
export async function finishInvestigations(
  threadId: string,
  end: InvestigationEnd,
  now: Date,
  db: Pick<Db, "update"> = getDb(),
): Promise<string[]> {
  const rows = await db
    .update(alertIncidentInvestigations)
    .set({
      status: end.status,
      skipReason: end.status === "skipped" ? end.skipReason : null,
      summary: end.status === "failed" ? null : end.summary,
      error: end.status === "failed" ? end.error : null,
      cards: end.cards,
      finishedAt: now,
    })
    .where(
      and(
        eq(alertIncidentInvestigations.threadId, threadId),
        eq(alertIncidentInvestigations.status, "running"),
      ),
    )
    .returning({ incidentId: alertIncidentInvestigations.incidentId });
  return rows.map(({ incidentId }) => incidentId);
}

/**
 * The projects the step may have work in: those with an incident of the last day, or a finding of
 * the last day, of organizations not on hold. Few rows: the step decides the flag for each, then
 * reads their work only, so the incidents of flag-off projects never fill its reads.
 */
export async function recentProjects(
  now: Date,
  db: Pick<Db, "selectDistinct"> = getDb(),
): Promise<{ projectId: string; organizationId: string }[]> {
  const [opened, finished] = await Promise.all([
    db
      .selectDistinct({
        projectId: alertIncidents.projectId,
        organizationId: projects.organizationId,
      })
      .from(alertIncidents)
      .innerJoin(projects, eq(projects.id, alertIncidents.projectId))
      .where(
        and(
          gte(alertIncidents.openedAt, new Date(now.getTime() - INVESTIGATION_LOOKBACK_MS)),
          notOnHold(alertIncidents.projectId),
        ),
      ),
    db
      .selectDistinct({
        projectId: alertIncidentInvestigations.projectId,
        organizationId: projects.organizationId,
      })
      .from(alertIncidentInvestigations)
      .innerJoin(projects, eq(projects.id, alertIncidentInvestigations.projectId))
      .where(
        and(
          gte(alertIncidentInvestigations.finishedAt, new Date(now.getTime() - REPLY_WINDOW_MS)),
          notOnHold(alertIncidentInvestigations.projectId),
        ),
      ),
  ]);
  const byId = new Map([...opened, ...finished].map((row) => [row.projectId, row]));
  return [...byId.values()].sort((a, b) => a.projectId.localeCompare(b.projectId));
}

/** The incidents of the last day of these projects with no investigation yet. */
export async function incidentsWithoutInvestigation(
  now: Date,
  projectIds: readonly string[],
  db: Pick<Db, "select"> = getDb(),
): Promise<{ incidentId: string; projectId: string; organizationId: string }[]> {
  if (projectIds.length === 0) return [];
  return db
    .select({
      incidentId: alertIncidents.id,
      projectId: alertIncidents.projectId,
      organizationId: projects.organizationId,
    })
    .from(alertIncidents)
    .innerJoin(projects, eq(projects.id, alertIncidents.projectId))
    .leftJoin(
      alertIncidentInvestigations,
      eq(alertIncidentInvestigations.incidentId, alertIncidents.id),
    )
    .where(
      and(
        isNull(alertIncidentInvestigations.incidentId),
        inArray(alertIncidents.projectId, [...projectIds]),
        gte(alertIncidents.openedAt, new Date(now.getTime() - INVESTIGATION_LOOKBACK_MS)),
        notOnHold(alertIncidents.projectId),
      ),
    )
    .orderBy(alertIncidents.openedAt)
    .limit(500);
}

/**
 * New investigations: `pending` until their run starts, or `skipped` at once with the reason. One
 * that exists already is kept as it is.
 */
export async function openInvestigations(
  rows: readonly { incidentId: string; projectId: string; skipReason?: InvestigationSkipReason }[],
  now: Date,
  db: Pick<Db, "insert"> = getDb(),
): Promise<void> {
  if (rows.length === 0) return;
  await db
    .insert(alertIncidentInvestigations)
    .values(
      rows.map(({ incidentId, projectId, skipReason }) => ({
        incidentId,
        projectId,
        status: skipReason ? ("skipped" as const) : ("pending" as const),
        skipReason: skipReason ?? null,
        createdAt: now,
        finishedAt: skipReason ? now : null,
      })),
    )
    .onConflictDoNothing();
}

/**
 * Ends what waited too long: a pending one whose run never started is skipped (`not_started`), and
 * a running one whose run never ended failed (its job died without its end).
 */
export async function expireInvestigations(
  now: Date,
  db: Pick<Db, "update"> = getDb(),
): Promise<{ notStarted: number; lost: number }> {
  const notStarted = await db
    .update(alertIncidentInvestigations)
    .set({ status: "skipped", skipReason: "not_started", finishedAt: now })
    .where(
      and(
        eq(alertIncidentInvestigations.status, "pending"),
        lt(alertIncidentInvestigations.createdAt, new Date(now.getTime() - START_TIMEOUT_MS)),
      ),
    )
    .returning({ incidentId: alertIncidentInvestigations.incidentId });
  const lost = await db
    .update(alertIncidentInvestigations)
    .set({ status: "failed", error: LOST_RUN_TEXT, finishedAt: now })
    .where(
      and(
        eq(alertIncidentInvestigations.status, "running"),
        lt(alertIncidentInvestigations.startedAt, new Date(now.getTime() - RUN_TIMEOUT_MS)),
      ),
    )
    .returning({ incidentId: alertIncidentInvestigations.incidentId });
  return { notStarted: notStarted.length, lost: lost.length };
}

/**
 * The replies to post in these projects: the findings of the last day (`done`, or the triage's
 * no-action), at each Slack message of their fire, not posted, not claimed by a live drain, under
 * the attempts' cap.
 */
export async function repliesDue(
  now: Date,
  projectIds: readonly string[],
  db: Pick<Db, "select"> = getDb(),
): Promise<DueReply[]> {
  if (projectIds.length === 0) return [];
  const lostClaim = new Date(now.getTime() - REPLY_CLAIM_MS);
  const rows = await db
    .select({
      investigation: alertIncidentInvestigations,
      ruleName: alertIncidents.ruleName,
      openedAt: alertIncidents.openedAt,
      message: {
        destinationId: alertSlackMessages.destinationId,
        organizationId: alertSlackMessages.organizationId,
        teamId: alertSlackMessages.teamId,
        channelId: alertSlackMessages.channelId,
        ts: alertSlackMessages.ts,
      },
    })
    .from(alertIncidentInvestigations)
    .innerJoin(alertIncidents, eq(alertIncidents.id, alertIncidentInvestigations.incidentId))
    .innerJoin(alertSlackMessages, eq(alertSlackMessages.eventId, alertIncidents.fireEventId))
    .leftJoin(
      alertInvestigationReplies,
      and(
        eq(alertInvestigationReplies.incidentId, alertIncidentInvestigations.incidentId),
        eq(alertInvestigationReplies.destinationId, alertSlackMessages.destinationId),
      ),
    )
    .where(
      and(
        replyable(),
        inArray(alertIncidentInvestigations.projectId, [...projectIds]),
        gte(alertIncidentInvestigations.finishedAt, new Date(now.getTime() - REPLY_WINDOW_MS)),
        notOnHold(alertIncidentInvestigations.projectId),
        or(
          isNull(alertInvestigationReplies.incidentId),
          and(
            isNull(alertInvestigationReplies.postedAt),
            lt(alertInvestigationReplies.attempts, REPLY_MAX_ATTEMPTS),
            or(
              isNull(alertInvestigationReplies.claimedAt),
              lt(alertInvestigationReplies.claimedAt, lostClaim),
            ),
          ),
        ),
      ),
    )
    .orderBy(alertIncidentInvestigations.finishedAt)
    .limit(100);
  return rows.map(({ investigation, ruleName, openedAt, message }) => ({
    incidentId: investigation.incidentId,
    projectId: investigation.projectId,
    ruleName,
    openedAt,
    message,
    investigation: toInvestigation(investigation),
  }));
}

/**
 * Claims one reply before its post, with its attempt counted. False: posted, claimed by a live
 * drain, or out of attempts.
 */
export async function claimReply(
  incidentId: string,
  destinationId: string,
  now: Date,
  db: Pick<Db, "insert"> = getDb(),
): Promise<boolean> {
  const lostClaim = new Date(now.getTime() - REPLY_CLAIM_MS);
  const rows = await db
    .insert(alertInvestigationReplies)
    .values({ incidentId, destinationId, attempts: 1, claimedAt: now })
    .onConflictDoUpdate({
      target: [alertInvestigationReplies.incidentId, alertInvestigationReplies.destinationId],
      set: { attempts: sql`${alertInvestigationReplies.attempts} + 1`, claimedAt: now },
      where: and(
        isNull(alertInvestigationReplies.postedAt),
        lt(alertInvestigationReplies.attempts, REPLY_MAX_ATTEMPTS),
        or(
          isNull(alertInvestigationReplies.claimedAt),
          lt(alertInvestigationReplies.claimedAt, lostClaim),
        ),
      ),
    })
    .returning({ attempts: alertInvestigationReplies.attempts });
  return rows.length > 0;
}

/** Keeps how a claimed post went: posted with its `ts`, or failed with Slack's code. */
export async function settleReply(
  incidentId: string,
  destinationId: string,
  result: { ok: true; ts: string | null } | { ok: false; code: string },
  db: Pick<Db, "update"> = getDb(),
): Promise<void> {
  await db
    .update(alertInvestigationReplies)
    .set(
      result.ok
        ? { postedAt: sql`now()`, ts: result.ts, error: null, claimedAt: null }
        : { error: result.code, claimedAt: null },
    )
    .where(
      and(
        eq(alertInvestigationReplies.incidentId, incidentId),
        eq(alertInvestigationReplies.destinationId, destinationId),
      ),
    );
}

/** What is said in Slack: a finding, or the triage's reason for no action. */
function replyable() {
  return or(
    eq(alertIncidentInvestigations.status, "done"),
    and(
      eq(alertIncidentInvestigations.status, "skipped"),
      eq(alertIncidentInvestigations.skipReason, "triage_no_action"),
    ),
  );
}

function toInvestigation(row: AlertIncidentInvestigationRow): IncidentInvestigation {
  return {
    incidentId: row.incidentId,
    status: row.status,
    skipReason: row.skipReason,
    summary: row.summary,
    error: row.error,
    routineRunId: row.routineRunId,
    threadId: row.threadId,
    cards: row.cards,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}
