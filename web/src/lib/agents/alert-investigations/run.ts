import { and, eq, inArray } from "drizzle-orm";
import type { CardStore } from "@/lib/agents/cards/store";
import type { RunEvent } from "@/lib/agents/routines/types";
import { agentEvents } from "@/lib/agents/schema";
import type { FlagSubject } from "@/lib/contracts/feature-flags";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import {
  finishInvestigations,
  type InvestigationEnd,
  incidentsFiredBy,
  startInvestigations,
} from "@/lib/views/incidents/investigations";
import type { InvestigationCard } from "@/lib/views/incidents/types";
import { alertInvestigationEnabled } from "./gate";

/**
 * The event triage's run of an alert fire, tied to the fire's incident (`alertInvestigation`,
 * ADR-0033). At its start, each incident that a fire of the run opened is `running` with the run;
 * at its end, it keeps how the run ended: the run's last answer as the finding, the triage's
 * reason when the cheap model saw no need, or why it failed or stopped. The cards the run opened
 * or updated are linked. The run itself (its triage, model, budget and tools) does not change.
 * With the flag off, nothing here runs.
 */

/** The system routine whose runs investigate alert fires. */
export const ALERT_TRIAGE_ROUTINE = "event_triage";
/** The finding of a run that ended with no answer. */
export const NO_FINDING_TEXT = "The agent ended without a finding.";
const FAILED_TEXT = "The run failed.";
const STOPPED_TEXT = "The run stopped.";
/** The alert source's dedupe key of an event: `alert:<alert_events id>`. */
const ALERT_KEY_PREFIX = "alert:";

const log = getLogger("agents.alert-investigations");

/** How a run ended, as `runtime/run.ts` tells `onFinish`. */
export type RunOutcome = {
  status: "idle" | "failed" | "stopped";
  answer: string | null;
  error?: string;
  /** The run ended at its triage, with no strong model call: its answer is the reason. */
  triaged?: boolean;
};

/** One run's tie to its incidents: the card store that notes its cards, and its end. */
export interface AlertRun {
  cardStore<S extends Pick<CardStore, "recordFinding">>(store: S): S;
  finish(outcome: RunOutcome): Promise<void>;
}

/** Owned (ADR-0004): every read and write is injectable. */
export interface AlertRunDeps {
  enabled(subject: FlagSubject): Promise<boolean>;
  /** The `alert_events` ids of the run's outbox events (`agent_events` ids) that are fires. */
  alertEventIds(projectId: string, agentEventIds: readonly string[]): Promise<string[]>;
  incidentsFiredBy(projectId: string, alertEventIds: readonly string[]): Promise<string[]>;
  start(input: Parameters<typeof startInvestigations>[0]): Promise<void>;
  finish(threadId: string, end: InvestigationEnd): Promise<string[]>;
  now(): Date;
}

export const defaultAlertRunDeps: AlertRunDeps = {
  enabled: (subject) => alertInvestigationEnabled(subject),
  alertEventIds: (projectId, ids) => alertEventIdsOf(projectId, ids),
  incidentsFiredBy: (projectId, ids) => incidentsFiredBy(projectId, ids),
  start: (input) => startInvestigations(input, new Date()),
  finish: (threadId, end) => finishInvestigations(threadId, end, new Date()),
  now: () => new Date(),
};

/**
 * The tie of a routine's run to the incidents of its alert fires, or null: another routine, the
 * flag off, no fire with an incident, or a failed write (the run goes on, untied).
 */
export async function alertInvestigationRun(
  input: {
    systemKey: string | null;
    routineRunId: string | null;
    thread: { id: string; projectId: string; organizationId: string };
    events: readonly RunEvent[];
  },
  deps: AlertRunDeps = defaultAlertRunDeps,
): Promise<AlertRun | null> {
  const { systemKey, routineRunId, thread, events } = input;
  if (systemKey !== ALERT_TRIAGE_ROUTINE || !routineRunId) return null;
  const fires = events.filter(({ source, type }) => source === "alerts" && type === "alert.fired");
  if (fires.length === 0) return null;
  try {
    const subject = { projectId: thread.projectId, organizationId: thread.organizationId };
    if (!(await deps.enabled(subject))) return null;
    const alertEventIds = await deps.alertEventIds(
      thread.projectId,
      fires.map(({ id }) => id),
    );
    const incidentIds = await deps.incidentsFiredBy(thread.projectId, alertEventIds);
    if (incidentIds.length === 0) return null;
    await deps.start({
      projectId: thread.projectId,
      incidentIds,
      routineRunId,
      threadId: thread.id,
    });
  } catch (error) {
    log.error({ err: error, threadId: thread.id }, "alert investigation: start failed");
    return null;
  }
  return tiedRun(thread.id, deps);
}

/** The `alert_events` ids behind the fires among these outbox events. */
export async function alertEventIdsOf(
  projectId: string,
  agentEventIds: readonly string[],
  db: Pick<ReturnType<typeof getDb>, "select"> = getDb(),
): Promise<string[]> {
  if (agentEventIds.length === 0) return [];
  const rows = await db
    .select({ dedupeKey: agentEvents.dedupeKey })
    .from(agentEvents)
    .where(
      and(
        eq(agentEvents.projectId, projectId),
        eq(agentEvents.source, "alerts"),
        eq(agentEvents.type, "alert.fired"),
        inArray(agentEvents.id, [...agentEventIds]),
      ),
    );
  return rows.flatMap(({ dedupeKey }) =>
    dedupeKey.startsWith(ALERT_KEY_PREFIX) ? [dedupeKey.slice(ALERT_KEY_PREFIX.length)] : [],
  );
}

function tiedRun(threadId: string, deps: AlertRunDeps): AlertRun {
  // The run's cards, by id: an update keeps the newest title.
  const cards = new Map<string, InvestigationCard>();
  return {
    cardStore(store) {
      return {
        ...store,
        async recordFinding(input, limits) {
          const result = await store.recordFinding(input, limits);
          if (result.outcome === "created" || result.outcome === "updated") {
            const { id, kind, title } = result.card;
            cards.set(id, { id, kind, title });
          }
          return result;
        },
      };
    },
    async finish(outcome) {
      try {
        await deps.finish(threadId, endOf(outcome, [...cards.values()]));
      } catch (error) {
        log.error({ err: error, threadId }, "alert investigation: end failed");
      }
    },
  };
}

function endOf(outcome: RunOutcome, cards: InvestigationCard[]): InvestigationEnd {
  if (outcome.status === "idle" && outcome.triaged) {
    return {
      status: "skipped",
      skipReason: "triage_no_action",
      summary: outcome.answer ?? NO_FINDING_TEXT,
      cards,
    };
  }
  if (outcome.status === "idle") {
    return { status: "done", summary: outcome.answer ?? NO_FINDING_TEXT, cards };
  }
  const fallback = outcome.status === "failed" ? FAILED_TEXT : STOPPED_TEXT;
  return { status: "failed", error: outcome.error ?? fallback, cards };
}
