import { and, eq, inArray } from "drizzle-orm";
import { agentScorerWatch } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";
import { traceScorers } from "@/lib/views/scorers/schema";
import type { AgentEventInput, EventSource } from "../types";

/**
 * The scorers' definitions as events (spec 6.4): the scorers of a project are what the team
 * watches, so a scorer added (`scorer.definition.added`), changed (`.changed`) or removed
 * (`.removed`) is an event for the scorer watch. The source compares `trace_scorers` with the
 * scorers it saw before (`agent_scorer_watch`), and `commit` remembers them once the events are
 * in the outbox. A scorer the watch never saw is `added` when it was made in the collect's window,
 * and `known` when it is older (the first collect of a project learns the list; no routine reacts).
 */

type Db = ReturnType<typeof getDb>;

export function scorerDefinitionsEventSource(db: () => Db): EventSource {
  return {
    name: "scorers",
    async collect({ projects, since, now }) {
      if (projects.length === 0) return [];
      const organizationOf = new Map(projects.map((p) => [p.projectId, p.organizationId]));
      const ids = [...organizationOf.keys()];
      const [current, seen] = await Promise.all([
        db()
          .select({
            projectId: traceScorers.projectId,
            id: traceScorers.id,
            name: traceScorers.name,
            kind: traceScorers.kind,
            enabled: traceScorers.enabled,
            createdAt: traceScorers.createdAt,
            updatedAt: traceScorers.updatedAt,
          })
          .from(traceScorers)
          .where(inArray(traceScorers.projectId, ids)),
        db().select().from(agentScorerWatch).where(inArray(agentScorerWatch.projectId, ids)),
      ]);
      const known = new Map(seen.map((row) => [row.scorerId, row]));
      const events: AgentEventInput[] = [];
      const event = (
        projectId: string,
        what: "added" | "known" | "changed" | "removed",
        scorer: { id: string; name: string },
        version: Date,
        payload: Record<string, unknown>,
      ): AgentEventInput => ({
        projectId,
        organizationId: organizationOf.get(projectId) ?? "",
        source: "scorers",
        type: `scorer.definition.${what}`,
        // When the watch saw it: a scorer's own time can be long before the window.
        occurredAt: now,
        subjects: [{ kind: "scorer", id: scorer.id, name: scorer.name }],
        payload: { ...payload, scorerUpdatedAt: version.toISOString() },
        severity: "info",
        dedupeKey: `scorer.${what}:${scorer.id}:${version.toISOString()}`,
      });
      for (const scorer of current) {
        const before = known.get(scorer.id);
        known.delete(scorer.id);
        if (before && before.scorerUpdatedAt.getTime() === scorer.updatedAt.getTime()) continue;
        const what = before ? "changed" : scorer.createdAt > since ? "added" : "known";
        events.push(
          event(scorer.projectId, what, scorer, scorer.updatedAt, {
            kind: scorer.kind,
            enabled: scorer.enabled,
          }),
        );
      }
      for (const gone of known.values()) {
        events.push(
          event(
            gone.projectId,
            "removed",
            { id: gone.scorerId, name: gone.name },
            gone.scorerUpdatedAt,
            {},
          ),
        );
      }
      return events;
    },

    async commit(events) {
      for (const event of events) {
        const subject = event.subjects[0];
        if (!subject) continue;
        if (event.type === "scorer.definition.removed") {
          await db()
            .delete(agentScorerWatch)
            .where(
              and(
                eq(agentScorerWatch.projectId, event.projectId),
                eq(agentScorerWatch.scorerId, subject.id),
              ),
            );
          continue;
        }
        const scorerUpdatedAt = new Date(String(event.payload.scorerUpdatedAt));
        await db()
          .insert(agentScorerWatch)
          .values({
            projectId: event.projectId,
            scorerId: subject.id,
            name: subject.name ?? subject.id,
            scorerUpdatedAt,
          })
          .onConflictDoUpdate({
            target: [agentScorerWatch.projectId, agentScorerWatch.scorerId],
            set: { name: subject.name ?? subject.id, scorerUpdatedAt },
          });
      }
    },
  };
}
