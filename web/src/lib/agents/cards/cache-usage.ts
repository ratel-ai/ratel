import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { projectRoot } from "@/lib/console/navigation";
import { events } from "@/lib/ingest/otlp/schema";
import type { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";
import {
  dismissedSql,
  dismissOffer,
  OWN_CARD,
  type SetupCardsDeps,
  type SetupOffer,
} from "./setup";

/**
 * An offer of Ratel's own in "Needs you": send the cache usage. It shows while the project's recent model
 * calls report their input tokens and none reports how many came from the prompt cache, so it goes
 * with the first value that arrives, a zero included. Its button copies a prompt for the member's
 * coding agent.
 *
 * Every member of the project gets it, and an agent with a key of the project (it can follow the
 * prompt), outside a sample project and a support session. The instrumentation is the project's, so
 * a dismiss lasts for that member in that project.
 */

export const CACHE_USAGE_CARD_ID = "9171b0c4-0000-4000-8000-000000000002";

const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** The read stops at the newest events, whatever the volume of the project. */
const NEWEST_EVENTS = 2_000;
/** Fewer calls than this say little about the instrumentation. */
const MIN_CALLS = 20;
/** Providers cache no prompt shorter than about this, so shorter ones have nothing to report. */
const MIN_AVERAGE_INPUT = 1_024;

export const CACHE_USAGE_PROMPT = `Send the prompt cache usage of our model calls to Ratel.

Our traces report the input tokens of each model call, but not how many of them came from the provider's prompt cache.

1. Find where this project calls a model and where it creates the OpenTelemetry spans of those calls.
2. If an instrumentation library makes the spans, check whether a newer version or an option reports the cached input tokens. Prefer that to custom code.
3. Otherwise, read the cached input tokens from the usage in the provider's response, also for streamed responses, and set them on the span of the call as the integer attribute gen_ai.usage.cache_read.input_tokens.
4. Never make up a value. If the provider returns 0, send 0. If it does not return the field, leave the attribute out.
5. Run one model call and show me the attribute on its span.`;

export function cacheUsageOffer(
  db: ReturnType<typeof getDb>,
  deps: Pick<SetupCardsDeps, "rights" | "restricted"> & { now(): Date },
): SetupOffer {
  const keyOf = (projectId: string) => `cache_usage:${projectId}`;
  return {
    id: CACHE_USAGE_CARD_ID,

    async read(subject) {
      const [rights, restricted] = await Promise.all([deps.rights(subject), deps.restricted()]);
      if (!rights || restricted) return null;
      const [project] = await db
        .select({
          isDemo: projects.isDemo,
          dismissed: dismissedSql(subject, keyOf(subject.projectId)),
        })
        .from(projects)
        .where(eq(projects.id, subject.projectId));
      if (!project || project.isDemo) return null;
      // The list is read every half a minute: who dismissed the card costs no read of the events.
      if (!project.dismissed && !(await cacheUseUnreported(db, subject.projectId, deps.now()))) {
        return null;
      }
      return {
        ...OWN_CARD,
        id: CACHE_USAGE_CARD_ID,
        projectId: subject.projectId,
        organizationId: subject.organizationId,
        title: "Send your cache usage",
        summary:
          "Your model calls don't say how many input tokens came from the prompt cache, so Ratel can't tell what you pay at full price.",
        myState: project.dismissed ? { status: "skipped", deferredUntil: null } : null,
        setup: {
          id: "cache_usage",
          label: "Copy prompt",
          href: projectRoot(subject.projectId),
          prompt: CACHE_USAGE_PROMPT,
          step: "cache_usage",
          topic: ["Setup", "Cache usage"],
        },
      };
    },

    dismiss: (subject) => dismissOffer(db, subject, keyOf(subject.projectId)),
  };
}

/** Whether enough recent calls with prompts long enough to cache report no cache use at all. */
async function cacheUseUnreported(
  db: ReturnType<typeof getDb>,
  projectId: string,
  now: Date,
): Promise<boolean> {
  // The expression of events_project_event_time_idx, so the read walks the index from its end.
  const eventTime = sql`coalesce(${events.occurredAt}, ${events.receivedAt})`;
  const newest = db
    .select({
      input: events.inputTokens,
      cached: events.cachedTokens,
      // An embeddings request is an event too, and has no prompt cache. Only its model tells it.
      isEmbedding: sql<boolean>`coalesce(${events.model} ~* 'embed', false)`.as("is_embedding"),
    })
    .from(events)
    .where(
      and(
        eq(events.projectId, projectId),
        gte(eventTime, new Date(now.getTime() - WINDOW_MS)),
        // Ingest takes an event dated up to two days ahead.
        lte(eventTime, now),
      ),
    )
    .orderBy(desc(eventTime))
    .limit(NEWEST_EVENTS)
    .as("newest");
  const [row] = await db
    .select({
      calls: sql<number>`(count(*) filter (where ${newest.input} > 0))::int`,
      averageInput: sql<number>`coalesce(avg(${newest.input}) filter (where ${newest.input} > 0), 0)::float8`,
      reported: sql<number>`count(${newest.cached})::int`,
    })
    .from(newest)
    .where(sql`not ${newest.isEmbedding}`);
  return (
    row !== undefined &&
    row.reported === 0 &&
    row.calls >= MIN_CALLS &&
    row.averageInput >= MIN_AVERAGE_INPUT
  );
}
